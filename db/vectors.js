// Loads seed/embeddings/*.json into pgvector tables for "Explain my mistake" vector/hybrid
// retrieval (README 9h). Optional: if the database has no pgvector extension (a plain local
// Postgres, for example) it says so and exits cleanly, and the app keeps keyword retrieval.
// Re-loads only when the embeddings file changed. Safe on every restart.
import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { pool } from "./pool.js";
import { unpackVector, toSql } from "../server/retrieval/embedder.js";

const dir = new URL("../seed/embeddings/", import.meta.url);
const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith(".json")).sort();

async function main() {
  if (!files.length) return console.log("No embeddings in seed/embeddings: vector retrieval off.");
  try {
    await pool.query("CREATE EXTENSION IF NOT EXISTS vector");
  } catch (err) {
    return console.log(`pgvector is not available in this database (${err.message}): vector retrieval off, keyword retrieval still works.`);
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS grammar_vectors (
      model     text NOT NULL,
      level     text NOT NULL,
      pattern   text NOT NULL,              -- joins grammar_patterns on (level, pattern): ids change on every reseed
      embedding vector(384) NOT NULL,
      PRIMARY KEY (model, level, pattern)
    );
    CREATE TABLE IF NOT EXISTS question_vectors (
      model       text NOT NULL,
      question_id text NOT NULL,            -- exam_questions.id
      part        smallint NOT NULL,        -- 1-4 = option, 5 = underlined expression
      embedding   vector(384) NOT NULL,
      PRIMARY KEY (model, question_id, part)
    );
    CREATE TABLE IF NOT EXISTS app_meta (key text PRIMARY KEY, value text NOT NULL);`);

  for (const f of files) {
    const raw = await readFile(new URL(f, dir));
    const version = createHash("sha256").update(raw).digest("hex");
    const key = `vectors:${f}`;
    const { rows } = await pool.query("SELECT value FROM app_meta WHERE key = $1", [key]);
    if (rows[0]?.value === version) { console.log(`Vectors ${f} are up to date.`); continue; }

    const data = JSON.parse(raw);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // replace this model's vectors in one transaction
      await client.query("DELETE FROM grammar_vectors WHERE model = $1", [data.model]);
      await client.query("DELETE FROM question_vectors WHERE model = $1", [data.model]);
      const put = async (sql, rows, cols) => {
        for (let i = 0; i < rows.length; i += 200) {
          const part = rows.slice(i, i + 200), vals = [];
          const ph = part.map((r, j) => `(${cols.map((c, k) => { vals.push(c(r)); return `$${j * cols.length + k + 1}`; }).join(",")})`);
          await client.query(`${sql} VALUES ${ph.join(",")}`, vals);
        }
      };
      await put("INSERT INTO grammar_vectors (model, level, pattern, embedding)", data.grammar,
        [() => data.model, (r) => r.level, (r) => r.pattern, (r) => toSql(unpackVector(r))]);
      await put("INSERT INTO question_vectors (model, question_id, part, embedding)", data.questions,
        [() => data.model, (r) => r.id, (r) => r.part, (r) => toSql(unpackVector(r))]);
      await client.query("INSERT INTO app_meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [key, version]);
      await client.query("COMMIT");
      console.log(`Loaded vectors ${f}: ${data.grammar.length} grammar, ${data.questions.length} question parts.`);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
}

try { await main(); }
catch (err) { console.error("Could not load the vectors (keyword retrieval still works):", err.message); }
finally { await pool.end(); }
