// Loads seed/*.json into Postgres in one transaction. Re-running replaces all
// content (roots, words, grammar, questions) but keeps learner progress, which
// is keyed by permanent ids (word key, grammar level+pattern, question id).
import { readFile } from "node:fs/promises";
import { pool } from "./pool.js";

const load = async (name) => JSON.parse(await readFile(new URL(`../seed/${name}.json`, import.meta.url), "utf8"));
const loadIf = (name) => load(name).catch((err) => { if (err.code === "ENOENT") return []; throw err; });

// multi-row INSERT in chunks
async function insert(client, table, cols, rows, chunk = 500) {
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const vals = [];
    const ph = part.map((r, j) => `(${cols.map((_, k) => { vals.push(r[k]); return `$${j * cols.length + k + 1}`; }).join(",")})`);
    await client.query(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${ph.join(",")}`, vals);
  }
}

const [roots, words, parts, rootWords, phrases, vocab, grammar, official] = await Promise.all(
  ["roots", "words", "word_parts", "root_words", "phrases", "vocab", "grammar", "questions"].map(load));
// practice sets written for this app (optional file; see docs/GUIDE.md section 9c)
const questions = [...official.map((q) => ({ ...q, source: "official" })), ...(await loadIf("practice_questions"))];
const questionSkills = await loadIf("question_skills");     // which word or grammar each question tests (docs/GUIDE.md 9j)

// ---- merge the TOPIK vocabulary lists (pictures, extra words) into the dictionary words
const vocabBy = new Map(vocab.map((v) => [`${v.level}|${v.list_no}`, v]));
const used = new Set();
const sceneByWord = new Map();
const wordRows = words.map((w) => {
  const v = vocabBy.get(`${w.level}|${w.list_no}`);
  if (v) { used.add(v); sceneByWord.set(w.key, v.scene_image); }
  return { ...w, card_image: v?.card_image ?? null, in_dictionary: true };
});
// dictionary example sentences get the scene picture of their word's flashcard row
const phraseRows = phrases.map((p) => ({ ...p, scene: p.example && p.sort === 1 ? sceneByWord.get(p.word) ?? null : null }));

const keys = new Set(wordRows.map((w) => w.key));
for (const v of vocab) {
  if (used.has(v)) continue;                     // TOPIK list word with no Hanja breakdown (mostly native Korean)
  let key = v.hangul;
  if (keys.has(key)) key = `${v.hangul}~${v.level}${v.list_no}`;
  keys.add(key);
  wordRows.push({ key, hangul: v.hangul, meaning: v.meaning, level: v.level, list_no: v.list_no, hada: false,
    parent: null, show_literal: false, note: null, card_image: v.card_image, in_dictionary: false });
  if (v.example_ko) phraseRows.push({ word: key, sort: 1, ko: v.example_ko, en: v.example_en, example: true, scene: v.scene_image });
}

const client = await pool.connect();
try {
  await client.query("BEGIN");
  await client.query("SET CONSTRAINTS ALL DEFERRED");
  await client.query("TRUNCATE root_words, phrases, word_parts, words, roots, grammar_examples, grammar_patterns, exam_questions, question_skills RESTART IDENTITY");

  await insert(client, "roots", ["key", "hangul", "hanja", "gloss", "homophone_order", "standalone", "alt_spellings", "see_root"],
    roots.map((r) => [r.key, r.hangul, r.hanja, r.gloss, r.homophone_order, r.standalone, r.alt, r.see]));
  await insert(client, "words", ["key", "hangul", "meaning", "level", "list_no", "hada", "parent_key", "show_literal", "note", "card_image", "in_dictionary"],
    wordRows.map((w) => [w.key, w.hangul, w.meaning, w.level, w.list_no, w.hada, w.parent, w.show_literal, w.note, w.card_image, w.in_dictionary]));
  await insert(client, "word_parts", ["word_key", "position", "surface", "root_key", "origin", "hanja", "gloss", "ending"],
    parts.map((p) => [p.word, p.pos, p.surface, p.root, p.origin, p.hanja, p.gloss, p.ending]));
  await insert(client, "root_words", ["root_key", "word_key", "sort_order"], rootWords.map((l) => [l.root, l.word, l.sort]));
  await insert(client, "phrases", ["word_key", "sort_order", "text_ko", "text_en", "is_example", "scene_image"],
    phraseRows.map((p) => [p.word, p.sort, p.ko, p.en, p.example, p.scene]));

  for (const [i, g] of grammar.entries()) {
    const { rows: [{ id }] } = await client.query(
      "INSERT INTO grammar_patterns (level, pattern, meaning, category, note, sources, sort) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [g.level, g.pattern, g.meaning, g.category, g.note, g.sources, i + 1]);
    await insert(client, "grammar_examples", ["pattern_id", "sort", "ko", "rom", "en", "written_for_app"],
      g.examples.map((x, j) => [id, j + 1, x.ko, x.rom, x.en, x.written]));
  }

  await insert(client, "exam_questions", ["id", "exam_no", "section", "number", "block", "qtype", "topic", "theme", "instruction",
    "passage", "stem", "options", "answer", "written_answer", "model_answer", "ocr", "image", "source", "script", "rationale"],
    questions.map((q) => [q.id, q.exam, q.section, q.number, q.block, q.qtype, q.topic, q.theme, q.instruction,
      q.passage, q.stem, q.options ?? [], q.answer, q.written_answer, q.model_answer, q.ocr, q.image,
      q.source ?? "official", q.script ?? null, q.rationale ?? null]));

  await insert(client, "question_skills", ["question_id", "skill_type", "skill_key", "share"], questionSkills.map((x) => [x.question, x.type, x.key, x.share]));

  await client.query("COMMIT");
  const { rows: [c] } = await client.query(`SELECT
    (SELECT count(*) FROM roots)::int AS roots, (SELECT count(*) FROM words)::int AS words,
    (SELECT count(*) FROM words WHERE card_image IS NOT NULL)::int AS picture_cards,
    (SELECT count(*) FROM grammar_patterns)::int AS grammar, (SELECT count(*) FROM exam_questions WHERE source = 'official')::int AS questions,
    (SELECT count(*) FROM exam_questions WHERE source = 'practice')::int AS practice_questions`);
  console.log("Seeded:", c);
} catch (err) {
  await client.query("ROLLBACK");
  console.error("Seed failed, nothing was changed:", err.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
