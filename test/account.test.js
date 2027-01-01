// Password reset by email and account deletion, against the real server and a stand-in for Resend.
//   TEST_DATABASE_URL=postgres://… npm test      (see plan.test.js)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

if (!process.env.TEST_DATABASE_URL) { console.log("Set TEST_DATABASE_URL to run the account tests."); process.exit(0); }
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const { pool } = await import("../db/pool.js");
const q = (sql, p) => pool.query(sql, p).then((r) => r.rows);
const PORT = 4150, tag = `account-${process.pid}`, mails = [], OWNER = `${tag}-owner@example.com`;
let server, resend;
const mail = (name) => `${tag}-${name}@example.com`;
const post = (path, body, cookie) => fetch(`http://localhost:${PORT}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const cookieOf = (r) => r.headers.get("set-cookie")?.split(";")[0];
const me = async (cookie) => (await (await fetch(`http://localhost:${PORT}/api/auth/me`, { headers: { cookie } })).json()).user;
const join = async (email) => { const r = await post("/api/auth/signup", { email, password: "password1" }); assert.equal(r.status, 201); return cookieOf(r); };
const mailTo = async (email, n = 1) => { for (let i = 0; i < 60; i++) { const m = mails.filter((x) => x.to[0] === email); if (m.length >= n) return m[n - 1]; await new Promise((ok) => setTimeout(ok, 50)); } throw new Error("no email"); };
const tokenIn = (m) => m.text.match(/#reset=([\w-]+)/)[1];

before(async () => {
  resend = http.createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { mails.push(JSON.parse(b)); res.end("{}"); }); });
  await new Promise((ok) => resend.listen(4151, ok));
  server = spawn(process.execPath, [fileURLToPath(new URL("../server/index.js", import.meta.url))], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, PORT: String(PORT), PLAN_SCHEDULER: "off",
    RESEND_API_KEY: "test", RESEND_API_URL: "http://localhost:4151", MAIL_FROM: "Test <a@example.com>", ADMIN_EMAIL: "", FREE_EMAILS: OWNER, APP_URL: "https://app.example" } });
  await new Promise((ok, no) => { server.stdout.on("data", (d) => /running at/.test(d) && ok()); server.once("exit", () => no(new Error("server stopped"))); });
});
after(async () => { server.kill(); resend.close(); await q("DELETE FROM users WHERE email LIKE $1", [`${tag}-%`]); await pool.end(); });

test("a reset link changes the password once and signs out every device", async () => {
  const email = mail("reset"), old = await join(email);
  assert.equal((await post("/api/auth/forgot", { email: email.toUpperCase() })).status, 200);
  const m = await mailTo(email), token = tokenIn(m);
  assert.match(m.text, /https:\/\/app\.example\/account\.html#reset=/);
  assert.equal((await q("SELECT count(*)::int AS n FROM password_resets WHERE token_hash = $1", [token]))[0].n, 0, "the secret itself is not stored");
  assert.equal((await post("/api/auth/reset", { token, next: "short" })).status, 400);
  const both = await Promise.all([1, 2].map(() => post("/api/auth/reset", { token, next: "new-password" })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 400]);
  assert.equal(await me(old), null);
  assert.equal((await me(cookieOf(both.find((r) => r.ok)))).email, email);
  assert.equal((await post("/api/auth/login", { email, password: "password1" })).status, 401);
  assert.equal((await post("/api/auth/login", { email, password: "new-password" })).status, 200);
});

test("an expired link and an unknown email", async () => {
  const email = mail("late"); await join(email);
  await post("/api/auth/forgot", { email });
  const token = tokenIn(await mailTo(email));
  await q("UPDATE password_resets SET expires_at = now() - interval '1 second' WHERE user_id = (SELECT id FROM users WHERE email = $1)", [email]);
  assert.equal((await post("/api/auth/reset", { token, next: "new-password" })).status, 400);
  const a = await post("/api/auth/forgot", { email: mail("nobody") });
  assert.deepEqual([a.status, await a.json()], [200, { ok: true }]);
  // the 4th request within the hour sends nothing, and says nothing
  for (let i = 0; i < 3; i++) assert.equal((await post("/api/auth/forgot", { email })).status, 200);
  await new Promise((ok) => setTimeout(ok, 300));
  assert.equal(mails.filter((x) => x.to[0] === email).length, 3);
  assert.equal(mails.filter((x) => x.to[0] === mail("nobody")).length, 0);
});

test("deleting an account removes everything saved under it, and nobody else's", async () => {
  const email = mail("gone"), cookie = await join(email), other = await join(mail("stays"));
  const [u] = await q("SELECT u.id, l.id AS learner FROM users u JOIN learners l ON l.user_id = u.id WHERE u.email = $1", [email]);
  await post(`/api/learners/${u.learner}/days`, { day: "2026-12-31" }, cookie);
  await post("/api/roleplay/sessions", { scenarioId: "cafe-order", level: 2 }, cookie);
  await q("INSERT INTO ai_calls (user_id, feature, latency_ms, error) VALUES ($1, $2, 1, 'said something')", [u.id, tag]);
  const secret = `my name is Secret ${tag}`;
  await q(`INSERT INTO roleplay_turns (session_id, user_id, learner_text, issue_types, feedback) SELECT id, user_id, $2, '{honorific,particle}', 1 FROM roleplay_sessions WHERE user_id = $1`, [u.id, secret]);
  await q("INSERT INTO question_attempts (learner_id, question_id, choice, correct) VALUES ($1, '35R5', 1, true)", [u.learner]);
  const totals = async () => Object.fromEntries((await q("SELECT kind || ':' || key AS k, n::int FROM deleted_totals")).map((r) => [r.k, r.n]));
  const was = await totals();
  await q("INSERT INTO payments (kofi_transaction_id, user_id, amount, currency, email, from_name, raw) VALUES ($1, $2, 1, 'USD', $3, 'Name', '{\"a\":1}')", [tag, u.id, email]);
  assert.equal((await post("/api/auth/delete", { password: "wrong-one" }, cookie)).status, 401);
  assert.ok(await me(cookie));
  assert.equal((await post("/api/auth/delete", { password: "password1" }, cookie)).status, 200);
  assert.equal(await me(cookie), null);
  // every table that points at an account or a learner
  const refs = await q(`SELECT conrelid::regclass::text AS t, a.attname AS c, confrelid::regclass::text AS r FROM pg_constraint JOIN pg_attribute a ON a.attrelid = conrelid AND a.attnum = conkey[1]
    WHERE contype = 'f' AND confrelid IN ('users'::regclass, 'learners'::regclass)`);
  assert.ok(refs.length > 15);
  for (const { t, c, r } of refs) assert.equal((await q(`SELECT count(*)::int AS n FROM ${t} WHERE ${c} = $1`, [r === "users" ? u.id : u.learner]))[0].n, 0, `${t}.${c}`);
  assert.deepEqual(await q("DELETE FROM payments WHERE kofi_transaction_id = $1 RETURNING user_id, email, from_name, raw", [tag]), [{ user_id: null, email: null, from_name: null, raw: {} }]);
  assert.deepEqual(await q("DELETE FROM ai_calls WHERE feature = $1 RETURNING user_id, error, created_at = date_trunc('day', created_at) AS day_only", [tag]), [{ user_id: null, error: null, day_only: true }]);
  // only counts are kept, added to one running total
  const now = await totals(), keys = ["roleplay messages:cafe-order", "coach issues:honorific", "coach issues:particle", "coach notes rated:helpful", "answered right:35R5"];
  for (const k of keys) assert.equal(now[k], (was[k] || 0) + 1, k);
  // and what the person wrote is in no table at all
  for (const { t } of await q("SELECT quote_ident(table_name) AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'"))
    assert.equal((await q(`SELECT count(*)::int AS n FROM ${t} x WHERE strpos(x::text, $1) > 0 OR strpos(x::text, $2) > 0`, [secret, u.id]))[0].n, 0, t);
  assert.ok(await me(other));
  await join(email);          // the address can be used again
});

test("the owner's account can't be deleted", async () => {
  const cookie = await join(OWNER);
  assert.equal((await post("/api/auth/delete", { password: "password1" }, cookie)).status, 403);
  assert.ok(await me(cookie));
});

test("conversations are exported only for learners who ticked the research box, without email, name or activity text", async () => {
  const owner = cookieOf(await post("/api/auth/login", { email: OWNER, password: "password1" })), people = {};
  for (const [who, research] of [["yes", true], ["no", false], ["odd", "true"], ["silent", undefined]]) {
    const r = await post("/api/auth/signup", { email: mail(who), password: "password1", name: `Name ${who} ${tag}`, research });
    assert.equal(r.status, 201);
    const cookie = cookieOf(r), said = `${who} said ${tag}`;
    await post("/api/roleplay/sessions", { scenarioId: "cafe-order", level: 2 }, cookie);
    await q("INSERT INTO roleplay_turns (session_id, user_id, learner_text) SELECT s.id, s.user_id, $2 FROM roleplay_sessions s JOIN users u ON u.id = s.user_id WHERE u.email = $1", [mail(who), said]);
    await q("INSERT INTO activity_log (user_id, kind, method, path, detail) SELECT id, 'api', 'POST', '/api/roleplay/sessions/x/messages', jsonb_build_object('text', $2::text, 'level', 2) FROM users WHERE email = $1", [mail(who), said]);
    await q(`INSERT INTO plan_runs (learner_id, kind, planner, steps) SELECT l.id, 'plan', 'rules', jsonb_build_array($2::text) FROM learners l JOIN users u ON u.id = l.user_id WHERE u.email = $1`, [mail(who), said]);
    people[who] = { cookie, said };
  }
  const get = async (path) => { const r = await fetch(`http://localhost:${PORT}${path}`, { headers: { cookie: owner } }); assert.equal(r.status, 200, path); return r.text(); };
  const has = async (path, ...want) => { const t = await get(path); for (const who in people) assert.equal(t.includes(people[who].said), want.includes(who), `${path} ${who}`); return t; };
  const files = ["/admin/usage/export/chats.csv", "/admin/usage/export/plans.csv", "/api/roleplay/export?format=csv", "/api/roleplay/export?format=json"];
  for (const f of files) { const t = await has(f, "yes"); assert.ok(!t.includes(mail("yes")) && !t.includes(`Name yes ${tag}`), f); }
  assert.match(await has("/admin/usage/export/activity.csv"), /level/);
  // changed on the account page, both ways
  assert.equal((await me(people.yes.cookie)).research, true);
  assert.equal((await post("/api/auth/research", { on: false }, people.yes.cookie)).status, 200);
  assert.equal((await post("/api/auth/research", { on: true }, people.no.cookie)).status, 200);
  assert.equal((await post("/api/auth/research", { on: "yes" }, people.odd.cookie)).status, 400);
  assert.equal((await post("/api/auth/research", { on: true })).status, 401);
  for (const f of files) await has(f, "no");
  // what is typed in a conversation isn't copied into the activity log
  const typed = `typed ${tag}`;
  await post("/api/roleplay/sessions/00000000-0000-4000-8000-000000000000/messages", { text: typed, wish: typed, to: "x" }, people.no.cookie);
  let row; for (let i = 0; i < 40 && !row; i++) { [row] = await q("SELECT detail FROM activity_log WHERE path LIKE '%8000-000000000000%' AND user_id = (SELECT id FROM users WHERE email = $1)", [mail("no")]); await new Promise((ok) => setTimeout(ok, 25)); }
  assert.deepEqual(row.detail, { to: "x" });
});

test("accounts from before the research box are asked once, and count as no until they answer", async () => {
  for (const on of [true, false]) {
    const email = mail(`before-${on}`), cookie = await join(email);
    assert.equal((await me(cookie)).askResearch, false, "someone who saw the box at sign-up isn't asked");
    await q("UPDATE users SET research_consent_at = NULL WHERE email = $1", [email]);      // as the migration leaves older accounts
    const u = await me(cookie);
    assert.deepEqual([u.askResearch, u.research], [true, false]);
    assert.equal((await post("/api/auth/research", { on }, cookie)).status, 200);
    const after = await me(cookie);
    assert.deepEqual([after.askResearch, after.research], [false, on]);
  }
});

test("visitors can read the privacy page", async () => {
  const r = await fetch(`http://localhost:${PORT}/privacy.html`, { redirect: "manual" });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /개인정보 처리방침/);
});
