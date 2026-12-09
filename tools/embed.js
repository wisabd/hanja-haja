// Computes the embeddings for "Explain my mistake" vector/hybrid retrieval and writes
// seed/embeddings/<model>.json, which npm start loads into pgvector (db/vectors.js).
// Run after grammar.json or the question files change:  npm run embed
// Takes about a minute on a laptop CPU. Needs the dev dependencies (npm install).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { EMBED_MODEL, EMBED_DIMS, grammarText, questionTexts } from "../server/retrieval/texts.js";
import { loadEmbedder, packVector } from "../server/retrieval/embedder.js";

const seed = (f) => new URL(`../seed/${f}`, import.meta.url);
const load = async (f) => JSON.parse(await readFile(seed(f), "utf8"));
const grammar = await load("grammar.json");
const questions = [...await load("questions.json"), ...await load("practice_questions.json").catch(() => [])]
  .filter((q) => q.section !== "W" && q.answer);

const t0 = Date.now();
const embed = await loadEmbedder();
console.log(`Model ${EMBED_MODEL} loaded in ${Date.now() - t0} ms`);

const gVecs = await embed(grammar.map((g) => grammarText(g, g.examples || [])));
const parts = questions.flatMap((q) => questionTexts(q).map(([part, text]) => ({ id: q.id, part, text })));
const qVecs = await embed(parts.map((p) => p.text));

const out = {
  model: EMBED_MODEL, dims: EMBED_DIMS, format: "int8 + scale per vector, base64",
  grammar: grammar.map((g, i) => ({ level: g.level, pattern: g.pattern, ...packVector(gVecs[i]) })),
  questions: parts.map((p, i) => ({ id: p.id, part: p.part, ...packVector(qVecs[i]) })),
};
await mkdir(seed("embeddings/"), { recursive: true });
await writeFile(seed(`embeddings/${EMBED_MODEL}.json`), JSON.stringify(out));
console.log(`Wrote ${out.grammar.length} grammar and ${out.questions.length} question vectors in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
