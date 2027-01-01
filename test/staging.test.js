// The staging copy is kept out of search engines and always shows its newest pages; the live site is unchanged.
//   TEST_DATABASE_URL=postgres://… npm test
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

if (!process.env.TEST_DATABASE_URL) { console.log("Set TEST_DATABASE_URL to run the staging tests."); process.exit(0); }

async function headers(port, NOINDEX) {
  const p = spawn(process.execPath, [fileURLToPath(new URL("../server/index.js", import.meta.url))],
    { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL, PORT: String(port), PLAN_SCHEDULER: "off", NOINDEX }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise((ok, no) => { p.stdout.on("data", (d) => /running at/.test(d) && ok()); p.once("exit", () => no(new Error("server stopped"))); });
    return await Promise.all(["/", "/privacy.html", "/api/health"].map(async (u) => (await fetch(`http://localhost:${port}${u}`)).headers)).then((h) => ({ robots: h.map((x) => x.get("x-robots-tag")), cache: h[1].get("cache-control") }));
  } finally { p.kill(); }
}

test("NOINDEX=on: every answer is noindex and pages are checked on each visit", async () =>
  assert.deepEqual(await headers(4161, "on"), { robots: Array(3).fill("noindex, nofollow"), cache: "private, no-cache" }));
test("without it nothing is marked and pages keep their hour", async () =>
  assert.deepEqual(await headers(4162, ""), { robots: [null, null, null], cache: "private, max-age=3600" }));
