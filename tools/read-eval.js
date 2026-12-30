// How well does "Read anything" find words? Every dictionary word has an example sentence, so the word itself should be
// among those found in it.   node tools/read-eval.js [--misses]
import { analyse } from "../server/read/analyse.js";
import { pool } from "../db/pool.js";

const { rows } = await pool.query("SELECT w.hangul, p.text_ko FROM phrases p JOIN words w ON w.key = p.word_key WHERE p.is_example AND w.hangul ~ '^[가-힣]+$'");
const misses = [];
for (const r of rows) {
  const found = (await analyse(r.text_ko)).words.map((w) => w.form);
  if (!found.includes(r.hangul)) misses.push(`${r.hangul}: ${r.text_ko} → ${found.join(", ")}`);
}
console.log(`${rows.length - misses.length} of ${rows.length} words found in their own example sentence (${((1 - misses.length / rows.length) * 100).toFixed(1)}%)`);
if (process.argv.includes("--misses")) console.log(misses.join("\n"));
await pool.end();
