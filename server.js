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

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, simulate: SIMULATE, hasApiKey: !!EULER_API_KEY, rooms: rooms.size }));
    return;
  }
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

module.exports = { normalize, cleanUsername, classifyError };
