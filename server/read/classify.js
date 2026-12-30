// Know, guess or learn: decided from the learner model's scores (server/skills/), the last flashcard grade, and the
// level the learner says they already have. No AI.
//   know   a strong score, or a last grade of Good or Easy that the score doesn't contradict, or a word of the chosen level
//   guess  a word they have never practised, whose every part they know from other words
//   learn  everything else
import { pool } from "../../db/pool.js";
import { read, status } from "../skills/model.js";

export const LEVELS = ["none", "I", "II"];       // "already know": only practised words / TOPIK I words / both lists

export async function learnerState(learnerId, now = Date.now()) {
  const q = (sql) => pool.query(sql, [learnerId]).then((r) => r.rows);
  const [skills, cards] = await Promise.all([
    q("SELECT skill_type AS type, skill_key AS key, good, bad, last_seen FROM learner_skills WHERE learner_id = $1 AND skill_type IN ('word','root')"),
    q("SELECT word_key AS key, grade FROM card_reviews WHERE learner_id = $1"),
  ]);
  const s = { word: new Map(), root: new Map(), grade: new Map(cards.map((c) => [c.key, c.grade])) };
  for (const r of skills) s[r.type].set(r.key, status(read({ good: r.good, bad: r.bad, at: r.last_seen.getTime() }, now)));
  return s;
}

// d: the dictionary from analyse.js; level: one of LEVELS. Returns a function: word → { mark, why, parts, via }
export function classifier(d, state, level) {
  const assumed = (w) => (level === "II" ? !!w.level : level === "I" && w.level === "I");
  const cache = new Map();
  // 'practised', 'level' or null
  function known(w) {
    if (cache.has(w.key)) return cache.get(w.key);
    const st = state.word.get(w.key), g = state.grade.get(w.key);
    const out = st === "strong" || (g >= 3 && st !== "weak") ? "practised" : assumed(w) && st !== "weak" && !(g <= 2) ? "level" : null;
    cache.set(w.key, out);
    return out;
  }
  let families = null;       // root → the known words that use it
  function family(root) {
    if (!families) {
      families = new Map();
      for (const w of d.byKey.values()) {
        const how = known(w);
        if (how) for (const r of new Set(w.parts.map((p) => p.root).filter(Boolean))) { if (!families.has(r)) families.set(r, []); families.get(r).push({ w, how }); }
      }
      for (const l of families.values()) l.sort((a, b) => (a.how === "level") - (b.how === "level") || a.w.level.length - b.w.level.length || a.w.form.length - b.w.form.length);
    }
    return families.get(root) || [];
  }
  return (word) => {
    const st = state.word.get(word.key), g = state.grade.get(word.key), how = word.key ? known(word) : null;
    const parts = word.parts.filter((p) => !p.ending).map((p) => {
      const via = p.root ? family(p.root).filter((x) => x.w.key !== word.key && !x.w.form.startsWith(word.form) && !word.form.startsWith(x.w.form)).slice(0, 2).map((x) => x.w.form) : [];
      const native = !p.root && p.native && d.byForm.get(p.surface);
      const ok = p.root ? state.root.get(p.root) !== "weak" && (via.length > 0 || state.root.get(p.root) === "strong") : !!(native && known(native));
      const { native: _, ending: __, ...rest } = p;
      return { ...rest, known: ok, via };
    });
    if (how) return { mark: "know", why: how, parts };
    const met = !!g || (st && st !== "unsure");
    if (!met && parts.length >= 2 && parts.some((p) => p.hanja) && parts.every((p) => p.known)) return { mark: "guess", parts };
    return { mark: "learn", why: met ? "practised" : "new", parts };
  };
}
