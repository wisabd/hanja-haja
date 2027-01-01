// What must hold however the server is used: broken requests don't stop it, the message allowance and the AI spending
// cap can't be passed by sending many requests at once, and the weekly check survives skipped tasks.
//   TEST_DATABASE_URL=postgres://… npm test      (see plan.test.js)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

if (!process.env.TEST_DATABASE_URL) { console.log("Set TEST_DATABASE_URL to run the safety tests."); process.exit(0); }
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
delete process.env.ANTHROPIC_AUTH_TOKEN;
Object.assign(process.env, { ANTHROPIC_BASE_URL: "http://localhost:4139", ANTHROPIC_API_KEY: "mock" });

const { pool } = await import("../db/pool.js");
const { readBudget } = await import("../server/budget.js");
const { runDue, activePlan } = await import("../server/plan/service.js");
const q = (sql, p) => pool.query(sql, p).then((r) => r.rows);
const file = (p) => fileURLToPath(new URL(p, import.meta.url));
const children = [], emails = [];

// Starts the real server in its own process, as Render does
async function serve(port, env = {}) {
  const p = spawn(process.execPath, [file("../server/index.js")], { env: { ...process.env, PORT: String(port), PLAN_SCHEDULER: "off", RESEND_API_KEY: "", ADMIN_EMAIL: "", FREE_EMAILS: "", ROLEPLAY_MONTHLY_MESSAGES: "3", AI_DAILY_BUDGET_USD: "off", ...env }, stdio: ["ignore", "pipe", "inherit"] });
  children.push(p);
  await new Promise((ok, no) => { p.stdout.on("data", (d) => /running at/.test(d) && ok()); p.once("exit", () => no(new Error("server stopped"))); });
  const url = `http://localhost:${port}`;
  const call = (path, { cookie, body } = {}) => fetch(url + path, { method: body ? "POST" : "GET", headers: { ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body) });
  const join = async (tag) => {
    const email = `safety-${process.pid}-${tag}@example.com`; emails.push(email);
    const r = await call("/api/auth/signup", { body: { email, password: "password1" } });
    assert.equal(r.status, 201);
    return r.headers.get("set-cookie").split(";")[0];
  };
  return { call, join, alive: () => p.exitCode === null };
}
const talk = async (s, cookie, id = "cafe-order") => (await (await s.call("/api/roleplay/sessions", { cookie, body: { scenarioId: id, level: 2 } })).json()).session.id;
const say = (s, cookie, id) => s.call(`/api/roleplay/sessions/${id}/turn`, { cookie, body: { text: "안녕하세요, 저는 커피를 마시고 싶어요." } });

// places still held by the newest account; they are given back just after the answer is sent, so wait a moment
async function holdsLeft() {
  for (let i = 0; ; i++) {
    const [{ n }] = await q("SELECT count(*)::int AS n FROM message_holds h JOIN users u ON u.id = h.user_id WHERE u.email = $1", [emails.at(-1)]);
    if (!n || i === 40) return n;
    await new Promise((ok) => setTimeout(ok, 50));
  }
}

let spendBefore;
before(async () => {
  spendBefore = await q("SELECT day::text, cost_usd, calls, told FROM ai_spend WHERE day = (now() AT TIME ZONE 'UTC')::date");
  const mock = spawn(process.execPath, [file("../tools/mock-claude.js")], { env: { ...process.env, MOCK_PORT: "4139", MOCK_DELAY: "150" } });
  children.push(mock);
  await new Promise((ok) => mock.stdout.once("data", ok));
});
after(async () => {
  children.forEach((c) => c.kill());
  await q("DELETE FROM users WHERE email = ANY($1)", [emails]);
  await pool.end();
});

test("a broken session cookie is treated as signed out", async () => {
  const s = await serve(4140);
  const r = await s.call("/api/auth/me", { cookie: "hh_session=%" });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).user, null);
  assert.ok(s.alive());
});

test("a sign-up while the database is down is an error, and the server keeps running", async () => {
  const s = await serve(4141, { DATABASE_URL: "postgres://localhost:1/none" });
  assert.equal((await s.call("/api/auth/signup", { body: { email: "down@example.com", password: "password1" } })).status, 500);
  assert.equal((await s.call("/api/health")).status, 503);
  assert.ok(s.alive());
});

test("many messages at once can't pass the monthly allowance", async () => {
  const s = await serve(4142), cookie = await s.join("burst");
  const ids = await Promise.all(Array.from({ length: 12 }, () => talk(s, cookie)));
  const codes = (await Promise.all(ids.map((id) => say(s, cookie, id)))).map((r) => r.status);
  assert.deepEqual([codes.filter((c) => c === 200).length, codes.filter((c) => c === 429).length], [3, 9]);
  assert.equal(await holdsLeft(), 0, "every place is given back");
});

test("a message that fails doesn't use up the allowance", async () => {
  const s = await serve(4143, { ANTHROPIC_BASE_URL: "http://localhost:1" }), cookie = await s.join("fail");
  const id = await talk(s, cookie);
  assert.equal((await say(s, cookie, id)).status, 502);
  assert.equal((await (await s.call("/api/roleplay/scenarios", { cookie })).json()).plan.left, 3);
  assert.equal(await holdsLeft(), 0);
});

test("the daily spending cap stops Claude calls for everyone", async () => {
  const set = (cost) => q("INSERT INTO ai_spend (day, cost_usd) VALUES ((now() AT TIME ZONE 'UTC')::date, $1) ON CONFLICT (day) DO UPDATE SET cost_usd = $1", [cost]);
  try {
    await set(0);
    const s = await serve(4144, { AI_DAILY_BUDGET_USD: "2", RESEARCH_LOG: "off" }), cookie = await s.join("cap");
    const id = await talk(s, cookie);
    assert.equal((await say(s, cookie, id)).status, 200);
    const [day] = await q("SELECT cost_usd::float AS cost, calls FROM ai_spend WHERE day = (now() AT TIME ZONE 'UTC')::date");
    assert.ok(day.cost > 0 && day.calls >= 2, "spending is counted with the research log off");
    await set(2);
    const r = await say(s, cookie, id);
    assert.equal(r.status, 503);
    assert.match((await r.json()).message, /come back tomorrow/);
  } finally {
    await q("DELETE FROM ai_spend WHERE day = (now() AT TIME ZONE 'UTC')::date");
    for (const r of spendBefore) await q("INSERT INTO ai_spend (day, cost_usd, calls, told) VALUES ($1,$2,$3,$4)", [r.day, r.cost_usd, r.calls, r.told]);
  }
});

test("the cap setting", () => {
  assert.deepEqual([undefined, "", "8", "$2.50", "0", "off", "lots"].map(readBudget), [5, 5, 8, 2.5, 0, null, 5]);
});

test("the mid-week check works when every task behind the goal was skipped", async () => {
  for (const ai of [true, false]) {
    const email = `safety-${process.pid}-week-${ai}@example.com`; emails.push(email);
    const [u] = await q("INSERT INTO users (email, password_hash, pay_code) VALUES ($1, 'x', $1) RETURNING id", [email]);
    const [l] = await q("INSERT INTO learners (user_id) VALUES ($1) RETURNING id", [u.id]);
    await q("INSERT INTO plan_settings (learner_id, minutes_per_day, level) VALUES ($1, 20, 2)", [l.id]);
    if (!ai) await q("INSERT INTO plan_runs (learner_id, kind, planner, used_ai) SELECT $1, 'plan', 'claude', true FROM generate_series(1, 4)", [l.id]);
    const me = { id: l.id, user_id: u.id, owner: false };
    await runDue(me);
    const p = await activePlan(l.id);
    await q("UPDATE learning_plans SET goal = goal || '{\"metric\":\"words_known\"}' WHERE id = $1", [p.id]);
    await q("UPDATE plan_tasks SET status = 'skipped' WHERE plan_id = $1 AND kind LIKE '%_words'", [p.id]);
    await q("UPDATE learning_plans SET starts_at = now() - interval '5 days', ends_at = now() + interval '2 days' WHERE id = $1", [p.id]);
    await runDue(me);
    const now = await activePlan(l.id);
    assert.ok(now.checked_at, `checked (${ai ? "Claude" : "rules"})`);
    assert.equal(now.checks[0].pace, "behind");
  }
});

test("odd requests get a plain 4xx answer, never a hang or a server error", async () => {
  const s = await serve(4193), cookie = await s.join("odd");
  const { user } = await (await s.call("/api/auth/me", { cookie })).json(), mine = `/api/learners/${user.learnerId}`;
  const send = (path, method, body) => fetch(`http://localhost:4193${path}`, { method, headers: { cookie, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body), signal: AbortSignal.timeout(5000) }).then((r) => r.status);
  const card = { g: 3, ivl: 1, due: "2027-01-05", n: 1 };
  assert.equal(await send(`${mine}/reviews/import`, "POST", { days: 5 }), 200, "days that aren't a list are ignored");
  assert.equal(await send(`${mine}/reviews/import`, "POST", { days: ["2027-02-31", "2027-01-02"], cards: { a: card, b: { ...card, due: "2027-99-99" } } }), 200);
  const kept = await (await s.call(`${mine}/reviews`, { cookie })).json();
  assert.deepEqual([Object.keys(kept.cards), kept.days], [["a"], ["2027-01-02"]], "one bad row doesn't lose the good ones");
  assert.equal(await send(`${mine}/days`, "POST", { day: "2027-02-31" }), 400);
  assert.equal(await send(`${mine}/reviews/x`, "PUT", { ...card, n: 99999999999 }), 400);
  assert.equal(await send(`${mine}/grammar`, "PUT", { level: "I", pattern: "a\u0000b", learned: true }), 400);
  assert.equal(await send(`${mine}/days`, "POST", "{broken"), 400);
  assert.equal(await send(`${mine}/days`, "POST", { day: "x".repeat(300000) }), 413);
  assert.ok(s.alive());
});

test("one address can't try a password on many accounts, and a right one isn't counted", async () => {
  const s = await serve(4194), email = `safety-${process.pid}-many@example.com`;
  await s.join("many");
  const login = (e, password) => s.call("/api/auth/login", { body: { email: e, password } }).then((r) => r.status);
  for (let i = 0; i < 5; i++) assert.equal(await login(email, "password1"), 200);
  const wrong = await Promise.all(Array.from({ length: 50 }, (_, i) => login(`nobody${i}@example.com`, "password1")));
  assert.ok(wrong.every((x) => x === 401));
  assert.equal(await login("nobody99@example.com", "password1"), 429);
});

test("every page carries the browser protections", async () => {
  const s = await serve(4195);
  for (const path of ["/", "/account.html", "/api/auth/me"]) {
    const h = (await s.call(path)).headers;
    assert.equal(h.get("x-content-type-options"), "nosniff");
    assert.match(h.get("content-security-policy"), /frame-ancestors 'self'/);
    assert.ok(h.get("referrer-policy"));
  }
});

test("text a learner chose can't run as a formula in the owner's spreadsheet", async () => {
  const { plain } = await import("../server/roleplay/telemetry.js");
  for (const x of ["=1+1", "+cmd", "-2+3", "@SUM(A1)"]) assert.equal(plain(x, x), `'${x}`);
  for (const x of ["학교", "-0.5", "a=b"]) assert.equal(plain(x, x), x);
});

test("behind Render's proxy, one visitor's wrong passwords don't lock out the others", async () => {
  const s = await serve(4196, { TRUST_PROXY: "1", NODE_ENV: "production" }), email = `safety-${process.pid}-proxy@example.com`;
  await s.join("proxy");
  const login = (ip, e, password) => fetch("http://localhost:4196/api/auth/login", { method: "POST", body: JSON.stringify({ email: e, password }),
    headers: { "content-type": "application/json", "cf-connecting-ip": ip, "x-forwarded-for": `${ip}, 172.70.0.1` } }).then((r) => r.status);
  await Promise.all(Array.from({ length: 50 }, (_, i) => login("203.0.113.5", `nobody${i}@example.com`, "password1")));
  assert.equal(await login("203.0.113.5", email, "password1"), 429);
  assert.equal(await login("203.0.113.6", email, "password1"), 200);
  assert.ok((await s.call("/")).headers.get("strict-transport-security"));
});
