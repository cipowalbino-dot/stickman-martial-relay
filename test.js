"use strict";
const assert = require("assert");
const { normalize, cleanUsername, classifyError } = require("./server");

assert.strictEqual(cleanUsername("@arterra.13"), "arterra.13");
assert.strictEqual(cleanUsername("nama jelek!"), null);
assert.strictEqual(cleanUsername(""), null);

const user = {
  uniqueId: "sari_01",
  nickname: "Sari <script>",
  profilePicture: { urls: ["https://p16-sign-va.tiktokcdn.com/avatar.jpeg"] },
};
let ev = normalize("chat", { user, comment: "halo" });
assert.strictEqual(ev.type, "comment");
assert.strictEqual(ev.user.uniqueId, "sari_01");
assert.ok(ev.user.profilePictureUrl.includes("tiktokcdn"));

const evil = normalize("chat", {
  user: { uniqueId: "x1", nickname: "X", profilePicture: { urls: ["https://jahat.example/a.png"] } },
  comment: "hi",
});
assert.strictEqual(evil.user.profilePictureUrl, "");

const streak = new Map();
const gift = (repeatCount, repeatEnd) =>
  normalize("gift", {
    user,
    giftId: 5655,
    groupId: "99",
    repeatCount,
    repeatEnd,
    giftDetails: { giftName: "Rose", diamondCount: 1, giftType: 1 },
  }, streak);
assert.strictEqual(gift(1, false).repeatDelta, 1);
assert.strictEqual(gift(3, false).repeatDelta, 2);
assert.strictEqual(gift(3, false), null);
assert.strictEqual(gift(5, true).repeatDelta, 2);
assert.strictEqual(gift(1, false).repeatDelta, 1);

ev = normalize("like", { user, likeCount: 40, totalLikeCount: 120 });
assert.strictEqual(ev.count, 40);
assert.strictEqual(normalize("follow", { user }).type, "follow");
assert.strictEqual(normalize("share", { user }).type, "share");
assert.strictEqual(normalize("chat", { user: {}, comment: "x" }), null);

assert.strictEqual(classifyError(new Error("UserOfflineError: not live")).state, "offline");
assert.strictEqual(classifyError(new Error("status 401 api key")).state, "error");
assert.strictEqual(classifyError(new Error("429 rate limit")).state, "rate_limit");

console.log("SEMUA TES SERVER LOLOS");

/* Fenrir (Gemini TTS): request shape, mock synthesis, cache. */
const { buildGeminiTtsRequest, synthesizeFenrir, TTS_VOICE } = require("./server");
assert.strictEqual(TTS_VOICE, "Fenrir");
const req = buildGeminiTtsRequest("Makasih Kak Sari mawarnya.");
assert.ok(req.url.includes(":generateContent"));
assert.strictEqual(
  req.body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
  "Fenrir"
);
assert.deepStrictEqual(req.body.generationConfig.responseModalities, ["AUDIO"]);
assert.ok(req.body.contents[0].parts[0].text.includes("tidak sok akrab"));
assert.ok(req.body.contents[0].parts[0].text.includes("Makasih Kak Sari mawarnya."));

(async () => {
  let calls = 0;
  const pcm = Buffer.alloc(4800, 1).toString("base64");
  const mockFetch = async (url, opts) => {
    calls++;
    assert.ok(url.includes("generativelanguage.googleapis.com"));
    assert.ok("x-goog-api-key" in opts.headers);
    const sent = JSON.parse(opts.body);
    assert.strictEqual(
      sent.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
      "Fenrir"
    );
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;rate=24000", data: pcm } }] } }],
      }),
    };
  };
  const first = await synthesizeFenrir("Selamat datang Kak Dimas.", mockFetch);
  assert.strictEqual(first.cached, false);
  assert.strictEqual(first.buf.slice(0, 4).toString(), "RIFF");
  const second = await synthesizeFenrir("Selamat datang Kak Dimas.", mockFetch);
  assert.strictEqual(second.cached, true);
  assert.strictEqual(calls, 1);
  console.log("TES FENRIR MOCK LOLOS");
})().catch((e) => { console.error(e); process.exit(1); });
