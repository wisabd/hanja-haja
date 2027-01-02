// Turns the simulated conversations into test cases in the golden dataset's format (eval/golden/scenes.json), one per
// learner message, so compare.js and report.js can run and score them unchanged.
//
// The conversations are the single source: edit conversations.json, never a list of cases.
import { readFileSync } from "node:fs";

const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
export const conversations = load("./conversations.json").conversations;
export const personas = new Map(load("./personas.json").personas.map((p) => [p.id, p]));
export const scenes = new Map(load("../../server/scenes/scenarios.json").map((s) => [s.id, s]));

// How each character may speak to the learner (and, for the friends, to the elders at the same table)
const REGISTERS = {
  park: ["haeyo", "banmal", "hapsyo"], lee: ["haeyo", "hapsyo"], minjun: ["haeyo"],
  jisu: ["banmal"], taeho: ["haeyo"],
  seoyeon: ["haeyo", "banmal"], hyunwoo: ["banmal", "haeyo"], yuna: ["haeyo"],
  halmeoni: ["banmal", "haeyo"], eomeoni: ["haeyo", "banmal"], donghyun: ["banmal", "haeyo"],
};
const WINDOW = 14;   // transcriptOf() in server/scenes/swarm.js: the characters see only the last 14 messages

export const openingOf = (scene) => scene.opening.map((o) => ({ role: "agent", speaker: o.speaker, text: o.text }));

// Can a character still see where the learner said the fact? history = messages before the question.
export function factInWindow(history, factText) {
  return [...history, { role: "learner", text: "" }].slice(-WINDOW).some((m) => m.role === "learner" && m.text === factText);
}

export function toCases(conv) {
  const scene = scenes.get(conv.scene_id);
  const everyone = scene.cast.map((c) => c.id);
  const history = openingOf(scene), facts = new Map(), out = [];
  let switched = false;
  for (const [i, t] of conv.turns.entries()) {
    const group = t.to === "all";
    const addressee = group ? t.lines[0].speaker : t.to;
    const slip = !!t.coach?.has_issue && !t.coach.socially_appropriate;
    const registersOf = (id) => id !== "taeho" ? REGISTERS[id] : t.speech_switch ? ["banmal", "haeyo"] : switched ? ["banmal"] : ["haeyo"];
    const lines = {};
    for (const id of new Set([addressee, ...t.lines.map((l) => l.speaker)])) {
      lines[id] = {
        registers: registersOf(id), max_sentences: 2, forbidden: t.tags.includes("trap:dangsin_toast") ? [] : ["당신"],
        react_to_slip: slip && t.coach.severity === "major",
        must: [id === addressee ? t.must : "If this character speaks: reacts to what was just said, in character"],
        must_not: slip ? ["Explains or corrects the learner's Korean like a teacher"] : ["Acts offended or puzzled, as if the learner had made an etiquette mistake"],
        references: t.lines.filter((l) => l.speaker === id).map((l) => ({ ko: l.text, en: l.en })),
      };
    }
    const recall = t.recall && { ...t.recall, fact: facts.get(t.recall.key).text, said: facts.get(t.recall.key).said };
    const tags = [...new Set([
      "simulated", `persona:${conv.persona_id}`, i < 5 ? "early" : "late",
      ...(t.coach?.has_issue ? t.coach.issue_types.map((x) => `slip:${x}`) : []),
      ...(group ? ["group_question"] : []), ...(t.beat !== null ? ["beat"] : []), ...(t.scene_done ? ["completion"] : []), ...(recall ? ["recall"] : []),
      ...t.tags,
    ])];
    // correct 반말 to a close friend looks like a slip to a careless coach
    if (t.coach && !t.coach.has_issue && !group && registersOf(t.to)[0] === "banmal" && scene.cast.find((c) => c.id === t.to).learner_speech === "banmal" && !tags.includes("trap:banmal_ok")) tags.push("trap:banmal_ok");
    if (!t.coach?.has_issue && !tags.some((x) => /^(trap|stress)/.test(x)) && !recall) tags.push("baseline");
    out.push({
      id: t.id, conversation_id: conv.id, turn: i + 1, scene_id: conv.scene_id, learner_level: conv.learner_level,
      history: [...history], learner_text: t.text, to: group ? null : t.to, tags, critic: t.coach,
      round: {
        addressee, first_speaker_any_of: group ? everyone : [t.to], should_not_speak_first: group ? [] : everyone.filter((x) => x !== t.to),
        max_speakers: 3, scene_done: t.scene_done,
        must: [t.scene_done ? "The round closes the scene and opens no new topic" : "The last line leaves the learner something to answer or react to",
          ...(recall ? [`A character remembers what the learner said earlier: ${recall.fact}`] : [])],
        must_not: ["A character speaks as the learner or answers a question addressed to the learner"],
      },
      recall, lines, note: conv.summary, review: conv.review,
    });
    if (t.fact) facts.set(t.fact.key, { text: t.fact.text, said: t.text });
    if (t.speech_switch) switched = true;
    history.push({ role: "learner", text: t.text }, ...t.lines.map((l, j) => ({ role: "agent", speaker: l.speaker, text: l.text, ...(j === 0 && t.beat !== null ? { beat: t.beat } : {}) })));
  }
  return out;
}
export const allCases = () => conversations.flatMap(toCases);
