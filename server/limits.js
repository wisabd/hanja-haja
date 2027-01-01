// Rate limits: how fast one visitor can send requests, so nobody can slow the app down for everyone else.
// Each limit is a token bucket: it holds `burst` requests, every request takes one, and it refills at `perSecond`.
// So a page that loads twenty things at once is fine, and only a long stream of requests is slowed down.
// The sizes come from a load test at the size of the live server (tools/load-test.js, docs/GUIDE.md 18b).
//
// Two checks: by address, in memory, before anything touches the database, which keeps a flood cheap to refuse; then by
// account, so learners who share an address (a class, an office) don't use up each other's requests.
// How much AI a learner gets is a separate matter: the monthly messages (roleplay/billing.js) and the daily budget (budget.js).
//
// The counts live in this process. That is right for one server; with two, each would allow the full amount, and the
// counts would have to move somewhere both can see, such as Redis.
// RATE_LIMITS=off turns all of this off.
import net from "node:net";

const MAX_KEYS = 20_000;       // most visitors remembered per limit, so a flood from many addresses can't fill the memory

export function bucket({ burst, perSecond }, clock = Date.now) {
  const kept = new Map();
  const full = (b, now) => b.left + ((now - b.at) / 1000) * perSecond >= burst;
  // → 0 when the request may go ahead, otherwise the seconds to wait
  const take = (key) => {
    const now = clock(), old = kept.get(key);
    const b = { left: old ? Math.min(burst, old.left + ((now - old.at) / 1000) * perSecond) : burst, at: now };
    const ok = b.left >= 1;
    if (ok) b.left--;
    kept.delete(key); kept.set(key, b);                                          // newest last, so the first is the longest unseen
    if (kept.size > MAX_KEYS) kept.delete(kept.keys().next().value);
    return ok ? 0 : Math.ceil((1 - b.left) / perSecond);
  };
  take.sweep = () => { const now = clock(); for (const [k, b] of kept) if (full(b, now)) kept.delete(k); };
  take.size = () => kept.size;
  return take;
}

// Processor time per request in the test: about 1 ms for most, 12 ms for the word lists, 40 ms to check a password and
// 160 ms to analyse a long pasted text. The server has about 500 ms of it each second.
export const LIMITS = {
  address:  { burst: 1500, perSecond: 50 },        // everything from one address: room for a class of 40 opening the app together
  password: { burst: 60, perSecond: 1 },           // signing in, signing up and resets, per address
  files:    { burst: 600, perSecond: 15 },         // from here on per account: pages, scripts and pictures
  api:      { burst: 150, perSecond: 5 },          // everything in /api not named below
  lists:    { burst: 60, perSecond: 1 },           // the big downloads (1 MB or more), and uploads of saved reviews
  read:     { burst: 10, perSecond: 1 / 6 },       // Read anything
  explain:  { burst: 20, perSecond: 1 / 60 },      // Explain my mistake: it has no allowance of its own, and a new one costs money
  ai:       { burst: 20, perSecond: 1 / 6 },       // conversations, hints, wrap-ups and weekly plans
};

const POST_KINDS = [
  ["explain", /^\/api\/explain\/?$/i],
  ["ai", /^\/api\/(roleplay|scenes)\/sessions\/[^/]+\/(turn|hint|finish)\/?$|^\/api\/plan\/(start|again)\/?$/i],
  ["read", /^\/api\/read(\/(lookup|cards))?\/?$/i],
  ["lists", /^\/api\/learners\/[^/]+\/reviews\/import\/?$/i],
];
const LISTS = /^\/api\/(roots|cards|hanja-index|grammar|questions)\/?$/i;
const PASSWORD = /^\/api\/auth\/(login|signup|forgot|reset)\/?$/i;
export function kindOf(method, path) {
  if (!/^\/api\//i.test(path)) return "files";
  if (method === "POST") return POST_KINDS.find(([, re]) => re.test(path))?.[0] || "api";
  return LISTS.test(path) ? "lists" : "api";
}

// The visitor's address, or null when it isn't known. Behind Render's proxy req.ip can be a proxy that many visitors
// share, and limiting that would lock them all out together. Cloudflare, in front of Render, writes the real address in
// CF-Connecting-IP and replaces any a visitor sends. Without it we only limit by account.
export function addressOf(req) {
  const ip = process.env.TRUST_PROXY ? req.get("cf-connecting-ip") : req.ip;
  return net.isIP(ip || "") ? network(ip) : null;
}
// One IPv6 customer gets a whole /64 (billions of addresses), so those count as one.
function network(ip) {
  const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4) return v4[1];
  if (!net.isIPv6(ip)) return ip;
  const [head, tail] = ip.split("%")[0].split("::"), parts = head ? head.split(":") : [];
  const end = tail ? tail.split(":") : [];
  const all = tail === undefined ? parts : [...parts, ...Array(Math.max(0, 8 - parts.length - end.length)).fill("0"), ...end];
  return `${all.slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(":")}::/64`;
}

// → { byAddress, byAccount }: middleware, one for before loadUser and one for after it
export function rateLimits({ limits = LIMITS, clock = Date.now, warn = console.warn } = {}) {
  if (/^(off|false|0|no)$/i.test(process.env.RATE_LIMITS || "")) { const pass = (req, res, next) => next(); return { byAddress: pass, byAccount: pass }; }
  const take = Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, bucket(v, clock)]));
  setInterval(() => Object.values(take).forEach((t) => t.sweep()), 60_000).unref();

  let refused = 0, told = 0;       // one line a minute in the log however big the flood, without addresses
  const refuse = (req, res, kind, wait, who) => {
    refused++;
    if (clock() - told >= 60_000) { warn(`rate limit: ${refused} request(s) refused since the last notice; latest: "${kind}" limit, ${who}`); told = clock(); refused = 0; }
    const message = wait < 60 ? `That was a lot of requests at once. Try again in ${wait} second${wait === 1 ? "" : "s"}.` : `That was a lot of requests at once. Try again in ${Math.ceil(wait / 60)} minutes.`;
    res.status(429).set({ "Retry-After": String(wait), "Cache-Control": "no-store" });
    if (!/^\/api\//i.test(req.path)) return res.type("text").send(message);
    res.json(/^\/api\/auth\//i.test(req.path) ? { error: message } : { error: "slow_down", message });      // the sign-in page shows `error`
  };

  return {
    byAddress(req, res, next) {
      const ip = addressOf(req);
      if (!ip) return next();
      const wait = take.address(ip) || (req.method === "POST" && PASSWORD.test(req.path) && take.password(ip));
      if (!wait) return next();
      refuse(req, res, PASSWORD.test(req.path) ? "password or address" : "address", wait, "an address");
    },
    byAccount(req, res, next) {
      if (!req.user) return next();
      const kind = kindOf(req.method, req.path), wait = take[kind](req.user.id);
      if (!wait) return next();
      refuse(req, res, kind, wait, `account ${req.user.id}`);
    },
  };
}
