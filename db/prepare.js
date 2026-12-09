// Runs before the server starts (npm start): applies the schema, then loads the content
// from seed/*.json only when it changed since the last load (or the database is empty).
// Learner accounts, payments and progress are never touched. Safe on every restart.
import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { pool } from "./pool.js";

const run = (script) => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url))], { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`${script} failed`);
};

run("./migrate.js");

const seedDir = new URL("../seed/", import.meta.url);
const hash = createHash("sha256");
for (const f of (await readdir(seedDir)).filter((f) => f.endsWith(".json")).sort()) hash.update(f).update(await readFile(new URL(f, seedDir)));
const version = hash.digest("hex");

try {
  await pool.query("CREATE TABLE IF NOT EXISTS app_meta (key text PRIMARY KEY, value text NOT NULL)");
  const { rows } = await pool.query("SELECT value FROM app_meta WHERE key = 'seed_version'");
  const { rows: [{ n }] } = await pool.query("SELECT count(*)::int AS n FROM words");
  if (rows[0]?.value === version && n > 0) {
    console.log("Content is up to date.");
  } else {
    run("./seed.js");
    await pool.query("INSERT INTO app_meta (key, value) VALUES ('seed_version', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [version]);
  }
  run("./vectors.js");   // pgvector embeddings for Explain my mistake (skips itself when pgvector is missing)
} finally {
  await pool.end();
}
