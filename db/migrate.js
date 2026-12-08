// Creates the tables (safe to re-run: every statement is IF NOT EXISTS).
import { readFile } from "node:fs/promises";
import { pool } from "./pool.js";

const sql = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
try {
  await pool.query(sql);
  console.log("Schema is up to date.");
} catch (err) {
  console.error("Could not apply the schema:", err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
