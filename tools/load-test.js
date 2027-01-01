// Load test for a copy of the app on this computer. It refuses any other address, so it can't be pointed at the live site.
//   1. node tools/mock-claude.js      stand-in AI replies (MOCK_DELAY=3000 makes them as slow as the real ones)
//   2. the app on its own database, with TRUST_PROXY=1 and the mock's address (docs/GUIDE.md 18b)
//   3. node tools/load-test.js routes                       how many of each request a second, one kind at a time
//      node tools/load-test.js learners --n 50,100,200      people using the app, a few seconds between clicks
//      node tools/load-test.js flood --n 50                 50 people, while one account sends requests without stopping
// Options: --url http://localhost:3000  --seconds 30  --think 5 (seconds between clicks)  --workers 20 (flood: requests at once)
//          --path /api/roots (flood: what to ask for; "events" posts page views, "read" long texts to analyse)
//          --together (everyone opens the app within 5 seconds, as after a post that many people see)
//          --class (everyone shares one address, like a class on a school's Wi-Fi)
// It makes its accounts straight in DATABASE_URL (which must be local) and deletes them at the end.
import crypto from "node:crypto";
import http from "node:http";
import { parseArgs } from "node:util";

const { values: opt, positionals: [mode = "learners"] } = parseArgs({ allowPositionals: true, options: {
  url: { type: "string", default: "http://localhost:3000" }, n: { type: "string", default: "50" }, seconds: { type: "string", default: "30" },
  think: { type: "string", default: "5" }, workers: { type: "string", default: "20" }, path: { type: "string", default: "/api/roots" }, class: { type: "boolean", default: false }, together: { type: "boolean", default: false } } });
const base = new URL(opt.url), SECONDS = Number(opt.seconds), THINK = Number(opt.think) * 1000;
const local = (h) => ["localhost", "127.0.0.1", "[::1]"].includes(h);
if (!local(base.hostname)) { console.error("This only tests a copy on this computer. Load on the live site would slow it for real learners."); process.exit(1); }
if (!process.env.DATABASE_URL || !local(new URL(process.env.DATABASE_URL).hostname)) { console.error("Set DATABASE_URL to the local database the copy of the app uses."); process.exit(1); }
const { pool } = await import("../db/pool.js");

const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity });
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const pick = (a) => a[Math.floor(Math.random() * a.length)];

// ---- one request, timed until the last byte
function send(who, method, path, body, log) {
  return new Promise((ok) => {
    const t0 = performance.now(), data = body === undefined ? null : JSON.stringify(body), tag = method === "GET" && who.etags?.get(path);
    const done = (status, text = "") => { const ms = performance.now() - t0; log?.push({ path, method, status, ms, at: Date.now() }); ok({ status, ms, text }); };
    const req = http.request({ agent, host: base.hostname, port: base.port || 80, method, path, timeout: 30_000, headers: {
      ...(who.cookie ? { cookie: who.cookie } : {}), "x-forwarded-for": who.ip, "cf-connecting-ip": who.ip, accept: "text/html,*/*",
      ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}), ...(tag ? { "if-none-match": tag } : {}) } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c)).on("error", () => done(0));
      res.on("end", () => { if (res.headers.etag && res.statusCode === 200) who.etags?.set(path, res.headers.etag); done(res.statusCode, Buffer.concat(chunks).toString()); });
    });
    req.on("timeout", () => req.destroy(new Error("timeout"))).on("error", () => done(0));
    req.end(data);
  });
}

// ---- accounts, made in the database so that making them isn't part of the test
const tag = `load-${process.pid}`;
async function accounts(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const token = crypto.randomBytes(32).toString("base64url"), email = `${tag}-${i}-${crypto.randomBytes(3).toString("hex")}@example.com`;
    const { rows: [u] } = await pool.query("INSERT INTO users (email, password_hash, pay_code, research_consent_at) VALUES ($1, 'x', $1, now()) RETURNING id", [email]);
    const { rows: [l] } = await pool.query("INSERT INTO learners (user_id) VALUES ($1) RETURNING id", [u.id]);
    await pool.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')", [crypto.createHash("sha256").update(token).digest("hex"), u.id]);
    out.push({ cookie: `hh_session=${token}`, learner: l.id, ip: opt.class ? "10.100.0.1" : `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`, etags: new Map() });
  }
  return out;
}
const words = (await pool.query("SELECT key FROM words WHERE level = 'I' LIMIT 300")).rows.map((r) => r.key);
const questions = (await pool.query("SELECT id FROM exam_questions WHERE section <> 'W' AND answer IS NOT NULL")).rows.map((r) => r.id);
const today = new Date().toISOString().slice(0, 10);

// ---- what one learner's browser sends, page by page (from public/js)
const shell = (w, log) => [send(w, "GET", "/api/auth/me", undefined, log), send(w, "GET", "/api/auth/me", undefined, log),
  send(w, "POST", `/api/learners/${w.learner}/days`, { day: today }, log), send(w, "GET", `/api/learners/${w.learner}/reviews`, undefined, log)];
const FILES = ["/css/ink.css", "/css/cosy.css", "/css/motion.css", "/js/cosy.js", "/js/nav.js", "/js/motion.js", "/js/shell.js"];
const files = (w, log, more) => [...FILES, ...more].filter((f) => !w.etags.has(f)).map((f) => send(w, "GET", f, undefined, log));      // the browser keeps them for an hour
const get = (w, log, ...paths) => paths.map((p) => send(w, "GET", p, undefined, log));
const pages = {
  async home(w, log) { await Promise.all([...get(w, log, "/index.html"), ...files(w, log, ["/js/today.js"])]);
    await Promise.all([...shell(w, log), ...get(w, log, `/api/learners/${w.learner}/progress`, "/api/my-words", "/api/grammar-summary", "/api/stats", "/api/plan")]); },
  async cards(w, log, pause) { await Promise.all([...get(w, log, "/roots.html"), ...files(w, log, ["/app.js", "/style.css", "/js/recall.js"])]);
    await Promise.all([...shell(w, log), ...get(w, log, "/api/roots", "/api/cards", "/api/hanja-index")]);
    await Promise.all(get(w, log, "/api/my-words", "/api/read/cards"));
    for (let i = 0; i < 6; i++) { if (!(await pause())) return; const key = pick(words);
      await Promise.all([send(w, "POST", "/api/events", { type: "view", page: "/roots.html", hash: `#/w/${key}` }, log),
        send(w, "PUT", `/api/learners/${w.learner}/reviews/${encodeURIComponent(key)}`, { g: 3, ivl: 1, due: today, n: 1 }, log)]); } },
  async practice(w, log, pause) { await Promise.all([...get(w, log, "/practice.html"), ...files(w, log, ["/js/learner.js"])]);
    await Promise.all([...shell(w, log), ...get(w, log, "/api/questions", `/api/learners/${w.learner}/progress`)]);
    for (let i = 0; i < 4; i++) { if (!(await pause())) return; await send(w, "PUT", `/api/learners/${w.learner}/practice/${pick(questions)}`, { c: 1, t: Date.now() }, log); } },
  async grammar(w, log) { await Promise.all([...get(w, log, "/grammar.html"), ...files(w, log, [])]); await Promise.all([...shell(w, log), ...get(w, log, "/api/grammar")]); },
  async talk(w, log, pause) { await Promise.all([...get(w, log, "/roleplay.html"), ...files(w, log, [])]);
    await Promise.all([...shell(w, log), ...get(w, log, "/api/roleplay/scenarios")]);
    const r = await send(w, "POST", "/api/roleplay/sessions", { scenarioId: "cafe-order", level: 2 }, log);
    if (r.status !== 200) return;
    const id = JSON.parse(r.text).session.id;
    for (let i = 0; i < 3; i++) { if (!(await pause())) return; await send(w, "POST", `/api/roleplay/sessions/${id}/turn`, { text: "안녕하세요, 저는 커피를 마시고 싶어요." }, log); } },
};
const ORDER = ["home", "cards", "practice", "cards", "grammar", "home", "talk"];
async function live(w, log, until, spread) {
  let first = true;
  const pause = async () => { await sleep(first ? Math.random() * spread : THINK * (0.5 + Math.random())); first = false; return Date.now() < until; };
  for (let i = Math.floor(Math.random() * ORDER.length); await pause(); i++) await pages[ORDER[i % ORDER.length]](w, log, pause);
}

// ---- results
const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : 0);
function summary(log, seconds) {
  const ms = log.map((x) => x.ms).sort((a, b) => a - b), by = (f) => log.filter(f).length;
  return { "req/s": Math.round(log.length / seconds), "p50 ms": Math.round(pct(ms, 0.5)), "p95 ms": Math.round(pct(ms, 0.95)), "p99 ms": Math.round(pct(ms, 0.99)),
    "429": by((x) => x.status === 429), failed: by((x) => x.status === 0 || x.status >= 500), other4xx: by((x) => x.status >= 400 && x.status < 500 && x.status !== 429) };
}
const noAI = (log) => log.filter((x) => !x.path.endsWith("/turn"));      // an AI reply takes seconds whatever the server does
const counts = opt.n.split(",").map(Number);

const LONG = { text: "저는 매일 아침 학교에서 한국어를 공부하고 친구를 만납니다. ".repeat(200).slice(0, 5000) };
const FLOOD = { events: ["/api/events", { type: "view", page: "/x", hash: "" }], read: ["/api/read", LONG] };
async function flooder(w, until, log, workers, path) {
  const [to, body] = FLOOD[path] || [path];
  await Promise.all(Array.from({ length: workers }, async () => {
    while (Date.now() < until) await send({ ...w, etags: null }, body ? "POST" : "GET", to, body, log);
  }));
}

try {
  if (mode === "routes") {
    const [w] = await accounts(1), L = `/api/learners/${w.learner}`, out = {};
    const kinds = { "GET /api/health": ["GET", "/api/health"], "GET /index.html": ["GET", "/index.html"], "GET /api/auth/me": ["GET", "/api/auth/me"], "GET reviews": ["GET", `${L}/reviews`], "PUT one review": ["PUT", `${L}/reviews/${encodeURIComponent(words[0])}`, { g: 3, ivl: 1, due: today, n: 1 }],
      "POST /api/events": ["POST", "/api/events", { type: "view", page: "/x", hash: "" }], "GET /api/plan": ["GET", "/api/plan"], "GET /api/skills": ["GET", "/api/skills"], "GET /api/grammar": ["GET", "/api/grammar"], "GET /api/questions": ["GET", "/api/questions"], "GET /api/cards": ["GET", "/api/cards"], "GET /api/roots": ["GET", "/api/roots"],
      "POST /api/read (5,000 letters)": ["POST", "/api/read", LONG], "POST login (wrong password)": ["POST", "/api/auth/login", { email: "nobody", password: "password1" }] };
    for (const [name, [m, p, b]] of Object.entries(kinds)) {
      const log = [], until = Date.now() + SECONDS * 1000;
      let size = 0, k = 0;
      await Promise.all(Array.from({ length: Number(opt.workers) }, async () => { while (Date.now() < until) {
        const who = name.startsWith("POST login") ? { ip: `10.9.${(k >> 8) & 255}.${k & 255}` } : { ...w, etags: null };
        size = Buffer.byteLength((await send(who, m, p, b && name.startsWith("POST login") ? { ...b, email: `x${k++}@example.com` } : b, log)).text); } }));
      out[name] = { ...summary(log, SECONDS), KB: Math.round(size / 1024) };
    }
    console.table(out);
  } else if (mode === "learners" || mode === "flood") {
    const out = {};
    for (const n of counts) {
      const people = await accounts(n), bad = mode === "flood" ? (await accounts(1))[0] : null, log = [], badLog = [];
      if (bad) bad.ip = "10.200.0.1";
      // everyone arrives within two clicks' time and counting starts a little after that, when they are spread over the
      // pages. With --together the arrival itself is what counts: first visits, nothing kept by the browser yet.
      const spread = opt.together ? 5000 : THINK * 2, warm = opt.together ? 0 : spread + 3000, from = Date.now() + warm, until = from + SECONDS * 1000;
      await Promise.all([...people.map((w) => live(w, log, until, spread)), ...(bad ? [sleep(warm).then(() => flooder(bad, until, badLog, Number(opt.workers), opt.path))] : [])]);
      const kept = log.filter((x) => x.at >= from && x.at <= until + 1000);
      out[`${n} learners`] = summary(noAI(kept), SECONDS);
      if (bad) out[`${n}: the flooding account`] = summary(badLog, SECONDS);
      if (process.env.SHOW_429) console.log([...new Set(log.filter((x) => x.status === 429).map((x) => `${x.method} ${x.path}`))]);
      await sleep(2000);
    }
    console.table(out);
  } else console.error(`Unknown test "${mode}": use routes, learners or flood.`);
} finally {
  await pool.query("DELETE FROM users WHERE email LIKE $1", [`${tag}-%`]);
  await pool.end();
  agent.destroy();
}
