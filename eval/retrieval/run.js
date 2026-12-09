// Retrieval eval for "Explain my mistake": keyword vs pgvector vs hybrid grammar retrieval.
//   npm run eval:retrieval            (needs the database with vectors loaded: npm run db:setup)
// Writes eval/retrieval/results.md and results.json. README 9h summarises the results.
//
// Set 1, exam questions (grammar_questions.json): every TOPIK II reading grammar question with
// text (Q1-4 of 7 past papers + 8 practice sets = 60 questions), each wrong option taken as the
// learner's choice: 180 queries. Relevant = the grammar pattern(s) of the correct answer, of the
// chosen option and of the underlined expression. This is the code path the app runs.
// Set 2, learner questions (learner_queries.json): 42 free-text questions in English or Korean.
// The app does not take free text yet; this set shows what each retriever could do if it did.
// It embeds the questions with the local model (dev dependency), or is skipped if that fails.
import { readFile, writeFile } from "node:fs/promises";
import { pool } from "../../db/pool.js";
import { _test } from "../../server/explain.js";
import { vectorsReady, vectorSearchGrammar, rrf } from "../../server/retrieval/vector.js";
import { EMBED_MODEL } from "../../server/retrieval/texts.js";
import { loadEmbedder, toSql } from "../../server/retrieval/embedder.js";

const here = (f) => new URL(f, import.meta.url);
const labels = JSON.parse(await readFile(here("grammar_questions.json"), "utf8")).questions;
const learner = JSON.parse(await readFile(here("learner_queries.json"), "utf8")).queries;
const MODES = ["keyword", "vector", "hybrid"];
const K = 5;   // the prompt gets the top 5 grammar patterns

if (!(await vectorsReady())) { console.error("No vectors in the database: run npm run db:setup (needs pgvector)."); process.exit(1); }
const idx = await _test.getIndex();
const { rows: G } = await pool.query("SELECT id, pattern FROM grammar_patterns");
const idsOf = new Map();
for (const g of G) idsOf.set(g.pattern, [...(idsOf.get(g.pattern) || []), g.id]);
const group = (patterns) => new Set(patterns.flatMap((p) => idsOf.get(p) || []));
const { rows: Q } = await pool.query("SELECT * FROM exam_questions WHERE id = ANY($1)", [labels.map((l) => l.id)]);
const qById = new Map(Q.map((q) => [q.id, q]));

// ---------------------------------------------------------------- metrics
// recall@k: share of the relevant groups (answer, choice, underlined) with a pattern in the top k
// all@k: all of them in the top k.  MRR@10: 1 / rank of the first relevant pattern.
function score(ranked, groups) {
  const ids = ranked.map((g) => g.id);
  const inTop = (k) => groups.filter((s) => ids.slice(0, k).some((id) => s.has(id))).length / groups.length;
  const first = ids.findIndex((id) => groups.some((s) => s.has(id)));
  return { r5: inTop(5), all5: inTop(5) === 1 ? 1 : 0, r10: inTop(10), mrr: first >= 0 && first < 10 ? 1 / (first + 1) : 0, answer5: ids.slice(0, 5).some((id) => groups[0].has(id)) ? 1 : 0 };
}
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

// paired bootstrap over questions (queries of one question move together): 95% CI of a − b
function bootstrapDiff(rows, metric, a, b, n = 2000) {
  const byQ = new Map();
  for (const r of rows) byQ.set(r.id, [...(byQ.get(r.id) || []), r]);
  const qs = [...byQ.values()];
  let seed = 42; const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const diffs = [];
  for (let i = 0; i < n; i++) {
    const sample = Array.from({ length: qs.length }, () => qs[Math.floor(rand() * qs.length)]).flat();
    diffs.push(mean(sample.map((r) => r[a][metric])) - mean(sample.map((r) => r[b][metric])));
  }
  return [pct(diffs, 0.025), pct(diffs, 0.975)];
}

// ---------------------------------------------------------- set 1: exam questions
const rows = [];
const latency = Object.fromEntries(MODES.map((m) => [m, []]));
for (const l of labels) {
  const q = qById.get(l.id);
  for (let c = 1; c <= 4; c++) {
    if (c === q.answer) continue;
    // answer first: the answer5 metric reads groups[0]
    const groups = [l.options[q.answer - 1], l.options[c - 1], l.target].filter((x) => x && x.length).map(group);
    const row = { id: l.id, chosen: c, practice: l.id.startsWith("P"), similar: !!l.target };
    for (const m of MODES) {
      const t0 = performance.now();
      const { grammar } = await _test.rankGrammar(idx, q, c, m);
      latency[m].push(performance.now() - t0);
      row[m] = score(grammar, groups);
      row[m].top = grammar.slice(0, 5).map((g) => g.pattern);
    }
    rows.push(row);
  }
}
const METRICS = ["r5", "all5", "answer5", "r10", "mrr"];
const table = (subset) => Object.fromEntries(MODES.map((m) => [m, Object.fromEntries(METRICS.map((k) => [k, +mean(subset.map((r) => r[m][k])).toFixed(3)]))]));
const exam = {
  queries: rows.length, questions: labels.length,
  all: table(rows),
  official: table(rows.filter((r) => !r.practice)), practice: table(rows.filter((r) => r.practice)),
  fill_blank: table(rows.filter((r) => !r.similar)), similar_meaning: table(rows.filter((r) => r.similar)),
  latency_ms: Object.fromEntries(MODES.map((m) => [m, { p50: +pct(latency[m], 0.5).toFixed(2), p95: +pct(latency[m], 0.95).toFixed(2) }])),
  hybrid_minus_keyword_95ci: Object.fromEntries(["r5", "all5", "mrr"].map((k) => [k, bootstrapDiff(rows, k, "hybrid", "keyword").map((x) => +x.toFixed(3))])),
};

// ------------------------------------------------------- set 2: learner questions
let free = null;
try {
  const embed = await loadEmbedder();
  const vecs = await embed(learner.map((x) => `query: ${x.q}`));
  const res = Object.fromEntries(MODES.map((m) => [m, []]));
  for (const [i, x] of learner.entries()) {
    const groups = [group(x.relevant)];
    const keyword = _test.keywordRankGrammar(idx, { stem: x.q, options: [] }, 1);
    const vector = await vectorSearchGrammar(toSql(vecs[i]));
    const ranked = { keyword, vector, hybrid: rrf([keyword, vector]) };
    for (const m of MODES) res[m].push(score(ranked[m], groups));
  }
  free = { queries: learner.length, ...Object.fromEntries(MODES.map((m) => [m, { hit5: +mean(res[m].map((r) => r.r5)).toFixed(3), mrr: +mean(res[m].map((r) => r.mrr)).toFixed(3) }])) };
} catch (err) {
  console.warn("Learner-question set skipped (could not load the embedding model):", err.message);
}

// ------------------------------------------------------------------ report
const f = (x) => x.toFixed(2);
const md = [];
md.push(`# Retrieval eval: keyword vs pgvector vs hybrid\n`);
md.push(`Generated by \`npm run eval:retrieval\` on ${new Date().toISOString().slice(0, 10)}. Embedding model: ${EMBED_MODEL} (int8 vectors in pgvector). Hybrid = reciprocal rank fusion, k = 60.\n`);
md.push(`## Exam questions (${exam.questions} grammar questions × 3 wrong choices = ${exam.queries} queries)\n`);
md.push(`| Retriever | Recall@5 | All relevant in top 5 | Answer's pattern in top 5 | Recall@10 | MRR@10 | Latency p50 / p95 |`);
md.push(`|---|---|---|---|---|---|---|`);
for (const m of MODES) { const a = exam.all[m], l = exam.latency_ms[m]; md.push(`| ${m} | ${f(a.r5)} | ${f(a.all5)} | ${f(a.answer5)} | ${f(a.r10)} | ${f(a.mrr)} | ${l.p50} / ${l.p95} ms |`); }
md.push(`\nHybrid − keyword, 95% paired bootstrap CI over questions: Recall@5 [${exam.hybrid_minus_keyword_95ci.r5.join(", ")}], all@5 [${exam.hybrid_minus_keyword_95ci.all5.join(", ")}], MRR@10 [${exam.hybrid_minus_keyword_95ci.mrr.join(", ")}].\n`);
md.push(`### Recall@5 by slice\n`);
md.push(`| Slice | keyword | vector | hybrid |`);
md.push(`|---|---|---|---|`);
for (const [name, key] of [["Official past papers (OCR text)", "official"], ["Practice sets", "practice"], ["Fill in the blank", "fill_blank"], ["Similar meaning (underlined)", "similar_meaning"]])
  md.push(`| ${name} | ${MODES.map((m) => f(exam[key][m].r5)).join(" | ")} |`);
if (free) {
  md.push(`\n## Free-text learner questions (${free.queries}, English and Korean)\n`);
  md.push(`| Retriever | Hit@5 | MRR@10 |`);
  md.push(`|---|---|---|`);
  for (const m of MODES) md.push(`| ${m} | ${f(free[m].hit5)} | ${f(free[m].mrr)} |`);
}
md.push(`\n## Where they differ (first 15 queries where hybrid and keyword disagree on Recall@5)\n`);
md.push(`| Question | Choice | keyword top 5 | hybrid top 5 | R@5 kw → hy |`);
md.push(`|---|---|---|---|---|`);
for (const r of rows.filter((r) => r.keyword.r5 !== r.hybrid.r5).slice(0, 15))
  md.push(`| ${r.id} | ${r.chosen} | ${r.keyword.top.join(", ") || "(none)"} | ${r.hybrid.top.join(", ")} | ${f(r.keyword.r5)} → ${f(r.hybrid.r5)} |`);

await writeFile(here("results.md"), md.join("\n") + "\n");
await writeFile(here("results.json"), JSON.stringify({ model: EMBED_MODEL, exam, learner: free, per_query: rows }, null, 1) + "\n");
console.log(md.slice(0, 22).join("\n"));
await pool.end();
