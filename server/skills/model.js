// The learner model's arithmetic. No database and no AI here.
//
// Every answer is a piece of evidence: outcome 0 to 1, and a weight for how much to trust it. For each skill the model
// keeps two sums, good and bad, that halve every HALF_LIFE_DAYS:
//     mastery  = (good + 1) / (good + bad + 2)     the chance the learner gets it right; 0.5 when nothing is known
//     evidence = good + bad                        how much the score rests on
// Fading by time alone means the order in which evidence arrives doesn't matter, so an answer saved offline and sent a
// day late, or a rebuild from the full history, gives exactly the same score.
export const HALF_LIFE_DAYS = 30;
export const DAY = 86400e3;

export const mastery = (good, bad) => (good + 1) / (good + bad + 2);
export const fade = (days, halfLife = HALF_LIFE_DAYS) => (halfLife === Infinity ? 1 : 0.5 ** (Math.max(0, days) / halfLife));

// state { good, bad, at } plus one answer { outcome, weight, at } → the new state. at = milliseconds.
export function update(state, e, halfLife = HALF_LIFE_DAYS) {
  if (!state) return { good: e.weight * e.outcome, bad: e.weight * (1 - e.outcome), at: e.at };
  const old = fade((e.at - state.at) / DAY, halfLife), late = fade((state.at - e.at) / DAY, halfLife);
  return {
    good: state.good * old + e.weight * e.outcome * late,
    bad: state.bad * old + e.weight * (1 - e.outcome) * late,
    at: Math.max(state.at, e.at),
  };
}
export function read(state, at, halfLife = HALF_LIFE_DAYS) {
  if (!state) return { mastery: 0.5, evidence: 0 };
  const f = fade((at - state.at) / DAY, halfLife);
  return { mastery: mastery(state.good * f, state.bad * f), evidence: (state.good + state.bad) * f };
}

// ------------------------------------------------------- how much each answer counts (starting guesses, to be tuned)
export const WEIGHT = {
  flashcard: 0.5,        // the learner grades themselves
  recall: 1,             // typed from memory
  recall_missed: 0.3,    // a studied word left out of a root's list: free recall misses words people do know
  topik: 0.5,            // one of four options, so it could be a guess
  politeness: 1,         // the coach judged this very message
  roleplay_match: 0.5,   // words and grammar found in a message by matching text, which can be wrong
};
export const ROOT_SHARE = 0.3;            // what a word's answer passes on to each of its Hanja roots
export const REPEAT_HOURS = 12;           // the same item again within this time …
export const REPEAT_FACTOR = 0.25;        // … counts a quarter: the learner has just seen the answer

export const gradeOutcome = (g) => (g >= 3 ? 1 : g === 2 ? 0.5 : 0);      // Again, Hard, Good / Easy

// ------------------------------------------------------------------- words for a score
export const MIN_EVIDENCE = 0.8;
export const status = ({ mastery: m, evidence: e }) => (e < MIN_EVIDENCE ? "unsure" : m >= 0.7 ? "strong" : m < 0.45 ? "weak" : "learning");
