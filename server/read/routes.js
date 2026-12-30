// /api/read: "Read anything in Korean". Mounted after gateApi, so req.user is signed in.
// The pasted text is analysed in memory and never written to the database or the logs (this path is left out of
// KEEP_BODY in server/research.js). Only cards the learner asks for are kept.
import express from "express";
import { pool } from "../../db/pool.js";
import { isOwner } from "../auth.js";
import { NotConfiguredError } from "../claude.js";
import { analyse, dictionary, partsOf } from "./analyse.js";
import { LEVELS, classifier, learnerState } from "./classify.js";
import { MAX_WORDS, lookUp } from "./lookup.js";
import { hide, sentenceAt } from "./private.js";

export const readRouter = express.Router();
export const MAX_TEXT = 5000;
const PER_DAY = Number(process.env.READ_LOOKUPS_PER_DAY) > 0 ? Math.floor(Number(process.env.READ_LOOKUPS_PER_DAY)) : 10;
const FORM = /^[가-힣]{1,20}$/;
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const own = (form) => `read:${form}`;
const canAsk = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
const baseOf = (form) => form.replace(/(하|되|시키)다$/, "");

const myCards = (learnerId) => pool.query("SELECT word_key, form, meaning, hanja, sentence, created_at FROM reading_cards WHERE learner_id = $1 ORDER BY created_at DESC", [learnerId]).then((r) => r.rows);
const lookupsLeft = async (user) => {
  if (isOwner(user)) return null;                     // no limit
  const { rows: [r] } = await pool.query("SELECT n FROM reading_lookups WHERE learner_id = $1 AND day = current_date", [user.learner_id]);
  return Math.max(0, PER_DAY - (r?.n || 0));
};

// body: { text, level? } → { words, spans, counts, level, lookups }
readRouter.post("/", async (req, res, next) => {
  const text = typeof req.body?.text === "string" ? req.body.text.normalize("NFC") : "";
  if (!/[가-힣]/.test(text)) return res.status(400).json({ error: "no_korean", message: "Paste some Korean text first." });
  if (text.length > MAX_TEXT) return res.status(400).json({ error: "too_long", message: `That is ${text.length.toLocaleString("en-US")} characters. Paste up to ${MAX_TEXT.toLocaleString("en-US")} at a time.` });
  try {
    const id = req.user.learner_id, d = await dictionary();
    let level = LEVELS.includes(req.body.level) ? req.body.level : null;
    if (!level) {                                     // first visit: the weekly plan already asked for a TOPIK level
      const { rows: [p] } = await pool.query("SELECT level FROM plan_settings WHERE learner_id = $1", [id]);
      level = p?.level >= 3 ? "I" : "none";
    }
    const [{ words, spans, names }, state, cards, left] = await Promise.all([analyse(text), learnerState(id), myCards(id), lookupsLeft(req.user)]);
    const mine = new Map(cards.map((c) => [c.word_key, c])), mark = classifier(d, state, level);
    const first = new Map(), n = new Map();
    for (const s of spans) { n.set(s.word, (n.get(s.word) || 0) + 1); if (!first.has(s.word)) first.set(s.word, s); }
    const out = words.map((w) => {
      const card = mine.get(w.key || own(w.form)), s = first.get(w.id), at = sentenceAt(text, s.start, s.end);
      const word = w.kind === "new" ? { ...w, key: own(w.form), ...(card ? { meaning: card.meaning, ...(card.hanja ? { hanja: card.hanja, parts: partsOf(d, baseOf(w.form), card.hanja) || w.parts } : {}) } : {}) } : w;
      const inside = names.filter((x) => x.start >= at.start && x.end <= at.end).map((x) => ({ start: x.start - at.start, end: x.end - at.start }));
      return { id: w.id, key: word.key, kind: w.kind, form: w.form, meaning: word.meaning || null, level: w.level || null, hanja: word.hanja || null, n: n.get(w.id), ...mark(word),
        sentence: hide(text.slice(at.start, at.end), inside), ...(card ? { carded: true } : {}) };
    });
    const counts = { know: 0, guess: 0, learn: 0 };
    out.forEach((w) => counts[w.mark]++);
    res.set("Cache-Control", "no-store").json({ words: out, spans, counts, level, lookups: { on: canAsk(), left, max: MAX_WORDS } });
  } catch (e) { next(e); }
});

// body: { level, items: [{ form, sentence, key? }] } → { words: [{ kind, meaning, hanja, mark, parts, … }], left }
// key = a dictionary word whose meaning here is asked for; otherwise the word isn't in the dictionary.
readRouter.post("/lookup", async (req, res, next) => {
  const raw = Array.isArray(req.body?.items) ? req.body.items.slice(0, MAX_WORDS) : [];
  const level = LEVELS.includes(req.body?.level) ? req.body.level : "none";
  try {
    const d = await dictionary();
    const items = await Promise.all(raw.filter((x) => FORM.test(x?.form)).map(async (x) => {
      const sentence = str(x.sentence, 300), w = d.byKey.get(x.key);
      return { form: x.form, sentence: hide(sentence, (await analyse(sentence)).names), ...(w ? { senses: w.meaning } : {}) };       // hidden again: never trust the page for this
    }));
    if (!items.length) return res.status(400).json({ error: "items required" });
    if (!canAsk()) throw new NotConfiguredError();
    if (!isOwner(req.user)) {
      const { rowCount } = await pool.query(`INSERT INTO reading_lookups (learner_id, n) VALUES ($1, 1)
        ON CONFLICT (learner_id, day) DO UPDATE SET n = reading_lookups.n + 1 WHERE reading_lookups.n < $2`, [req.user.learner_id, PER_DAY]);
      if (!rowCount) return res.status(429).json({ error: "limit", message: `You have used today's ${PER_DAY} look-ups. They start again tomorrow.` });
    }
    let found;
    try { found = await lookUp(d, items); }
    catch (e) {                                       // a failed call doesn't use one up
      await pool.query("UPDATE reading_lookups SET n = greatest(0, n - 1) WHERE learner_id = $1 AND day = current_date", [req.user.learner_id]).catch(() => {});
      throw e;
    }
    const mark = classifier(d, await learnerState(req.user.learner_id), level);
    res.json({ words: found.map((f, i) => (f.kind !== "word" || items[i].senses ? { form: items[i].form, ...f } : { form: items[i].form, ...f, ...mark({ key: own(items[i].form), form: items[i].form, parts: f.parts || [] }) })), left: await lookupsLeft(req.user) });
  } catch (e) {
    if (e instanceof NotConfiguredError) return res.status(503).json({ error: "not_configured", message: "Looking words up with Claude isn't switched on." });
    if (e.expose) return res.status(e.status).json({ error: "lookup_failed", message: isOwner(req.user) ? e.message : "The words could not be looked up right now. Try again in a moment." });
    next(e);
  }
});

// ---- cards
// body: { keep: true|false, items: [{ key, form, meaning?, hanja?, sentence? }] }. Sentences are kept only with keep: true.
readRouter.post("/cards", async (req, res, next) => {
  const raw = Array.isArray(req.body?.items) ? req.body.items.slice(0, 200) : [], keep = req.body?.keep === true;
  try {
    const d = await dictionary(), rows = new Map();
    for (const x of raw) {
      const w = d.byKey.get(x?.key);
      if (!w && !(FORM.test(x?.form) && x.key === own(x.form) && str(x.meaning, 120))) continue;
      const given = keep ? str(x.sentence, 300) : "", sentence = given ? hide(given, (await analyse(given)).names) : null;
      const hanja = !w && str(x.hanja, 20);
      rows.set(x.key, w ? [w.key, w.form, null, null, sentence] : [x.key, x.form, str(x.meaning, 120), hanja && partsOf(d, baseOf(x.form), hanja) ? hanja : null, sentence]);
    }
    if (!rows.size) return res.status(400).json({ error: "items required" });
    const list = [...rows.values()], kept = list.filter((r) => r[2] || r[4]), cols = (l, n) => Array.from({ length: n }, (_, i) => l.map((r) => r[i]));
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("INSERT INTO saved_words (learner_id, word_key, source) SELECT $1, unnest($2::text[]), 'reading' ON CONFLICT DO NOTHING", [req.user.learner_id, list.map((r) => r[0])]);
      if (kept.length) await db.query(`INSERT INTO reading_cards (learner_id, word_key, form, meaning, hanja, sentence)
        SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
        ON CONFLICT (learner_id, word_key) DO UPDATE SET meaning = coalesce(excluded.meaning, reading_cards.meaning), hanja = coalesce(excluded.hanja, reading_cards.hanja), sentence = coalesce(excluded.sentence, reading_cards.sentence)`,
        [req.user.learner_id, ...cols(kept, 5)]);
      await db.query("COMMIT");
    } catch (e) { await db.query("ROLLBACK").catch(() => {}); throw e; }
    finally { db.release(); }
    res.json({ ok: true, keys: list.map((r) => r[0]) });
  } catch (e) { next(e); }
});

// → [{ key, form, meaning?, hanja?, roots, sentence?, own }]: own = a word outside the dictionary. Read by roots.html for the flashcards.
readRouter.get("/cards", async (req, res, next) => {
  try {
    const d = await dictionary();
    res.json((await myCards(req.user.learner_id)).map((c) => ({ key: c.word_key, form: c.form, own: !d.byKey.has(c.word_key), meaning: c.meaning || d.byKey.get(c.word_key)?.meaning, hanja: c.hanja, sentence: c.sentence,
      roots: c.hanja ? [...new Set((partsOf(d, baseOf(c.form), c.hanja) || []).map((p) => p.root).filter(Boolean))] : [] })));
  } catch (e) { next(e); }
});

// Removes what reading saved about a word: its sentence, and for a word outside the dictionary the whole card.
readRouter.delete("/cards/:key", async (req, res, next) => {
  const p = [req.user.learner_id, req.params.key];
  try {
    await pool.query("DELETE FROM reading_cards WHERE learner_id = $1 AND word_key = $2", p);
    if (req.params.key.startsWith("read:")) {
      await pool.query("DELETE FROM saved_words WHERE learner_id = $1 AND word_key = $2", p);
      await pool.query("DELETE FROM card_reviews WHERE learner_id = $1 AND word_key = $2", p);
      await pool.query("DELETE FROM recall_reviews WHERE learner_id = $1 AND mode = 'produce' AND item_key = $2", p);
    }
    res.json({ ok: true });
  } catch (e) { next(e); }
});
