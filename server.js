"use strict";
/*
 * Relay event TikTok LIVE -> aplikasi Stickman Martial Live.
 * Membaca event live publik dari username saja (tanpa password/sesi TikTok)
 * memakai tiktok-live-connector (tidak resmi), lalu meneruskan event yang
 * sudah dinormalisasi ke aplikasi lewat WebSocket.
 *
 * Env:
 *   PORT           port HTTP/WS (default 8787)
 *   EULER_API_KEY  API key gratis EulerStream (wajib; anonim ditolak 401)
 *   RELAY_TOKEN    token rahasia buatan sendiri; aplikasi wajib mengirimnya
 *   GEMINI_API_KEY API key Gemini untuk suara komentator Fenrir (env saja)
 *   SIMULATE=1     mode tes lokal: kirim event contoh berlabel simulasi
 */
const http = require("http");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const { TikTokLiveConnection, WebcastEvent, ControlEvent } = require("tiktok-live-connector");

const PORT = Number(process.env.PORT || 8787);
const EULER_API_KEY = process.env.EULER_API_KEY || "";
const RELAY_TOKEN = process.env.RELAY_TOKEN || "";
const SIMULATE = process.env.SIMULATE === "1";
const MAX_CLIENTS = 8;
const USERNAME_RE = /^[A-Za-z0-9._]{2,24}$/;

function cleanUsername(raw) {
  const u = String(raw || "").trim().replace(/^@/, "");
  return USERNAME_RE.test(u) ? u : null;
}
function safeText(v, max) {
  return String(v == null ? "" : v).slice(0, max || 80);
}
function profileUrl(user) {
  const urls =
    (user && user.profilePicture && user.profilePicture.urls) ||
    (user && user.avatarThumb && user.avatarThumb.urls) ||
    [];
  const url = urls.length ? String(urls[urls.length - 1]) : "";
  // Hanya foto profil HTTPS dari CDN TikTok yang diteruskan ke aplikasi.
  return /^https:\/\/[a-z0-9.-]*tiktokcdn[a-z0-9.-]*\//i.test(url) ? url : "";
}
function userOf(d) {
  const u = (d && d.user) || {};
  return {
    uniqueId: safeText(u.uniqueId || u.displayId || "", 40),
    nickname: safeText(u.nickname || u.uniqueId || u.displayId || "Penonton", 40),
    profilePictureUrl: profileUrl(u),
  };
}

/* Normalisasi event mentah connector -> skema aplikasi. Diekspor untuk tes. */
function normalize(kind, d, streakState) {
  const user = userOf(d);
  if (!user.uniqueId) return null;
  if (kind === "chat") return { type: "comment", user, comment: safeText(d.comment || d.content, 120) };
  if (kind === "follow") return { type: "follow", user };
  if (kind === "share") return { type: "share", user };
  if (kind === "like") {
    const count = Math.max(1, Math.min(1000, Number(d.likeCount || d.count || 1)));
    return { type: "like", user, count, total: Number(d.totalLikeCount || 0) };
  }
  if (kind === "gift") {
    const details = d.giftDetails || {};
    const extended = d.extendedGiftInfo || {};
    const giftName = safeText(details.giftName || extended.name || d.giftName || "Gift", 40);
    const diamondCount = Number(details.diamondCount || extended.diamond_count || d.diamondCount || 0);
    const repeatCount = Math.max(1, Number(d.repeatCount || 1));
    const giftType = Number(details.giftType || d.giftType || 0);
    const repeatEnd = d.repeatEnd === true || d.repeatEnd === 1;
    // Gift streak (giftType 1) mengirim repeatCount yang terus naik;
    // aplikasi hanya menerima selisihnya agar combo tidak dobel.
    let delta = repeatCount;
    if (giftType === 1 && streakState) {
      const key = user.uniqueId + ":" + String(d.giftId || giftName) + ":" + String(d.groupId || "");
      const prev = streakState.get(key) || 0;
      delta = Math.max(0, repeatCount - prev);
      if (repeatEnd) streakState.delete(key);
      else streakState.set(key, repeatCount);
      if (delta === 0) return null;
    }
    return {
      type: "gift",
      user,
      giftName,
      giftId: Number(d.giftId || 0),
      coins: diamondCount,
      repeatDelta: delta,
      repeatCount,
      repeatEnd,
    };
  }
  return null;
}

function classifyError(err) {
  const name = (err && err.constructor && err.constructor.name) || "";
  const msg = String((err && err.message) || err || "");
  if (/offline|not live|UserOffline/i.test(name + " " + msg))
    return { state: "offline", message: "Akun belum live atau live tidak publik. Mulai live publik dulu, lalu tes lagi." };
  if (/401|api key|anonymous/i.test(msg))
    return { state: "error", message: "Server belum punya API key EulerStream yang valid. Isi EULER_API_KEY di server." };
  if (/429|rate.?limit|too many/i.test(msg))
    return { state: "rate_limit", message: "Kena batas rate limit sign server. Tunggu beberapa menit, jangan pencet tes berulang-ulang." };
  return { state: "error", message: "Gagal menyambung: " + msg.slice(0, 180) };
}

/* Satu koneksi TikTok per username, dipakai bersama semua klien aplikasi. */
const rooms = new Map(); // username -> {conn, clients:Set, streak:Map, retry, timer, state}

function broadcast(room, obj) {
  const raw = JSON.stringify(obj);
  room.clients.forEach((ws) => {
    if (ws.readyState === 1) ws.send(raw);
  });
}
function setState(room, state, message, extra) {
  room.state = state;
  broadcast(room, Object.assign({ type: "status", state, message, username: room.username }, extra || {}));
}

function connectTikTok(room) {
  if (room.connecting || room.connected) return;
  room.connecting = true;
  setState(room, "connecting", "Menyambung ke live @" + room.username + " ...");
  const conn = new TikTokLiveConnection(room.username, {
    enableExtendedGiftInfo: true,
    apiKey: EULER_API_KEY || undefined,
  });
  room.conn = conn;
  const forward = (kind) => (d) => {
    const ev = normalize(kind, d, room.streak);
    if (ev) broadcast(room, Object.assign({ type: "event", event: ev }, {}));
  };
  conn.on(WebcastEvent.CHAT, forward("chat"));
  conn.on(WebcastEvent.GIFT, forward("gift"));
  conn.on(WebcastEvent.LIKE, forward("like"));
  conn.on(WebcastEvent.FOLLOW, forward("follow"));
  conn.on(WebcastEvent.SHARE, forward("share"));
  conn.on(WebcastEvent.ROOM_USER, (d) => {
    broadcast(room, { type: "status", state: "connected", message: "Tersambung ke room live.", username: room.username, viewers: Number(d.viewerCount || d.total || 0) });
  });
  conn.on(WebcastEvent.STREAM_END, () => {
    room.connected = false;
    setState(room, "offline", "Live berakhir. Arena menunggu live berikutnya.");
    scheduleRetry(room, 30000);
  });
  conn.on(ControlEvent.DISCONNECTED, () => {
    room.connected = false;
    room.connecting = false;
    if (room.clients.size) {
      setState(room, "reconnecting", "Koneksi event putus. Mencoba menyambung lagi...");
      scheduleRetry(room, Math.min(60000, 5000 * Math.pow(2, room.retry++)));
    }
  });
  conn.on(ControlEvent.ERROR, (e) => {
    const c = classifyError(e && e.error ? e.error : e);
    if (c.state !== "offline") setState(room, c.state, c.message);
  });
  conn
    .connect()
    .then((state) => {
      room.connecting = false;
      room.connected = true;
      room.retry = 0;
      setState(room, "connected", "Tersambung ke room live @" + room.username + ". Event penonton akan masuk arena.", {
        roomId: String((state && state.roomId) || ""),
      });
    })
    .catch((err) => {
      room.connecting = false;
      room.connected = false;
      const c = classifyError(err);
      setState(room, c.state, c.message);
      // Offline/rate-limit: coba lagi pelan-pelan, jangan menghajar sign server.
      scheduleRetry(room, c.state === "rate_limit" ? 120000 : 30000);
    });
}
function scheduleRetry(room, delay) {
  if (!room.clients.size || room.timer) return;
  room.timer = setTimeout(() => {
    room.timer = null;
    if (room.clients.size) connectTikTok(room);
  }, delay);
}

function simulateEvents(room) {
  const names = ["tes_sari", "tes_dimas", "tes_putri"];
  let i = 0;
  const tick = () => {
    if (!room.clients.size) return;
    const id = names[i % names.length];
    const user = { uniqueId: id, nickname: id.replace("tes_", "") + " (simulasi server)", profilePictureUrl: "" };
    const seq = [
      { type: "comment", user, comment: "halo arena" },
      { type: "gift", user, giftName: "Rose", giftId: 5655, coins: 1, repeatDelta: 1, repeatCount: 1, repeatEnd: true },
      { type: "like", user, count: 25, total: 0 },
      { type: "follow", user },
    ];
    broadcast(room, { type: "event", event: seq[i % seq.length] });
    i++;
    room.simTimer = setTimeout(tick, 4000);
  };
  setState(room, "connected", "MODE SIMULASI SERVER: event contoh, bukan dari TikTok.");
  room.simTimer = setTimeout(tick, 1200);
}


/* ---- Suara komentator Fenrir (Gemini TTS) ----
 * POST /tts {text} + header x-relay-token -> WAV.
 * Fenrir: excitable, semangat layaknya komentator. API key hanya dari
 * env GEMINI_API_KEY di Railway; tidak pernah dikirim ke aplikasi/chat.
 * Cache frasa, rate limit, timeout. Aplikasi fallback TTS Android bila
 * server/key gagal agar live tidak bisu. */
const TTS_VOICE = "Fenrir";
const GEMINI_TTS_MODEL = process.env.GEMINI_TTS_MODEL || "gemini-3.1-flash-tts-preview";
const GEMINI_TTS_MODELS = [GEMINI_TTS_MODEL, "gemini-2.5-flash-preview-tts", "gemini-2.5-pro-preview-tts"]
  .filter((v, i, a) => a.indexOf(v) === i);
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const TTS_STYLE = "Ucapkan sebagai komentator live Indonesia yang semangat, friendly, dan sopan. " +
  "Natural seperti komentator, tidak kaku, tidak sok akrab, tidak lebay. " +
  "Baca persis teks berikut tanpa menambah kata: ";
const ttsCache = new Map(); // sha256(model|voice|text) -> {buf, at}
const TTS_CACHE_MAX = 200;
const ttsHits = new Map(); // ip -> [timestamps]
let ttsActive = 0;
const ttsWaiters = [];
function tokenOk(givenRaw) {
  if (!RELAY_TOKEN) return false;
  const given = Buffer.from(String(givenRaw || ""));
  const want = Buffer.from(RELAY_TOKEN);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}
function ttsRateOk(ip) {
  const now = Date.now();
  const arr = (ttsHits.get(ip) || []).filter((t) => now - t < 60000);
  if (arr.length >= 60) { ttsHits.set(ip, arr); return false; }
  arr.push(now); ttsHits.set(ip, arr);
  return true;
}
function buildGeminiTtsRequest(text, model) {
  return {
    url: "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(model || GEMINI_TTS_MODEL) + ":generateContent",
    body: {
      contents: [{ parts: [{ text: TTS_STYLE + text }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: TTS_VOICE } },
        },
      },
    },
  };
}
function pcmToWav(pcm, sampleRate) {
  const rate = sampleRate || 24000;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8); header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22); header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34); header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
function audioFromGemini(json) {
  const parts = (((json || {}).candidates || [])[0] || {}).content?.parts || [];
  const part = parts.find((x) => x && x.inlineData && x.inlineData.data);
  if (!part) throw new Error("audio Gemini kosong");
  const raw = Buffer.from(part.inlineData.data, "base64");
  const mime = String(part.inlineData.mimeType || "");
  if (/wav/i.test(mime) || raw.slice(0, 4).toString() === "RIFF") return raw;
  const rateMatch = mime.match(/rate=(\d+)/i);
  return pcmToWav(raw, rateMatch ? Number(rateMatch[1]) : 24000);
}
async function synthesizeFenrir(text, fetchImpl) {
  const key = crypto.createHash("sha256")
    .update(GEMINI_TTS_MODEL + "|" + TTS_VOICE + "|" + text).digest("hex");
  const hit = ttsCache.get(key);
  if (hit) { hit.at = Date.now(); return { buf: hit.buf, cached: true }; }
  if (!GEMINI_API_KEY && !fetchImpl) throw new Error("GEMINI_API_KEY belum diisi");
  if (ttsActive >= 3) await new Promise((r) => ttsWaiters.push(r));
  ttsActive++;
  try {
    const doFetch = fetchImpl || fetch;
    let buf = null, lastErr = null;
    for (const model of GEMINI_TTS_MODELS) {
      const req = buildGeminiTtsRequest(text, model);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 25000);
      let res;
      try {
        res = await doFetch(req.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY },
          body: JSON.stringify(req.body),
          signal: ctrl.signal,
        });
      } catch (e) { lastErr = e; continue; }
      finally { clearTimeout(timer); }
      if (!res.ok) {
        let detail = "";
        try { detail = String(await res.text()).slice(0, 300); } catch (e) {}
        console.log("Gemini TTS gagal", model, "HTTP", res.status, detail.replace(/[A-Za-z0-9_-]{24,}/g, "[redacted]"));
        lastErr = new Error("Gemini TTS HTTP " + res.status);
        if (res.status === 400 || res.status === 404) continue;
        break;
      }
      try { buf = audioFromGemini(await res.json()); break; }
      catch (e) { console.log("Gemini TTS audio kosong", model); lastErr = e; }
    }
    if (!buf) throw lastErr || new Error("tts gagal");
    if (!buf.length) throw new Error("tts kosong");
    ttsCache.set(key, { buf, at: Date.now() });
    if (ttsCache.size > TTS_CACHE_MAX) {
      let oldest = null, oldestAt = Infinity;
      ttsCache.forEach((v, k) => { if (v.at < oldestAt) { oldestAt = v.at; oldest = k; } });
      if (oldest) ttsCache.delete(oldest);
    }
    return { buf, cached: false };
  } finally {
    ttsActive--;
    const next = ttsWaiters.shift();
    if (next) next();
  }
}
function handleTts(req, res) {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "content-type, x-relay-token",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
  if (req.method !== "POST") { res.writeHead(405, cors); res.end("method"); return; }
  if (!tokenOk(req.headers["x-relay-token"])) {
    res.writeHead(401, Object.assign({ "Content-Type": "application/json" }, cors));
    res.end(JSON.stringify({ ok: false, error: "token salah" }));
    return;
  }
  const ip = String(req.socket.remoteAddress || "?");
  if (!ttsRateOk(ip)) {
    res.writeHead(429, Object.assign({ "Content-Type": "application/json" }, cors));
    res.end(JSON.stringify({ ok: false, error: "terlalu sering" }));
    return;
  }
  let body = "";
  req.on("data", (d) => { body += d; if (body.length > 4096) req.destroy(); });
  req.on("end", async () => {
    let text = "";
    try { text = String(JSON.parse(body || "{}").text || ""); } catch (e) {}
    text = text.replace(/https?:\/\/\S+/g, "tautan").replace(/\s+/g, " ").trim().slice(0, 240);
    if (!text) {
      res.writeHead(400, Object.assign({ "Content-Type": "application/json" }, cors));
      res.end(JSON.stringify({ ok: false, error: "teks kosong" }));
      return;
    }
    try {
      const { buf, cached } = await synthesizeFenrir(text);
      res.writeHead(200, Object.assign({
        "Content-Type": "audio/wav",
        "Content-Length": buf.length,
        "X-TTS-Voice": TTS_VOICE,
        "X-TTS-Cache": cached ? "hit" : "miss",
      }, cors));
      res.end(buf);
    } catch (e) {
      res.writeHead(502, Object.assign({ "Content-Type": "application/json" }, cors));
      console.log("POST /tts gagal:", e && e.message);
      res.end(JSON.stringify({ ok: false, error: "sintesis gagal", detail: String(e && e.message || "gagal").slice(0, 120) }));
    }
  });
}

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, simulate: SIMULATE, hasApiKey: !!EULER_API_KEY, rooms: rooms.size, tts: true, ttsVoice: TTS_VOICE, ttsReady: !!GEMINI_API_KEY, ttsModel: GEMINI_TTS_MODEL }));
    return;
  }
  if (req.url === "/tts") { handleTts(req, res); return; }
  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("not found");
});

const wss = new WebSocketServer({ server, maxPayload: 4096 });
wss.on("connection", (ws) => {
  if (wss.clients.size > MAX_CLIENTS) {
    ws.close(1013, "server penuh");
    return;
  }
  let room = null;
  let authed = false;
  const authTimer = setTimeout(() => ws.close(1008, "timeout subscribe"), 10000);
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw).slice(0, 4096));
    } catch (e) {
      return;
    }
    if (msg.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" }));
      return;
    }
    if (msg.type !== "subscribe" || authed) return;
    const username = cleanUsername(msg.username);
    if (!username) {
      ws.send(JSON.stringify({ type: "status", state: "error", message: "Username TikTok tidak valid." }));
      return;
    }
    if (RELAY_TOKEN) {
      const given = Buffer.from(String(msg.token || ""));
      const want = Buffer.from(RELAY_TOKEN);
      if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
        ws.send(JSON.stringify({ type: "status", state: "error", message: "Token server salah. Periksa token di aplikasi dan server." }));
        ws.close(1008, "token salah");
        return;
      }
    }
    authed = true;
    clearTimeout(authTimer);
    room = rooms.get(username);
    if (!room) {
      room = { username, clients: new Set(), streak: new Map(), retry: 0, timer: null, simTimer: null, connected: false, connecting: false, conn: null, state: "idle" };
      rooms.set(username, room);
    }
    room.clients.add(ws);
    ws.send(JSON.stringify({ type: "status", state: "connecting", message: "Server menerima username @" + username + ".", username }));
    if (SIMULATE) simulateEvents(room);
    else if (!EULER_API_KEY) {
      setState(room, "error", "Server belum punya EULER_API_KEY. Buat API key gratis di eulerstream.com lalu isi di server.");
    } else connectTikTok(room);
  });
  ws.on("close", () => {
    clearTimeout(authTimer);
    if (!room) return;
    room.clients.delete(ws);
    if (!room.clients.size) {
      if (room.timer) clearTimeout(room.timer);
      if (room.simTimer) clearTimeout(room.simTimer);
      if (room.conn) {
        try { room.conn.disconnect(); } catch (e) {}
      }
      rooms.delete(room.username);
    }
  });
});

if (require.main === module) {
  server.listen(PORT, "0.0.0.0", () => {
    console.log("Relay Stickman Martial Live jalan di port " + PORT + (SIMULATE ? " (SIMULASI)" : ""));
    if (!SIMULATE && !EULER_API_KEY) console.log("PERINGATAN: EULER_API_KEY kosong; koneksi TikTok akan ditolak sign server (401).");
    if (!RELAY_TOKEN) console.log("PERINGATAN: RELAY_TOKEN kosong; siapa pun yang tahu alamat server bisa memakai relay ini.");
  });
}

module.exports = { normalize, cleanUsername, classifyError, synthesizeFenrir, buildGeminiTtsRequest, audioFromGemini, tokenOk, TTS_VOICE, GEMINI_TTS_MODEL };
