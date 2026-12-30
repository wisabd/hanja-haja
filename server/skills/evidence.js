// What each exercise says about the learner's skills. Every function returns events for record() in store.js:
// { key, source, item, at, skills }. The same functions read live answers and old ones from the logs (history.js),
// so both count the same.
import { pool } from "../../db/pool.js";
import { getVocab, levelCheck } from "../roleplay/korean.js";
import { scenarioById } from "../roleplay/agent.js";
import { sceneById } from "../scenes/swarm.js";
import { canonical, matchPattern, patternsIn } from "./grammar.js";
import { DAY, WEIGHT, gradeOutcome } from "./model.js";
import { record } from "./store.js";

const q = (sql, params) => pool.query(sql, params).then((r) => r.rows);
const word = (key, outcome, weight, toRoots = true) => ({ type: "word", key, outcome, weight, toRoots });

// ---------------------------------------------------------------- flashcards
export const cardEvent = (key, grade, n, at) => ({ key: `flashcard|${key}|${n}`, source: "flashcard", item: key, at, skills: [word(key, gradeOutcome(grade), WEIGHT.flashcard)] });

// -------------------------------------------------------------------- Recall
// detail is what the page saw before the learner graded themselves: { right, hint } for a typed word, { share, found,
// missed } for a root's words. Without it (older logs, answers saved offline) the grade is used.
const keys = (v) => (Array.isArray(v) ? [...new Set(v.filter((k) => typeof k === "string" && k.length <= 100))].slice(0, 200) : []);
export function recallEvent(mode, key, grade, n, at, detail = null) {
  const d = detail && typeof detail === "object" ? detail : {};
  const e = { key: `recall|${mode}|${key}|${n}`, source: "recall", item: `${mode}|${key}`, at };
  if (mode === "produce") {
    const outcome = typeof d.right === "boolean" ? (d.right ? (d.hint ? 0.5 : 1) : 0) : gradeOutcome(grade);
    return { ...e, skills: [word(key, outcome, WEIGHT.recall)] };
  }
  const share = Number.isFinite(d.share) ? Math.min(1, Math.max(0, d.share)) : gradeOutcome(grade);
  const found = keys(d.found), got = new Set(found);
  return { ...e, skills: [      // the root gets its own result here, so its words don't pass theirs on as well
    { type: "root", key, outcome: share, weight: WEIGHT.recall },
    ...found.map((k) => word(k, 1, WEIGHT.recall, false)),
    ...keys(d.missed).filter((k) => !got.has(k)).map((k) => word(k, 0, WEIGHT.recall_missed, false)),
  ] };
}

// --------------------------------------------------------------------- TOPIK
// answers: [{ id, correct, t }], t = when the learner chose. Questions with no row in question_skills give no evidence.
const chosenAt = (t) => (Number.isFinite(t) && t <= Date.now() && t > Date.now() - 730 * DAY ? new Date(t) : null);
export async function topikEvents(answers) {
  const links = await q("SELECT question_id, skill_type AS type, skill_key AS key, share FROM question_skills WHERE question_id = ANY($1)", [[...new Set(answers.map((a) => a.id))]]);
  return answers.filter((a) => typeof a.correct === "boolean").map((a) => {
    const at = chosenAt(a.t) || a.at;
    return { key: `topik|${a.id}|${chosenAt(a.t) ? a.t : "once"}`, source: "topik", item: a.id, at,
      skills: links.filter((l) => l.question_id === a.id).map((l) => ({ type: l.type, key: l.type === "grammar" ? canonical(l.key) : l.key, outcome: a.correct ? 1 : 0, weight: WEIGHT.topik * l.share, toRoots: l.type === "word" })) };
  }).filter((e) => e.skills.length);
}

// ----------------------------------------------------------------- role-play
// The coach's note says what was wrong; plain text matching finds what was used and not criticised.
const REGISTER = new Set(["speech_level", "honorific", "humble_form", "address_term"]);
const GRAMMAR = new Set(["grammar", "particle", "conjugation", "honorific", "humble_form"]);
const squash = (s) => String(s || "").replace(/[\s.,!?~…"“”'‘’]+/g, "");
const koreanWords = (s) => (String(s).match(/[가-힣]+/g) || []).length;

// Which speech level this message called for: the character's, or in a group the person it was said to
function speechOf(scenarioId, addressee) {
  const group = sceneById.get(scenarioId);
  return group ? group.cast.find((c) => c.id === addressee)?.learner_speech : scenarioById.get(scenarioId)?.speech_level;
}
const namesOf = (scenarioId) => {
  const s = sceneById.get(scenarioId) || scenarioById.get(scenarioId);
  return (s?.cast || [s?.agent]).filter(Boolean).flatMap((c) => [c.name, c.short, c.role_ko, ...(c.aliases || [])]).filter(Boolean);
};

// turn: { text, note, speech, names }; earlier = the learner's earlier messages in this conversation; hints = suggested lines
export async function messageSkills({ text, note, speech, names = [], earlier = [], hints = [] }) {
  if (!note || note.fallback || !/[가-힣]/.test(text)) return [];          // the coach didn't judge this one
  const said = squash(text);
  // a line taken from "Help me say it" shows what the helper knows
  if (hints.some((h) => squash(h).length >= 4 && (said.includes(squash(h)) || (said.length >= 4 && squash(h).includes(said))))) return [];
  const issues = note.issues || [], out = [];
  const has = (set) => issues.some((i) => set.has(i.type));

  // politeness. A one-word 네 proves little, and a blunt but formally correct line is neither right nor wrong here.
  if (speech && has(REGISTER)) out.push({ type: "politeness", key: speech, outcome: 0, weight: WEIGHT.politeness });
  else if (speech && note.socially_appropriate !== false && koreanWords(text) >= 2) out.push({ type: "politeness", key: speech, outcome: 1, weight: WEIGHT.politeness });

  // grammar
  const wrong = new Set();
  if (has(GRAMMAR)) for (const p of note.grammar_points || []) { const k = await matchPattern(p); if (k) wrong.add(k); }
  for (const key of wrong) out.push({ type: "grammar", key, outcome: 0, weight: WEIGHT.roleplay_match });
  if (note.grammatical === true && !has(GRAMMAR)) {
    const before = new Set((await Promise.all(earlier.map(patternsIn))).flat());      // the same pattern counts once a conversation
    for (const key of await patternsIn(text)) if (!before.has(key)) out.push({ type: "grammar", key, outcome: 1, weight: WEIGHT.roleplay_match });
  }

  // words
  const vocab = await getVocab();
  const wordsIn = (s) => levelCheck(vocab, s, 6, names).found.map((w) => w.key);
  const before = new Set(earlier.flatMap(wordsIn));
  const quoted = new Set(issues.flatMap((i) => wordsIn(i.quote || "")));
  const misused = new Set(issues.filter((i) => i.type === "word_choice").flatMap((i) => wordsIn(i.quote || "")));
  for (const key of new Set(wordsIn(text))) {
    if (misused.has(key)) out.push(word(key, 0, WEIGHT.roleplay_match));
    else if (!quoted.has(key) && !before.has(key)) out.push(word(key, 1, WEIGHT.roleplay_match));
  }
  return out;
}

// One saved message, read back with the rest of its conversation
export async function messageEvent(turnId) {
  const [t] = await q(`SELECT t.id, t.session_id, t.learner_text AS text, t.note, t.round->>'addressee' AS addressee, t.created_at AS at, s.scenario_id, l.id AS learner_id
    FROM roleplay_turns t JOIN roleplay_sessions s ON s.id = t.session_id JOIN learners l ON l.user_id = t.user_id WHERE t.id = $1 AND t.kind = 'turn'`, [turnId]);
  if (!t) return null;
  const before = await q("SELECT kind, learner_text, agent_text FROM roleplay_turns WHERE session_id = $1 AND id < $2 ORDER BY id", [t.session_id, t.id]);
  const skills = await messageSkills({
    text: t.text || "", note: t.note, speech: speechOf(t.scenario_id, t.addressee), names: namesOf(t.scenario_id),
    earlier: before.filter((b) => b.kind === "turn").map((b) => b.learner_text || ""), hints: before.filter((b) => b.kind === "hint").map((b) => b.agent_text || ""),
  });
  return { learnerId: t.learner_id, event: { key: `roleplay|${t.id}`, source: "roleplay", item: t.session_id, at: t.at, skills } };
}

// ---------------------------------------------------------------- live hooks
// Called after the learner's answer itself is saved. A problem here is logged and never reaches the learner.
const quietly = async (fn) => { try { await fn(); } catch (e) { console.error("learner model:", e.message); } };
export const sawCards = (learnerId, events) => quietly(() => record(learnerId, events));
export const sawAnswer = (learnerId, answer) => quietly(async () => record(learnerId, await topikEvents([answer])));
export const sawMessage = (turnId) => quietly(async () => { const m = await messageEvent(turnId); if (m?.event.skills.length) await record(m.learnerId, [m.event]); });
