// Does the model predict what learners do? Plays every learner's answers back in order. Before each one it asks the
// model for a score, then compares it with what happened. Nothing is fitted here, so no answer helps to predict itself.
//   brier     mean squared error of the prediction, 0 is perfect, 0.25 is what always saying 50% gets on yes/no answers
//   baseline  the same for each learner's own average so far, the simplest rival: it knows the learner but not the skill
//   bins      when the model says about 80%, how often were they right?
import { pool } from "../../db/pool.js";
import { HALF_LIFE_DAYS, read, update } from "./model.js";

export const ENOUGH = 200;             // predictions needed before the numbers mean much
export const HALF_LIVES = [7, 14, 30, 60, 120, Infinity];

export const loadEvidence = () => pool.query(`SELECT learner_id, event_key, source, skill_type, skill_key, outcome, weight, direct, repeat, created_at
  FROM learner_evidence ORDER BY learner_id, created_at, event_key`).then((r) => r.rows.map((x) => ({ ...x, at: x.created_at.getTime() })));

// → one entry per direct answer: { source, outcome, predicted, evidence, baseline }
export function replay(rows, halfLife = HALF_LIFE_DAYS) {
  const out = [];
  let learner = null, states, right, seen;
  for (let i = 0; i < rows.length;) {
    let j = i;
    while (j < rows.length && rows[j].learner_id === rows[i].learner_id && rows[j].event_key === rows[i].event_key) j++;
    if (rows[i].learner_id !== learner) { learner = rows[i].learner_id; states = new Map(); right = 0; seen = 0; }
    const answer = rows.slice(i, j), before = (right + 1) / (seen + 2);
    for (const e of answer) {                       // predict everything about this answer first …
      if (!e.direct || e.repeat) continue;          // an item seen again within hours says little about knowing it
      const r = read(states.get(`${e.skill_type}|${e.skill_key}`), e.at, halfLife);
      out.push({ source: e.source, outcome: e.outcome, predicted: r.mastery, evidence: r.evidence, baseline: before });
      right += e.outcome; seen++;
    }
    for (const e of answer) { const k = `${e.skill_type}|${e.skill_key}`; states.set(k, update(states.get(k), e, halfLife)); }      // … then learn from it
    i = j;
  }
  return out;
}

const mean = (a, f) => (a.length ? a.reduce((n, x) => n + f(x), 0) / a.length : null);
const brier = (a, of) => mean(a, (x) => (x[of] - x.outcome) ** 2);
export function score(predictions) {
  const seen = predictions.filter((p) => p.evidence > 0);         // on a new skill the model says 50% by design: nothing to judge
  return {
    answers: predictions.length, judged: seen.length, right: mean(seen, (x) => x.outcome),
    brier: brier(seen, "predicted"), baseline: brier(seen, "baseline"),
    bins: Array.from({ length: 10 }, (_, i) => seen.filter((p) => Math.min(9, Math.floor(p.predicted * 10)) === i))
      .map((b, i) => ({ from: i * 10, n: b.length, predicted: mean(b, (x) => x.predicted), right: mean(b, (x) => x.outcome) })).filter((b) => b.n),
  };
}

export async function evaluate() {
  const rows = await loadEvidence();
  const now = replay(rows);
  return {
    learners: new Set(rows.map((r) => r.learner_id)).size, evidence: rows.length, all: score(now),
    sources: ["flashcard", "recall", "topik", "roleplay"].map((source) => ({ source, ...score(now.filter((p) => p.source === source)) })).filter((s) => s.answers),
    halfLives: HALF_LIVES.map((days) => { const { judged, brier: b } = score(replay(rows, days)); return { days, judged, brier: b, current: days === HALF_LIFE_DAYS }; }),
  };
}
