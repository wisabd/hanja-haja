// pgvector retrieval of grammar patterns for "Explain my mistake", and the hybrid of it with
// the keyword retriever. Every vector is precomputed (tools/embed.js → db/vectors.js), so a
// request is one SQL query: no model in the web server, no embeddings API, no cost.
import { pool } from "../../db/pool.js";
import { EMBED_MODEL } from "./texts.js";

// RETRIEVER=keyword | vector | hybrid (default hybrid: best on the eval, README 9h)
export const RETRIEVER = ["keyword", "vector", "hybrid"].includes(process.env.RETRIEVER) ? process.env.RETRIEVER : "hybrid";

let ready = null;   // whether the vector tables exist and hold this model's vectors
export async function vectorsReady() {
  if (ready !== null) return ready;
  try {
    const { rows: [r] } = await pool.query(
      "SELECT (SELECT count(*) FROM grammar_vectors WHERE model = $1)::int AS g, (SELECT count(*) FROM question_vectors WHERE model = $1)::int AS q", [EMBED_MODEL]);
    ready = r.g > 0 && r.q > 0;
  } catch { ready = false; }   // no pgvector / tables: keyword only
  if (!ready && RETRIEVER !== "keyword") console.warn(`RETRIEVER=${RETRIEVER} but no pgvector embeddings are loaded: using keyword retrieval.`);
  return ready;
}

// Grammar patterns closest to the learner's choice, the correct answer and (if marked) the
// underlined expression: each pattern scores its best cosine similarity to any of them.
// 324 patterns × 3 vectors is an exact scan of about a millisecond, so no ANN index is needed.
export async function vectorRankGrammar(questionId, parts, limit = 20) {
  const { rows } = await pool.query(`
    SELECT g.id, g.level, g.pattern, g.meaning, g.category, max(1 - (gv.embedding <=> qv.embedding)) AS sim
    FROM question_vectors qv
    JOIN grammar_vectors gv ON gv.model = qv.model
    JOIN grammar_patterns g ON g.level = gv.level AND g.pattern = gv.pattern
    WHERE qv.model = $1 AND qv.question_id = $2 AND qv.part = ANY($3)
    GROUP BY g.id ORDER BY sim DESC LIMIT $4`, [EMBED_MODEL, questionId, parts, limit]);
  return rows;
}

// Free-text search with a query vector the caller computed (used by the eval's learner questions).
export async function vectorSearchGrammar(vectorSql, limit = 20) {
  const { rows } = await pool.query(`
    SELECT g.id, g.level, g.pattern, g.meaning, g.category, 1 - (gv.embedding <=> $2::vector) AS sim
    FROM grammar_vectors gv JOIN grammar_patterns g ON g.level = gv.level AND g.pattern = gv.pattern
    WHERE gv.model = $1 ORDER BY gv.embedding <=> $2::vector LIMIT $3`, [EMBED_MODEL, vectorSql, limit]);
  return rows;
}

// Reciprocal rank fusion (Cormack et al. 2009), k = 60, not tuned: score = Σ 1 / (k + rank).
export function rrf(lists, k = 60) {
  const score = new Map(), item = new Map();
  for (const list of lists) list.forEach((x, r) => {
    score.set(x.id, (score.get(x.id) || 0) + 1 / (k + r + 1));
    if (!item.has(x.id)) item.set(x.id, x);
  });
  return [...score].sort((a, b) => b[1] - a[1]).map(([id]) => item.get(id));
}
