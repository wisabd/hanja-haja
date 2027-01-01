// Rate limits (server/limits.js): a normal learner never meets them, a flood does, and only the one who sends it.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { LIMITS, bucket, kindOf, rateLimits } from "../server/limits.js";

const servers = [];
after(() => servers.forEach((s) => s.close()));
// The two checks as the app uses them, with a clock the test moves. The account comes from a header here.
async function app({ proxy, limits = LIMITS } = {}) {
  const t = { now: 1e12, warned: [], reached: 0 };
  const { byAddress, byAccount } = rateLimits({ limits, clock: () => t.now, warn: (m) => t.warned.push(m) });
  const a = express();
  a.use((req, res, next) => { if (proxy) process.env.TRUST_PROXY = "1"; else delete process.env.TRUST_PROXY; next(); });
  a.use(byAddress, (req, res, next) => { t.reached++; if (req.get("x-user")) req.user = { id: req.get("x-user") }; next(); }, byAccount, (req, res) => res.json({ ok: true }));
  const s = a.listen(0); servers.push(s);
  await new Promise((ok) => s.once("listening", ok));
  const call = (path, { user, ip, method = "GET" } = {}) => fetch(`http://localhost:${s.address().port}${path}`, { method, headers: { ...(user ? { "x-user": user } : {}), ...(ip ? { "cf-connecting-ip": ip } : {}) } });
  t.many = async (n, path, o) => { const c = {}; for (let i = 0; i < n; i++) { const r = await call(path, o); await r.arrayBuffer(); c[r.status] = (c[r.status] || 0) + 1; } return c; };
  return Object.assign(t, { call });
}

test("a bucket allows a burst, then the steady rate, and forgets visitors who left", () => {
  let now = 0;
  const take = bucket({ burst: 3, perSecond: 0.5 }, () => now);
  assert.deepEqual([take("a"), take("a"), take("a"), take("a")], [0, 0, 0, 2]);
  assert.equal(take("b"), 0, "someone else is not affected");
  now = 1000; assert.equal(take("a"), 1);
  now = 2000; assert.equal(take("a"), 0);
  assert.equal(take("a"), 2);
  now = 60_000; take.sweep(); assert.equal(take.size(), 0);
  for (let i = 0; i < 20_050; i++) take(`x${i}`);
  assert.equal(take.size(), 20_000);
});

test("each request meets the limit meant for it", () => {
  for (const [method, path, kind] of [["GET", "/roots.html", "files"], ["GET", "/api/auth/me", "api"], ["GET", "/api/cards", "lists"], ["GET", "/API/Cards/", "lists"], ["POST", "/api/learners/x/reviews/import", "lists"],
    ["POST", "/api/read", "read"], ["POST", "/api/read/lookup", "read"], ["GET", "/api/read/cards", "api"], ["POST", "/api/explain", "explain"],
    ["POST", "/api/scenes/sessions/1/turn", "ai"], ["POST", "/api/roleplay/sessions", "api"], ["POST", "/api/plan/again", "ai"], ["POST", "/api/events", "api"]]) assert.equal(kindOf(method, path), kind, `${method} ${path}`);
});

test("an account that floods is refused, told how long to wait, and nobody else is", async () => {
  const s = await app({ proxy: true });
  assert.deepEqual(await s.many(70, "/api/cards", { user: "a" }), { 200: 60, 429: 10 });
  const r = await s.call("/api/cards", { user: "a" });
  assert.equal(r.headers.get("retry-after"), "1");
  assert.deepEqual(await r.json(), { error: "slow_down", message: "That was a lot of requests at once. Try again in 1 second." });
  assert.deepEqual(await s.many(10, "/api/auth/me", { user: "a" }), { 200: 10 }, "their other requests still work");
  assert.deepEqual(await s.many(10, "/api/cards", { user: "b" }), { 200: 10 });
  s.now += 5000;
  assert.deepEqual(await s.many(6, "/api/cards", { user: "a" }), { 200: 5, 429: 1 });
  assert.equal(s.warned.length, 1, "one line in the log, not one per request");
});

test("a flood from one address is refused before the account is looked up", async () => {
  const s = await app({ proxy: true, limits: { ...LIMITS, address: { burst: 20, perSecond: 1 } } });
  assert.deepEqual(await s.many(30, "/", { ip: "203.0.113.7" }), { 200: 20, 429: 10 });
  assert.equal(s.reached, 20);
  assert.deepEqual(await s.many(5, "/", { ip: "203.0.113.8" }), { 200: 5 });
  // one home connection has billions of IPv6 addresses, all with the same first half
  await s.many(20, "/", { ip: "2001:db8:1:2::1" });
  assert.deepEqual(await s.many(1, "/", { ip: "2001:db8:1:2:aaaa:bbbb:cccc:dddd" }), { 429: 1 });
  assert.deepEqual(await s.many(1, "/", { ip: "2001:db8:1:3::1" }), { 200: 1 });
});

test("sign-in attempts have their own, smaller limit, with words the sign-in page shows", async () => {
  const s = await app({ proxy: true }), ip = "203.0.113.9";
  assert.deepEqual(await s.many(61, "/api/auth/login", { ip, method: "POST" }), { 200: 60, 429: 1 });
  assert.match((await (await s.call("/api/auth/login", { ip, method: "POST" })).json()).error, /Try again in 1 second/);
  assert.deepEqual(await s.many(1, "/api/auth/me", { ip }), { 200: 1 });
});

test("behind a proxy that doesn't say who the visitor is, nobody is limited by address", async () => {
  const s = await app({ proxy: true, limits: { ...LIMITS, address: { burst: 1, perSecond: 1 } } });
  assert.deepEqual(await s.many(5, "/"), { 200: 5 });
  // and a header anyone can send is not believed when there is no proxy
  const open = await app({ limits: { ...LIMITS, address: { burst: 1, perSecond: 1 } } });
  assert.deepEqual([await open.many(1, "/", { ip: "203.0.113.1" }), await open.many(1, "/", { ip: "203.0.113.2" })], [{ 200: 1 }, { 429: 1 }]);
});

test("RATE_LIMITS=off turns them off", async () => {
  process.env.RATE_LIMITS = "off";
  try { const s = await app({ limits: { ...LIMITS, address: { burst: 1, perSecond: 1 } } }); assert.deepEqual(await s.many(5, "/"), { 200: 5 }); }
  finally { delete process.env.RATE_LIMITS; }
});
