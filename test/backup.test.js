// The daily backup and restoring it, against the real server, a second database and a stand-in for the storage bucket.
//   TEST_DATABASE_URL=postgres://… npm test      (see plan.test.js)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";

if (!process.env.TEST_DATABASE_URL) { console.log("Set TEST_DATABASE_URL to run the backup tests."); process.exit(0); }
const PORT = 4170, tag = `backup-${process.pid}`, COPY = `hanja_restore_${process.pid}`;
const copyUrl = Object.assign(new URL(process.env.TEST_DATABASE_URL), { pathname: `/${COPY}` }).href;
Object.assign(process.env, { DATABASE_URL: process.env.TEST_DATABASE_URL, BACKUP_BUCKET_URL: "http://localhost:4171/backups/", BACKUP_ACCESS_KEY_ID: "test",
  BACKUP_SECRET_ACCESS_KEY: "test", BACKUP_PASSPHRASE: "a passphrase only for tests" });
const { pool } = await import("../db/pool.js");
const { makeBackup, loadBackup, runBackup, listBackups, readBackup, KEEP_DAYS } = await import("../server/backup.js");
const q = (sql, p) => pool.query(sql, p).then((r) => r.rows);
const path = (f) => fileURLToPath(new URL(f, import.meta.url));
// not spawnSync: the stand-in bucket lives in this process and has to keep answering
const node = (args, env = {}) => new Promise((ok) => execFile(process.execPath, args, { timeout: 30_000, env: { ...process.env, ...env } }, (e, stdout, stderr) => ok({ status: e ? e.code : 0, stdout, stderr })));
const DAY = 86400e3, objects = new Map();
let server, bucket, copy, asked = 0;

const post = (url, body, cookie) => fetch(`http://localhost:${PORT}${url}`, { method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const join = async (name) => {
  const r = await post("/api/auth/signup", { email: `${tag}-${name}@example.com`, password: "password1" });
  assert.equal(r.status, 201);
  const [u] = await q("SELECT u.id, l.id AS learner FROM users u JOIN learners l ON l.user_id = u.id WHERE email = $1", [`${tag}-${name}@example.com`]);
  return { ...u, cookie: r.headers.get("set-cookie").split(";")[0] };
};
const emptyCopy = async () => {
  await copy?.end();
  await q(`DROP DATABASE IF EXISTS ${COPY} WITH (FORCE)`); await q(`CREATE DATABASE ${COPY}`);
  assert.equal((await node([path("../db/migrate.js")], { DATABASE_URL: copyUrl })).status, 0);
  copy = new pg.Client({ connectionString: copyUrl }); await copy.connect();
};

before(async () => {
  bucket = http.createServer((req, res) => {      // the four S3 calls the app uses, two keys to a page
    asked++;
    const url = new URL(req.url, "http://x"), key = decodeURIComponent(url.pathname.replace("/backups", "").slice(1)), got = [];
    if (!/^AWS4-HMAC-SHA256 Credential=test\//.test(req.headers.authorization)) return res.writeHead(403).end();
    req.on("data", (d) => got.push(d)).on("end", () => {
      if (req.method === "PUT") { objects.set(key, { body: Buffer.concat(got), at: new Date() }); return res.end(); }
      if (req.method === "DELETE") { objects.delete(key); return res.writeHead(204).end(); }
      if (key) return objects.has(key) ? res.end(objects.get(key).body) : res.writeHead(404).end();
      const from = Number(url.searchParams.get("continuation-token") || 0), all = [...objects].filter(([k]) => k.startsWith(url.searchParams.get("prefix"))).sort();
      res.end(`<ListBucketResult>${all.slice(from, from + 2).map(([k, o]) => `<Contents><Key>${k}</Key><LastModified>${o.at.toISOString()}</LastModified><Size>${o.body.length}</Size></Contents>`).join("")}${
        from + 2 < all.length ? `<NextContinuationToken>${from + 2}</NextContinuationToken>` : ""}</ListBucketResult>`);
    });
  });
  await new Promise((ok) => bucket.listen(4171, ok));
  server = spawn(process.execPath, [path("../server/index.js")], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, PORT: String(PORT), PLAN_SCHEDULER: "off", ADMIN_EMAIL: "", FREE_EMAILS: "" } });
  await new Promise((ok, no) => { server.stdout.on("data", (d) => /Daily backup: on/.test(d) && ok()); server.once("exit", () => no(new Error("server stopped"))); });
});
after(async () => {
  server.kill(); bucket.close(); await copy?.end();
  await q(`DROP DATABASE IF EXISTS ${COPY} WITH (FORCE)`); await q("DELETE FROM users WHERE email LIKE $1", [`${tag}-%`]); await pool.end();
});

test("a restored backup holds every row, and leaves out accounts deleted since", async () => {
  const stays = await join("stays"), leaves = await join("leaves");
  for (const u of [stays, leaves]) {
    const [s] = await q(`INSERT INTO roleplay_sessions (user_id, scenario_id, learner_level, messages) VALUES ($1, 'x', 3, $2) RETURNING id`, [u.id, JSON.stringify([{ text: "안녕 \"하세요\"\n둘째 줄 \\ 😀" }])]);
    await q("INSERT INTO roleplay_turns (session_id, user_id, learner_text, issue_types, cost_usd) SELECT $1, $2, 'line ' || n, '{honorific,\"a,b\"}', 0.000123 FROM generate_series(1, 1201) n", [s.id, u.id]);
    await q("INSERT INTO question_attempts (learner_id, question_id, correct) VALUES ($1, '36R5', true)", [u.learner]);
    await q("INSERT INTO study_days VALUES ($1, '2026-12-31')", [u.learner]);
    await q("INSERT INTO ai_calls (user_id, feature, latency_ms, error) VALUES ($1, 'explain', 5, 'x')", [u.id]);
  }
  const done = await runBackup();
  assert.match(done.key, /^daily\/\d{4}-\d\d-\d\d\.hhb$/);
  const { file } = await readBackup();
  assert.ok(!file.includes("example.com") && !file.includes("line 1"), "nothing readable in the file");

  assert.equal((await post("/api/auth/delete", { password: "password1" }, leaves.cookie)).status, 200);
  for (let i = 0; i < 60 && !objects.has(`deleted/${leaves.id}`); i++) await new Promise((ok) => setTimeout(ok, 50));
  assert.ok(objects.has(`deleted/${leaves.id}`));

  await emptyCopy();
  const out = await node([path("../tools/backup.js"), "restore"], { DATABASE_URL: copyUrl });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /1 account\(s\) that were deleted after this backup/);
  assert.ok(!("sessions" in done.counts) && !("words" in done.counts));
  // other test files are writing to this database at the same time, so compare only the rows of the account that stays
  const mine = async (db, t) => (await db.query(`SELECT to_jsonb(t)::text AS r FROM ${t} t ORDER BY 1`)).rows.map((r) => r.r).filter((r) => r.includes(stays.id) || r.includes(stays.learner));
  for (const t of ["users", "learners", "study_days", "question_attempts", "roleplay_sessions", "roleplay_turns", "ai_calls"]) {
    const rows = await mine(pool, t);
    assert.ok(rows.length, t); assert.deepEqual(await mine(copy, t), rows, t);
  }
  assert.equal((await copy.query("SELECT count(*)::int AS n FROM roleplay_turns WHERE user_id = $1", [stays.id])).rows[0].n, 1201);
  assert.equal((await copy.query("SELECT 1 FROM ai_calls WHERE user_id = $1", [leaves.id])).rowCount, 0);
  // the restored app can go on: new numbered rows don't collide with restored ones
  await copy.query("INSERT INTO roleplay_turns (session_id, user_id) SELECT session_id, user_id FROM roleplay_turns LIMIT 1");
  const again = await node([path("../tools/backup.js"), "restore"], { DATABASE_URL: copyUrl });
  assert.equal(again.status, 1); assert.match(again.stderr, /already has rows/);
});

test("a wrong passphrase or a damaged file changes nothing", async () => {
  await emptyCopy();
  const { file } = await makeBackup(process.env.BACKUP_PASSPHRASE);
  await assert.rejects(loadBackup(copy, file, "another passphrase for tests"), /could not be opened/);
  const bad = Buffer.from(file); bad[bad.length >> 1] ^= 1;
  await assert.rejects(loadBackup(copy, bad, process.env.BACKUP_PASSPHRASE), /could not be opened/);
  await assert.rejects(loadBackup(copy, Buffer.from("hello"), process.env.BACKUP_PASSPHRASE), /not a/);
  assert.equal((await copy.query("SELECT 1 FROM users")).rowCount, 0);
  await assert.rejects(makeBackup("short"), /20 characters/);
});

test("one file a day, and old ones go after two weeks", async () => {
  objects.clear();
  for (let d = 0; d < KEEP_DAYS + 2; d++) { const at = new Date(Date.parse("2027-02-20T00:30:00Z") + d * DAY); objects.set(`daily/${at.toISOString().slice(0, 10)}.hhb`, { body: Buffer.from("x"), at }); }
  assert.ok(await runBackup({ now: new Date("2027-03-08T00:30:00Z") }));
  assert.equal(await runBackup({ now: new Date("2027-03-08T01:30:00Z") }), null);
  const files = await listBackups();
  assert.equal(files.length, KEEP_DAYS);
  assert.equal(files[0].key, "daily/2027-02-23.hhb");
  assert.equal(files.at(-1).key, "daily/2027-03-08.hhb");
});

test("old files go even when today's backup fails, and nothing runs when backups are off", async () => {
  objects.clear();
  objects.set("daily/2026-01-01.hhb", { body: Buffer.from("old"), at: new Date("2026-01-01") });
  objects.set("deleted/old", { body: Buffer.from("-"), at: new Date("2026-01-01") });
  const keep = process.env.BACKUP_PASSPHRASE;
  process.env.BACKUP_PASSPHRASE = "short";
  await assert.rejects(runBackup());
  assert.equal(objects.size, 0);
  delete process.env.BACKUP_PASSPHRASE;
  const before = asked;
  await assert.rejects(runBackup(), /Set BACKUP_/);
  assert.equal(asked, before);
  process.env.BACKUP_PASSPHRASE = keep;
});
