// Builds the read-only content payloads from Postgres. The shapes match what the
// pages already expect (the old json/*.json files), so the front end stays plain JS.
import { pool } from "../db/pool.js";

const INITIALS = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const initial = (s) => {
  const c = (s || "").codePointAt(0);
  return c >= 0xac00 && c <= 0xd7a3 ? INITIALS[Math.floor((c - 0xac00) / 588)] : (s || "")[0];
};
const groupBy = (rows, key) => {
  const m = new Map();
  for (const r of rows) { const k = r[key]; if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return m;
};

export async function buildDictionary() {
  const q = (sql) => pool.query(sql).then((r) => r.rows);
  const [roots, words, parts, lists, phrases] = await Promise.all([
    q("SELECT * FROM roots"),
    q("SELECT * FROM words ORDER BY level, list_no"),
    q("SELECT * FROM word_parts ORDER BY word_key, position"),
    q("SELECT * FROM root_words ORDER BY root_key, sort_order"),
    q("SELECT * FROM phrases ORDER BY word_key, sort_order"),
  ]);

  const rootBy = new Map(roots.map((r) => [r.key, r]));
  const resolve = (k) => { const r = rootBy.get(k); return r && r.see_root ? r.see_root : k; };
  const partsBy = groupBy(parts, "word_key");
  const phrasesBy = groupBy(phrases, "word_key");
  const listsBy = groupBy(lists, "root_key");
  const rootsOfWord = groupBy(lists, "word_key");
  const childrenBy = groupBy(words.filter((w) => w.parent_key), "parent_key");
  const wordBy = new Map(words.map((w) => [w.key, w]));

  const hanjaOf = (wk) => {
    const ps = partsBy.get(wk);
    if (!ps || !ps.some((p) => p.origin === "sino")) return null;
    return ps.map((p) => (p.root_key && rootBy.get(p.root_key)?.hanja) || p.hanja || p.surface).join("");
  };
  const literalOf = (w) => {
    if (!w.show_literal) return null;
    const gl = (partsBy.get(w.key) || []).filter((p) => !p.ending).map((p) => p.gloss || p.surface);
    return gl.length ? `[${gl.join(" + ")}]` : null;
  };

  // ---- cards: every TOPIK word
  const cards = words.map((w) => {
    const ex = (phrasesBy.get(w.key) || []).filter((p) => p.is_example)
      .map((p) => ({ ko: p.text_ko, en: p.text_en, ...(p.scene_image ? { scene: p.scene_image } : {}) }));
    const rk = [...new Set((partsBy.get(w.key) || []).filter((p) => p.root_key).map((p) => p.root_key))];
    const c = { id: w.key, hangul: w.hangul, meaning: w.meaning, level: w.level };
    const hj = hanjaOf(w.key);
    if (hj) c.hanja = hj;
    if (w.card_image) c.card = w.card_image;
    if (ex.length) c.examples = ex;
    if (rk.length) c.roots = rk;
    return c;
  });

  // ---- roots in book order: by initial, sound, then homophone order
  const sorted = [...roots].sort((a, b) =>
    a.hangul.localeCompare(b.hangul, "ko") || a.homophone_order - b.homophone_order || a.key.localeCompare(b.key));
  const rootList = sorted.map((r) => {
    const out = { id: r.key, hangul: r.hangul, hanja: r.hanja, gloss: r.gloss, section: initial(r.hangul) };
    if (r.see_root) { out.see = r.see_root; return out; }
    if (r.alt_spellings?.length) out.alt = r.alt_spellings;
    if (r.standalone) out.standalone = true;
    const inList = new Set((listsBy.get(r.key) || []).map((l) => l.word_key));
    out.words = (listsBy.get(r.key) || [])
      .map((l) => wordBy.get(l.word_key))
      .filter((w) => w && !(w.parent_key && inList.has(w.parent_key)))     // children print under their parent
      .map((w) => {
        const e = { id: w.key, hangul: w.hangul, meaning: w.meaning, level: w.level };
        const ps = partsBy.get(w.key);
        if (ps) e.segments = ps.map((p) => ({ text: p.surface, ...(p.root_key && resolve(p.root_key) === r.key ? { root: true } : {}) }));
        if (w.hada) e.hada = true;
        const lit = literalOf(w); if (lit) e.literal = lit;
        const hj = hanjaOf(w.key); if (hj) e.hanja = hj;
        const ph = (phrasesBy.get(w.key) || []).filter((p) => !p.is_example);
        if (ph.length) e.phrases = ph.map((p) => ({ ko: p.text_ko, en: p.text_en }));
        const kids = childrenBy.get(w.key);
        if (kids) e.sub = kids.map((k) => ({ id: k.key, hangul: k.hangul, meaning: k.meaning, ...(k.hada ? { hada: true } : {}) }));
        const also = (rootsOfWord.get(w.key) || []).map((l) => l.root_key).filter((k) => k !== r.key);
        if (also.length) e.alsoIn = also;
        return e;
      });
    return out;
  });

  const hanjaIndex = {};
  for (const r of rootList) {
    if (r.see) continue;
    for (const ch of r.hanja) (hanjaIndex[ch] ||= []).push(r.id);
  }
  return { roots: rootList, cards, hanjaIndex };
}

export async function buildGrammar() {
  const { rows } = await pool.query(`
    SELECT g.level, g.pattern, g.meaning, g.category, g.note,
           coalesce(json_agg(json_build_object('ko', e.ko, 'en', e.en, 'rom', e.rom, 'w', e.written_for_app) ORDER BY e.sort)
                    FILTER (WHERE e.ko IS NOT NULL), '[]') AS ex
    FROM grammar_patterns g LEFT JOIN grammar_examples e ON e.pattern_id = g.id
    GROUP BY g.id ORDER BY g.sort`);
  return rows.map((g) => ({
    lv: g.level, p: g.pattern, m: g.meaning, cat: g.category, ...(g.note ? { note: g.note } : {}),
    src: [], // source names stay in the database; the empty list keeps grammar pages cached before this change working
    ex: g.ex.map((x) => ({ ko: x.ko, ...(x.rom ? { rom: x.rom } : {}), en: x.en, ...(x.w ? { w: 1 } : {}) })),
  }));
}

export async function buildQuestions() {
  const { rows } = await pool.query("SELECT * FROM exam_questions ORDER BY exam_no, section, number");
  return rows.map((q) => ({
    id: q.id, ex: q.exam_no, s: q.section, n: q.number, b: q.block, t: q.qtype, tp: q.topic, th: q.theme,
    h: q.instruction || "", p: q.passage || "", st: q.stem || "", o: q.options, a: q.answer,
    wa: q.written_answer, m: q.model_answer, ocr: q.ocr, ...(q.image ? { img: q.image } : {}),
    src: q.source, ...(q.script ? { sc: q.script } : {}), ...(q.rationale ? { why: q.rationale } : {}),
  }));
}

export async function buildStats() {
  const { rows: [s] } = await pool.query(`SELECT
    (SELECT count(*) FROM words)::int AS words,
    (SELECT count(DISTINCT hanja) FROM roots WHERE see_root IS NULL)::int AS hanja,
    (SELECT count(*) FROM words WHERE card_image IS NOT NULL)::int AS picture_cards,
    (SELECT count(*) FROM exam_questions WHERE source = 'official')::int AS questions,
    (SELECT count(*) FROM exam_questions WHERE source = 'practice')::int AS practice_questions,
    (SELECT count(*) FROM grammar_patterns)::int AS grammar`);
  const { rows: top } = await pool.query(`
    SELECT r.key, r.hangul, r.hanja, r.gloss, count(*)::int AS n,
           (array_agg(w.hangul ORDER BY w.level, rw.sort_order))[1:3] AS sample
    FROM roots r JOIN root_words rw ON rw.root_key = r.key JOIN words w ON w.key = rw.word_key
    WHERE r.see_root IS NULL GROUP BY r.key ORDER BY n DESC, r.key LIMIT 6`);
  return { ...s, topRoots: top };
}
