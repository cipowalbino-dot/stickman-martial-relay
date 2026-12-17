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
