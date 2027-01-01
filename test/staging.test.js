// The staging copy is kept out of search engines, and the live site is not.
//   TEST_DATABASE_URL=postgres://… npm test
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

if (!process.env.TEST_DATABASE_URL) { console.log("Set TEST_DATABASE_URL to run the staging tests."); process.exit(0); }

async function robots(port, NOINDEX) {
  const p = spawn(process.execPath, [fileURLToPath(new URL("../server/index.js", import.meta.url))],
    { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL, PORT: String(port), PLAN_SCHEDULER: "off", NOINDEX }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise((ok, no) => { p.stdout.on("data", (d) => /running at/.test(d) && ok()); p.once("exit", () => no(new Error("server stopped"))); });
    return await Promise.all(["/", "/privacy.html", "/api/health"].map(async (u) => (await fetch(`http://localhost:${port}${u}`)).headers.get("x-robots-tag")));
  } finally { p.kill(); }
}

test("NOINDEX=on marks every answer noindex", async () => assert.deepEqual(await robots(4161, "on"), Array(3).fill("noindex, nofollow")));
test("without it nothing is marked", async () => assert.deepEqual(await robots(4162, ""), [null, null, null]));
