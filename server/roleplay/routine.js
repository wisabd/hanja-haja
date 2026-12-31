// Messages that need no coach: a plain "네", "네, 알겠습니다" or "감사합니다" in a spot where nothing about it can be
// wrong. The rules answer those for free, and everything else goes to the coach (runCritic in agent.js).
//
// It is a closed list on purpose. Calling the coach for nothing costs a cent; skipping it on a real slip teaches wrong
// Korean. So the whole message must be made of these phrases, spelled exactly, for this speech level, and the line it
// answers must be one where they fit. 아니요, 괜찮아요, 죄송합니다, 수고하세요 and goodbyes always go to the coach,
// because whether they are right depends on the situation.

const POLITE = {
  yes: ["네", "예", "아 네"],
  understood: ["알겠습니다"],
  thanks: ["감사합니다", "고맙습니다", "정말 감사합니다", "정말 고맙습니다"],
  hello: ["안녕하세요"],
};
const PHRASES = {
  hapsyo: { ...POLITE, hello: [] },
  haeyo_hon: POLITE,
  haeyo: POLITE,
  banmal: { yes: ["응", "어", "아 응"], understood: ["알았어", "알겠어"], thanks: ["고마워", "정말 고마워"], hello: ["안녕"] },
};
// fine to someone at the learner's own level, a little light to someone above them
const EQUALS = { understood: ["알겠어요"], thanks: ["고마워요", "감사해요"] };

const OPEN_QUESTION = /뭐|뭘|뭔|무엇|무슨|누구|누가|언제|어디|어느|어떤|어떻|어때|어떨|왜|몇|얼마/;
const EITHER_OR = /아니면|(요|까|니|래),[^?]*\?/;
const NEGATIVE = /(^|\s)(안|못)\s|않|없|아니/;                 // "안 바빠요?" makes 네 ambiguous
const TELL_ME = /소개|말씀|얘기|이야기|설명|의견/;                // asks the learner to say something
const OFFER = /(드릴까|줄까|드려도)/;
const RITUAL = /반가|반갑|고마|고맙|감사|축하|부탁|안녕|수고|고생|처음 뵙/;  // calls for more than a bare 네
const TROUBLE = /미안|죄송|틀렸|틀린|잘못|실수|문제|늦|실망|곤란|어렵|힘들|아프|아파|바빠|바쁘|걱정|안 돼|안 됩|안돼|못 /; // "감사합니다" can be wrong here

// The message as kinds of phrase, e.g. "네, 감사합니다!" → ["yes", "thanks"]; null if anything else is in it
export function phraseKinds(text, speech, higher) {
  const base = PHRASES[speech];
  if (!base || !/^[가-힣\s.,!]+$/.test(text)) return null;
  const kindOf = new Map(Object.entries(base).flatMap(([kind, list]) => list.map((p) => [p, kind])));
  if (speech === "haeyo" && !higher) for (const [kind, list] of Object.entries(EQUALS)) for (const p of list) kindOf.set(p, kind);
  const kinds = [];
  for (let part of text.replace(/^\s*아\s*,\s*/, "아 ").split(/[.,!]+/).map((p) => p.trim().replace(/\s+/g, " ")).filter(Boolean)) {
    const lead = !kinds.length && !kindOf.has(part) && [...kindOf].find(([p, kind]) => kind === "yes" && part.startsWith(p + " "));
    if (lead) { kinds.push("yes"); part = part.slice(lead[0].length + 1); }        // "네 감사합니다", no comma
    if (!kindOf.has(part)) return null;
    kinds.push(kindOf.get(part));
  }
  const order = ["yes", "understood", "thanks"].filter((k) => kinds.includes(k)).join();
  return kinds.length && (kinds.join() === "hello" || kinds.join() === order) ? kinds : null;
}

// s: scenario (or coachScenario of a group); flags: precheck hits; heard: what was said to the learner since their last
// message; previous: the learner's earlier messages. True when the coach would have nothing to judge.
export function isRoutine(s, text, flags, heard, previous = []) {
  if (process.env.ROLEPLAY_COACH_SKIP === "off" || flags.length || !heard.trim()) return false;
  const kinds = phraseKinds(text, s.speech_level, !!s.agent?.higher);
  if (!kinds) return false;
  if (previous.at(-1)?.note?.rule_based) return false;       // one short answer after another is worth a look
  const has = (k) => kinds.includes(k), only = (k) => kinds.length === 1 && has(k);
  const questions = (heard.match(/\?/g) || []).length;

  if (has("hello")) return !previous.length && !questions && !TROUBLE.test(heard);
  if (OPEN_QUESTION.test(heard) || TELL_ME.test(heard)) return false;
  if (only("yes") && (s.speech_level === "hapsyo" || RITUAL.test(heard))) return false;   // a bare 네 is thin to a boss
  if (has("thanks") && TROUBLE.test(heard)) return false;
  if (!questions) return true;
  // a yes/no question needs the yes, and only an offer is answered with thanks
  if (questions > 1 || !has("yes") || has("understood") || EITHER_OR.test(heard) || NEGATIVE.test(heard)) return false;
  return !has("thanks") || OFFER.test(heard);
}

// Same shape as the coach's note, so the wrap-up and My skills read it like any other message with nothing to fix
export const routineNote = () => ({
  rule_based: true, grammatical: true, socially_appropriate: true, severity: "none", issues: [],
  natural_alternative: "", alternative_en: "", praise: "", targets_used: [], grammar_points: [], nunchi: null,
});

// Everything said to the learner since their last message
export function sinceLearner(messages) {
  const i = messages.findLastIndex((m) => m.role === "learner");
  return messages.slice(i + 1).filter((m) => m.role === "agent");
}
