// Every check a change must pass before it goes to main. GitHub runs the same command on each pull request.
//   npm run check
// Needs Postgres running on this computer. It uses a database of its own (hanja_check), which it deletes and
// makes again on every run. The app's database, .env keys and learners are never touched, and no check calls the real Claude.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import dotenv from "dotenv";
import pg from "pg";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DB = "hanja_check";
const read = (f) => readFileSync(join(ROOT, f), "utf8");
const files = (dir, ext) => readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && ext.some((x) => e.name.endsWith(x))).map((e) => relative(ROOT, join(e.parentPath, e.name)).replaceAll("\\", "/"));
const pages = files("public", [".html"]).filter((f) => !/\/google[0-9a-f]+\.html$/.test(f));
const problems = (list) => { if (list.length) throw new Error(list.join("\n")); };

// The scripts a page loads or holds: { src } or { code }, and whether it is a module.
const scriptsIn = (html) => [...html.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map(([, attrs, code]) => ({
  src: (attrs.match(/\bsrc="([^"]+)"/) || [])[1], code, type: (attrs.match(/\btype="([^"]+)"/) || [])[1] || "",
}));
// Files on this site that a page needs: its scripts, styles and icon.
const needs = (html) => [...new Set([...scriptsIn(html).map((s) => s.src), ...[...html.matchAll(/<link\b[^>]*\bhref="([^"]+)"/gi)].map((m) => m[1])]
  .filter((u) => u && !/^(https?:)?\/\//.test(u)).map((u) => u.replace(/^\//, "").replace(/[?#].*/, "")))];

function syntax() {
  const bad = [];
  for (const f of ["server", "db", "tools", "test"].flatMap((d) => files(d, [".js"]))) {
    const r = spawnSync(process.execPath, ["--check", join(ROOT, f)], { encoding: "utf8" });
    if (r.status !== 0) bad.push(`${f}\n${r.stderr.trim()}`);
  }
  // Browser files: plain scripts, and the ones written inside pages.
  const compile = (code, filename, lineOffset = 0) => { try { new vm.Script(code, { filename, lineOffset }); } catch (e) { bad.push(e.stack.split("\n").slice(0, 5).join("\n")); } };
  for (const f of files("public", [".js"])) compile(read(f), f);
  for (const f of pages) {
    const html = read(f);
    for (const s of scriptsIn(html)) if (!s.src && ["", "text/javascript"].includes(s.type)) compile(s.code, f, html.slice(0, html.indexOf(s.code)).split("\n").length - 1);
  }
  for (const f of ["server", "seed"].flatMap((d) => files(d, [".json"]))) { try { JSON.parse(read(f)); } catch (e) { bad.push(`${f}: ${e.message}`); } }
  problems(bad);
}

function links() {
  const bad = [];
  for (const f of pages) {
    const html = read(f);
    const to = [...html.matchAll(/<a\b[^>]*\bhref="([\w./-]+\.html)(?:[?#][^"]*)?"/gi)].map((m) => m[1].replace(/^\//, ""));
    for (const u of new Set([...needs(html), ...to])) if (!existsSync(join(ROOT, "public", u))) bad.push(`${f} points to ${u}, which does not exist`);
  }
  problems(bad);
}

// The Postgres server to use: DATABASE_URL from the terminal or .env, always with our own database name.
function databaseUrl() {
  const saved = existsSync(join(ROOT, ".env")) ? dotenv.parse(read(".env")).DATABASE_URL : "";
  const url = new URL(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || saved || "postgres://postgres:postgres@localhost:5432/x");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.searchParams.has("host")) throw new Error(`The checks only run on a Postgres on this computer, not on ${url.hostname}. Set TEST_DATABASE_URL to a local one.`);
  url.pathname = `/${DB}`;
  return url.href;
}

async function freshDatabase(url) {
  const admin = new URL(url); admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.href });
  try { await client.connect(); } catch (e) { throw new Error(`Could not reach Postgres at ${admin.host} (${e.message || e.code}). Is it running, and is the password in .env right?`); }
  try {
    await client.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${DB}`);
  } finally { await client.end(); }
}

// Settings for everything we start: no .env and no real keys, so nothing can email anyone or spend API credit.
function cleanEnv(url) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC|RESEND|MAIL|ADMIN|FREE|UMAMI|ROLEPLAY|PLAN|READ|SCENES|AI|CLAUDE|TOSS|KOFI|BACKUP)_/.test(k)));
  return { ...env, DOTENV_CONFIG_PATH: join(ROOT, "no-env-file-for-checks"), DATABASE_URL: url, TEST_DATABASE_URL: url };
}

const run = (args, env) => { if (spawnSync(process.execPath, args, { cwd: ROOT, env, stdio: "inherit" }).status !== 0) throw new Error(`node ${args.join(" ")} failed`); };

const freePort = () => new Promise((ok, no) => { const s = createServer().once("error", no).listen(0, () => { const { port } = s.address(); s.close(() => ok(port)); }); });

// Starts the app and opens every page, signed out and then signed in.
async function startsAndServes(env) {
  const port = await freePort(), base = `http://localhost:${port}`;
  const app = spawn(process.execPath, ["server/index.js"], { cwd: ROOT, env: { ...env, PORT: String(port), PLAN_SCHEDULER: "off" }, stdio: ["ignore", "ignore", "inherit"] });
  const get = (path, headers = {}) => fetch(`${base}/${path}`, { redirect: "manual", headers: { accept: "text/html,*/*", ...headers }, signal: AbortSignal.timeout(15_000) });
  try {
    let healthy = false;
    for (let i = 0; i < 100 && !healthy && app.exitCode === null; i++) {
      healthy = await get("api/health").then((r) => r.ok, () => false);
      if (!healthy) await new Promise((ok) => setTimeout(ok, 200));
    }
    if (!healthy) throw new Error("The app did not start, or /api/health did not answer.");
    const bad = [];
    for (const f of pages) {
      const page = f.replace("public/", ""), r = await get(page);
      if (r.status === 302 && r.headers.get("location")?.startsWith("/account.html")) continue;      // needs an account, as intended
      if (r.status !== 200) { bad.push(`${page}, signed out: ${r.status}`); continue; }
      for (const u of needs(await r.text())) { const s = (await get(u)).status; if (s !== 200) bad.push(`${page} is open to everyone but its file ${u} answers ${s} signed out (see OPEN in server/auth.js)`); }
    }
    const joined = await fetch(`${base}/api/auth/signup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "check@example.com", password: "password1" }) });
    if (!joined.ok) throw new Error(`Sign-up answered ${joined.status}: ${await joined.text()}`);
    const cookie = joined.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    for (const f of pages) {
      const page = f.replace("public/", ""), r = await get(page, { cookie });
      if (r.status !== 200) { bad.push(`${page}, signed in: ${r.status}`); continue; }
      for (const u of needs(await r.text())) { const s = (await get(u, { cookie })).status; if (s !== 200) bad.push(`${page} needs ${u}, which answers ${s}`); }
    }
    problems(bad);
  } finally { app.kill(); }
}

let env;
const steps = [
  ["Code and JSON files have no syntax errors", syntax],
  ["Pages only point to files that exist", links],
  ["A new database can be set up, and set up again", async () => {
    const url = databaseUrl();
    await freshDatabase(url);
    env = cleanEnv(url);
    run(["db/prepare.js"], env);      // what npm start does on a first deploy...
    run(["db/migrate.js"], env);      // ...and on every one after it
  }],
  ["The app starts and every page opens", () => startsAndServes(env)],
  ["Tests", () => run(["--test", "--test-reporter=spec", "test/*.test.js"], env)],
];
for (const [name, step] of steps) {
  console.log(`\n▶ ${name}`);
  try { await step(); } catch (e) { console.error(`\n✗ ${name}\n${e.message}`); process.exit(1); }
  console.log(`✓ ${name}`);
}
console.log("\nAll checks passed.");
