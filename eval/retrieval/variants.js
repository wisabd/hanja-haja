// Design sweep behind the choices in server/retrieval/texts.js: which model, which grammar
// document text and which query text. Embeds on the fly and ranks in memory (no pgvector,
// float32), so its numbers differ slightly from run.js, which measures the shipped path.
//   EMBED_MODEL_DIR=/path/to/models node eval/retrieval/variants.js multilingual-e5-small multilingual-e5-small-ko-v2
// Without EMBED_MODEL_DIR the names are Hugging Face ids (e.g. Xenova/multilingual-e5-small).
import { readFileSync } from "node:fs";
import { pipeline, env } from "@huggingface/transformers";
import { pool } from "../../db/pool.js";
import { _test } from "../../server/explain.js";
if (process.env.EMBED_MODEL_DIR) { env.localModelPath = process.env.EMBED_MODEL_DIR.replace(/\/?$/, "/"); env.allowRemoteModels = false; }
const here = (f) => new URL(f, import.meta.url);
const labels = JSON.parse(readFileSync(here("grammar_questions.json"))).questions;
const lq = JSON.parse(readFileSync(here("learner_queries.json"))).queries;
const idx = await _test.getIndex();
const { rows: G } = await pool.query("SELECT id, level, pattern, meaning, category FROM grammar_patterns ORDER BY sort");
const { rows: EX } = await pool.query("SELECT pattern_id, ko, en FROM grammar_examples ORDER BY pattern_id, sort");
const exBy = new Map(); for (const e of EX) (exBy.get(e.pattern_id) || exBy.set(e.pattern_id, []).get(e.pattern_id)).push(e);
const idsOf = new Map(); for (const g of G) (idsOf.get(g.pattern) || idsOf.set(g.pattern, []).get(g.pattern)).push(g.id);
const { rows: Q } = await pool.query("SELECT * FROM exam_questions WHERE id = ANY($1)", [labels.map((l) => l.id)]);
const qBy = new Map(Q.map((q) => [q.id, q]));
const grp = (pats) => new Set(pats.flatMap((p) => idsOf.get(p)));
// queries
const queries = [];
for (const l of labels) { const q = qBy.get(l.id); for (let c = 1; c <= 4; c++) { if (c === q.answer) continue;
  const groups = [l.target, l.options[q.answer - 1], l.options[c - 1]].filter((x) => x && x.length).map(grp);
  queries.push({ q, c, l, groups }); } }
function metrics(ranked, groups, k = 5) { const top = ranked.slice(0, k); const hit = groups.filter((g) => top.some((id) => g.has(id))).length / groups.length;
  const first = ranked.findIndex((id) => groups.some((g) => g.has(id))); return { r: hit, mrr: first >= 0 && first < 10 ? 1 / (first + 1) : 0, all: hit === 1 ? 1 : 0 }; }
function report(name, fn) { const m = queries.map((x) => metrics(fn(x), x.groups)); const avg = (k) => (m.reduce((s, y) => s + y[k], 0) / m.length).toFixed(3);
  const m10 = queries.map((x) => metrics(fn(x), x.groups, 10)); console.log(name.padEnd(40), "R@5", avg("r"), "all@5", avg("all"), "R@10", (m10.reduce((s,y)=>s+y.r,0)/m10.length).toFixed(3), "MRR@10", avg("mrr")); }
const kw = (x) => _test.keywordRankGrammar(idx, x.q, x.c).map((g) => g.id);
report("keyword", kw);
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const rrf = (lists, k = 60) => { const s = new Map(); for (const L of lists) L.forEach((id, r) => s.set(id, (s.get(id) || 0) + 1 / (k + r + 1))); return [...s].sort((a, b) => b[1] - a[1]).map((x) => x[0]); };
for (const model of process.argv.slice(2)) {
  const ex = await pipeline("feature-extraction", model, { dtype: "q8" });
  const emb = async (texts) => { const out = []; for (let i = 0; i < texts.length; i += 32) out.push(...(await ex(texts.slice(i, i + 32), { pooling: "mean", normalize: true })).tolist()); return out; };
  for (const docv of ["meaning", "meaning+ex"]) {
    const docs = await emb(G.map((g) => `passage: ${g.pattern}: ${g.meaning} (${g.category})` + (docv === "meaning+ex" ? ". 예: " + (exBy.get(g.id) || []).slice(0, 2).map((e) => e.ko).join(" ") : "")));
    const rank = (vs) => G.map((g, i) => [g.id, Math.max(...vs.map((v) => dot(v, docs[i])))]).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
    for (const qv of ["option", "sentence", "option+sentence"]) {
      const cache = new Map();
      const make = (q, i) => { const o = q.options[i - 1]; const stem = q.stem || ""; const sent = /\(\s*\)/.test(stem) ? stem.replace(/\(\s*\)/, o) : /\[\[[^\]]*\]\]/.test(stem) ? stem.replace(/\[\[[^\]]*\]\]/, o) : `${stem} / ${o}`;
        return qv === "option" ? `query: ${o}` : qv === "sentence" ? `query: ${sent}` : `query: ${o} — ${sent}`; };
      const texts = []; for (const x of queries) for (const i of [x.c, x.q.answer]) texts.push(make(x.q, i));
      const tgt = (q) => { const m = (q.stem || "").match(/\[\[([^\]]*)\]\]/); return m ? `query: ${m[1]}` : null; };
      const vs = await emb(texts); let j = 0;
      const tv = new Map(); for (const x of queries) { const t = tgt(x.q); if (t && !tv.has(x.q.id)) tv.set(x.q.id, (await emb([t]))[0]); }
      for (const x of queries) { x.v = [vs[j++], vs[j++]]; if (tv.has(x.q.id)) x.v.push(tv.get(x.q.id)); x.vr = rank(x.v); }
      report(`${model} ${docv} ${qv}`, (x) => x.vr);
      report(`  hybrid RRF`, (x) => rrf([kw(x), x.vr]));
    }
    // learner queries
    const lv = await emb(lq.map((x) => `query: ${x.q}`));
    let r5 = 0, mrr = 0; lq.forEach((x, i) => { const g = grp(x.relevant); const r = rank([lv[i]]); const f = r.findIndex((id) => g.has(id)); if (f < 5) r5++; if (f < 10) mrr += 1 / (f + 1); });
    console.log(`  learner queries ${model} ${docv}: hit@5 ${(r5 / lq.length).toFixed(3)} MRR@10 ${(mrr / lq.length).toFixed(3)}`);
  }
}
await pool.end();
