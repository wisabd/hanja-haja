// Real-life scenarios: a group conversation where several AI characters talk with the learner and with each other.
//
// It is a small multi-agent system ("swarm") run by plain code, built on the role-play agent (server/roleplay/agent.js):
//
//   learner message
//     │
//     ├─ addressee     JS: who is the learner talking to? (a name or title in the message, else the last speaker)
//     ├─ precheck      JS rules from korean.js, judged against THAT person's speech level (반말 to a friend is fine,
//     │                반말 to the grandmother is not)
//     │
//     ├─ in parallel ─┬─ coach     the role-play critic (Culture & Nuance Note), told who was addressed and how
//     │               │            the learner should speak to each person at the table
//     │               └─ director  one cheap call that plans the round: who speaks, in what order, and with what
//     │                            intent (answer, react to someone else, help the learner, bring in a scene beat)
//     │                     └─ characters  one call per speaker, each with its own persona and speech style, run in
//     │                                    order so each one hears what the previous speaker just said
//     └─ log           every Claude call's tokens, cost and latency go to roleplay_turns, like 1:1 role-play
//
// The characters never see each other's prompts; they only share the transcript. The director never writes dialogue.
// Models: the director and characters default to Claude Haiku 5.5 (short, frequent calls); the coach uses the
// role-play critic model, because its judgement is what the learner learns from.
import { readFileSync } from "node:fs";
import { callClaude, jsonOf } from "../claude.js";
import { precheck, getVocab, levelCheck } from "../roleplay/korean.js";
import { isRoutine, routineNote, sinceLearner } from "../roleplay/routine.js";
import { speechLabel, levelStyle, runCritic, fallbackNote, hint as roleplayHint, wrapUp as roleplayWrapUp, CRITIC_MODEL } from "../roleplay/agent.js";

export const SCENES = JSON.parse(readFileSync(new URL("./scenarios.json", import.meta.url), "utf8"));
export const sceneById = new Map(SCENES.map((s) => [s.id, s]));

export const DIRECTOR_MODEL = process.env.SCENES_DIRECTOR_MODEL || "claude-haiku-5-5";
export const CHARACTER_MODEL = process.env.SCENES_CHARACTER_MODEL || "claude-haiku-5-5";
export const COACH_MODEL = CRITIC_MODEL;
const MAX_SPEAKERS = Math.min(3, Math.max(1, Number(process.env.SCENES_MAX_SPEAKERS) || 3));

const castOf = (scene, id) => scene.cast.find((c) => c.id === id);
const nameOf = (scene, id) => castOf(scene, id)?.name || "Learner";

// ------------------------------------------------------------------ helpers
// The transcript every agent shares: "박 부장님: …" / "Learner: …"
export function transcriptOf(scene, messages, upto = 14) {
  return messages.slice(-upto).map((m) => `${m.role === "agent" ? nameOf(scene, m.speaker) : "Learner"}: ${m.text}`).join("\n");
}

// Who the learner is talking to: the earliest name or title in the message (longest alias wins at the same spot),
// otherwise the character who spoke last. Deterministic, so the coach can start before the director answers.
export function addresseeOf(scene, text, messages) {
  const flat = text.replace(/\s+/g, " ");
  let best = null;
  for (const c of scene.cast) {
    for (const a of [c.name, c.short, ...(c.aliases || [])]) {
      const i = flat.indexOf(a);
      if (i >= 0 && (!best || i < best.i || (i === best.i && a.length > best.len))) best = { id: c.id, i, len: a.length };
    }
  }
  if (best) return best.id;
  const last = [...messages].reverse().find((m) => m.role === "agent");
  return last?.speaker || scene.cast[0].id;
}

const tableManners = (scene) => scene.cast.map((c) => `- ${c.name} (${c.role_en}): the learner should use ${speechLabel(c.learner_speech)}. ${c.relationship}`).join("\n");

// The role-play coach and the hint helper expect one conversation partner. For a group, the "partner" is the person
// the learner addressed, and the relationship text lists how to speak to everyone else at the table.
export function coachScenario(scene, addresseeId) {
  const a = castOf(scene, addresseeId) || scene.cast[0];
  return {
    ...scene,
    agent: { name: a.name, role_ko: a.role_ko, role_en: a.role_en, age: a.age, higher: a.higher, persona: a.persona },
    speech_level: a.learner_speech,
    relationship: `GROUP conversation with ${scene.cast.length} people. This message is mainly addressed to ${a.name}. ${a.relationship}\nHow the learner should speak to each person at the table:\n${tableManners(scene)}`,
  };
}

// For the wrap-up: the whole table as one "partner"
function tableScenario(scene) {
  return {
    ...scene,
    agent: { name: scene.cast.map((c) => c.name).join(", "), role_ko: "", role_en: `a group: ${scene.cast.map((c) => c.role_en).join("; ")}`, age: "various", higher: scene.cast.some((c) => c.higher), persona: scene.cast.map((c) => `${c.name}: ${c.persona}`).join(" ") },
    speech_level: "different for each person (see relationship)",
    relationship: `Group conversation. How the learner should speak to each person:\n${tableManners(scene)}`,
  };
}

const sceneBlock = (scene) => JSON.stringify({
  scene: `${scene.title} (${scene.title_ko})`,
  setting: scene.setting,
  learner: `${scene.user_role.en} (${scene.user_role.ko})`,
  learner_task: scene.task,
  people_at_the_table: scene.cast.map((c) => ({ id: c.id, name: c.name, role: `${c.role_en} (${c.role_ko})`, speaks_to_learner: c.speaks, persona: c.persona })),
}, null, 2);

const flagsText = (flags) => flags.length ? flags.map((f) => `- ${f.type}: "${f.term}" (${f.message})`).join("\n") : "(none)";

// ----------------------------------------------------------------- director
function directorSchema(scene) {
  const ids = scene.cast.map((c) => c.id);
  return {
    type: "object", additionalProperties: false, required: ["speakers", "beat", "scene_done"],
    properties: {
      speakers: {
        type: "array", description: "Who speaks this round, in order (1 to 3)",
        items: { type: "object", additionalProperties: false, required: ["id", "intent"], properties: { id: { type: "string", enum: ids }, intent: { type: "string" } } },
      },
      beat: { type: "integer", description: "Index of the scene beat this round brings in, or -1" },
      scene_done: { type: "boolean" },
    },
  };
}

function directorSystem(scene) {
  return `You direct a group conversation scene for a Korean learner (TOPIK 2 to 4) inside the app 한자하자. Several characters share the scene with the learner. You never write dialogue: after each learner message you decide who speaks next, in what order, and what each speaker should do. A separate writer plays each character.

<scene>
${sceneBlock(scene)}
</scene>

<beats>
${scene.beats.map((b, i) => `${i}. ${b}`).join("\n")}
</beats>

How to direct a round:
- 1 or 2 speakers is normal; 3 only when it feels natural (e.g. everyone reacts to a toast). Never more than 3.
- The person the learner addressed usually answers first. Others may then react: agree, tease, add something, help the learner, or talk to each other briefly as real people at a table do.
- Spread the talk: if someone has been quiet for a few rounds, let them join in or speak to the learner.
- If <possible_slips> shows a real etiquette slip (반말 or 당신 to an elder, a missing honorific, a blunt refusal), a character may react with 눈치: a short pause, mild surprise, a cooler tone, or a kind senior quietly giving a hint in character. Keep it light; nobody lectures.
- Move the scene forward. When the talk stalls or a topic is finished, bring in the next unused beat (set beat to its index); otherwise beat is -1. Use each beat at most once.
- The LAST speaker of the round must leave the learner something to answer (a question, an offer, a request), usually directed at the learner.
- intent: one short English sentence per speaker, e.g. "Answer the learner's thanks warmly and pour them a drink" or "Tease 민준 about singing, then ask the learner if they like 노래방".
- scene_done: true when the learner has done the task and the scene reaches a natural end (or after about 12 learner messages); the last speaker then closes the scene.`;
}

async function runDirector(scene, session, learnerText, addressee, flags) {
  const usedBeats = session.messages.filter((m) => Number.isInteger(m.beat) && m.beat >= 0).map((m) => m.beat);
  const learnerTurns = session.messages.filter((m) => m.role === "learner").length + 1;
  const res = await callClaude({
    model: DIRECTOR_MODEL,
    max_tokens: 2000,
    system: [{ type: "text", text: directorSystem(scene), cache_control: { type: "ephemeral" } }],
    output_config: { effort: "low", format: { type: "json_schema", schema: directorSchema(scene) } },
    messages: [{
      role: "user",
      content: `<conversation>\n${transcriptOf(scene, session.messages)}\n</conversation>\n\n<learner_message to="${addressee}">\n${learnerText}\n</learner_message>\n\n<possible_slips>\n${flagsText(flags)}\n</possible_slips>\n\nBeats already used: ${usedBeats.length ? usedBeats.join(", ") : "none"}. This is learner message ${learnerTurns}.\n\nPlan the next round.`,
    }],
  }, { what: "scene director" });
  return { plan: jsonOf(res), usage: res.usage, model: res.model };
}

// Keep the plan sane whatever the model returns: known speakers, no one twice in a row, at most MAX_SPEAKERS
export function cleanPlan(scene, plan, addressee) {
  const out = [];
  for (const s of plan?.speakers || []) {
    if (!castOf(scene, s.id) || out[out.length - 1]?.id === s.id) continue;
    out.push({ id: s.id, intent: String(s.intent || "").slice(0, 300) });
    if (out.length >= MAX_SPEAKERS) break;
  }
  if (!out.length) out.push({ id: addressee, intent: "Answer the learner naturally and ask them something back." });
  const beat = Number.isInteger(plan?.beat) && plan.beat >= 0 && plan.beat < scene.beats.length ? plan.beat : -1;
  return { speakers: out, beat, scene_done: !!plan?.scene_done };
}

// --------------------------------------------------------------- characters
const LINE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["line", "line_en", "hard_words"],
  properties: {
    line: { type: "string", description: "Your spoken line, in Korean only" },
    line_en: { type: "string" },
    hard_words: { type: "array", items: { type: "object", additionalProperties: false, required: ["word", "meaning"], properties: { word: { type: "string" }, meaning: { type: "string" } } } },
  },
};

function characterSystem(scene, c, level) {
  const others = scene.cast.filter((o) => o.id !== c.id).map((o) => `${o.name} (${o.role_en})`).join(", ");
  return `You are ${c.name}, ${c.role_en} (${c.role_ko}), in a Korean group conversation inside a language-learning app. The other people present are the learner (${scene.user_role.en}) and ${others}. Other writers play the other characters; you only ever speak as ${c.name}.

<scene>
${scene.title_ko} (${scene.title}). ${scene.setting}
</scene>

<you>
Persona: ${c.persona}
How you speak to the learner: ${c.speaks}
You speak to the other characters as your age and role call for in Korea (to a superior with honorifics, to a junior or friend more casually).
</you>

Rules:
- Speak only Korean, 1 or 2 short spoken sentences, like a real person at the table. You may address another character by name or react to what they just said.
- Follow the director's note for what to do this time, but stay in character.
- Pitch your Korean for the learner: ${levelStyle(level)}
- Never explain grammar, translate or switch to English. Never repeat what someone just said.
- line_en: a natural English translation. hard_words: up to 2 words in your line a TOPIK ${level} learner may not know, with short English meanings (empty if none).`;
}

async function runCharacter(scene, c, level, convo, intent) {
  const res = await callClaude({
    model: CHARACTER_MODEL,
    max_tokens: 2000,
    system: [{ type: "text", text: characterSystem(scene, c, level), cache_control: { type: "ephemeral" } }],
    output_config: { effort: "low", format: { type: "json_schema", schema: LINE_SCHEMA } },
    messages: [{ role: "user", content: `<conversation>\n${convo}\n</conversation>\n\n<director_note>\n${intent}\n</director_note>\n\nSay your next line as ${c.name}.` }],
  }, { what: "scene character" });
  return { out: jsonOf(res), usage: res.usage, model: res.model };
}

// ------------------------------------------------------------------ a round
// to: optional cast id the learner picked in the "Talking to" row; otherwise worked out from the message
export async function takeGroupTurn(session, learnerText, recurring = [], to = null) {
  const scene = sceneById.get(session.scenario_id);
  const level = session.learner_level;
  const addressee = castOf(scene, to) ? to : addresseeOf(scene, learnerText, session.messages);
  const coachAs = coachScenario(scene, addressee);
  const flags = precheck(coachAs, learnerText);
  const calls = [];
  const add = (r, step) => r?.usage && calls.push({ step, model: r.model, usage: r.usage });

  const learnerLine = { role: "learner", text: learnerText };
  const convoWithLearner = transcriptOf(scene, [...session.messages, learnerLine]);

  // the coach and the director + characters run side by side; the learner waits for the slower of the two
  // A plain 네 or 감사합니다 skips the coach only if it is right for everyone who just spoke, since the learner may be
  // answering any of them.
  const justSaid = sinceLearner(session.messages);
  const heard = justSaid.map((m) => m.text).join("\n");
  const earlier = session.messages.filter((m) => m.role === "learner");
  const routine = [...new Set([addressee, ...justSaid.map((m) => m.speaker)])].every((id) => {
    const as = coachScenario(scene, id);
    return isRoutine(as, learnerText, precheck(as, learnerText), heard, earlier);
  });
  const coachP = routine ? { note: routineNote() } : runCritic(coachAs, session, learnerText, flags, recurring, transcriptOf(scene, session.messages, 10));
  const castP = (async () => {
    let plan, director = null;
    try { director = await runDirector(scene, session, learnerText, addressee, flags); add(director, "director"); plan = cleanPlan(scene, director.plan, addressee); }
    catch (e) { console.warn("scene director failed, the addressed character answers:", e.message); plan = cleanPlan(scene, null, addressee); }

    const vocab = await getVocab();
    const whitelist = scene.cast.flatMap((c) => [c.name, c.short, ...(c.aliases || [])]).concat(scene.targets.map((t) => t.ko));
    const lines = [];
    let convo = convoWithLearner;
    for (const [i, sp] of plan.speakers.entries()) {
      const c = castOf(scene, sp.id);
      const intent = sp.intent + (plan.scene_done && i === plan.speakers.length - 1 ? " Close the scene warmly." : "");
      let r;
      try { r = await runCharacter(scene, c, level, convo, intent); }
      catch (e) { if (!lines.length) throw e; console.warn(`scene character ${c.id} failed, ending the round early:`, e.message); break; }
      add(r, `character:${c.id}`);
      const text = String(r.out.line || "").trim();
      if (!text) continue;
      const words = levelCheck(vocab, text, level, whitelist).glossary;
      lines.push({ role: "agent", speaker: c.id, text, en: r.out.line_en || "", hard_words: (r.out.hard_words || []).slice(0, 2), words, intent: sp.intent });
      convo += `\n${c.name}: ${text}`;
    }
    if (!lines.length) throw Object.assign(new Error("Nobody at the table could answer right now. Try again."), { expose: true, status: 502 });
    if (plan.beat >= 0) lines[0].beat = plan.beat;
    return { lines, plan, directorModel: director?.model || null };
  })();

  const [coach, cast] = await Promise.allSettled([coachP, castP]);
  if (cast.status === "rejected") throw cast.reason;   // no replies, no turn
  let note, criticModel = null;
  if (coach.status === "fulfilled") { add(coach.value, "coach"); note = coach.value.note; criticModel = coach.value.model || null; }
  else { console.warn("scene coach failed, using pre-check only:", coach.reason?.message); note = fallbackNote(flags); }

  const usage = calls.reduce((t, c) => ({
    input_tokens: t.input_tokens + (c.usage.input_tokens || 0) + (c.usage.cache_read_input_tokens || 0) + (c.usage.cache_creation_input_tokens || 0),
    output_tokens: t.output_tokens + (c.usage.output_tokens || 0),
  }), { input_tokens: 0, output_tokens: 0 });

  return {
    addressee, flags, note, criticModel,
    issueTypes: [...new Set((note.issues || []).map((i) => i.type))],
    lines: cast.value.lines, plan: cast.value.plan, sceneDone: cast.value.plan.scene_done,
    calls, usage, model: calls.find((c) => c.step.startsWith("character"))?.model || CHARACTER_MODEL,
  };
}

// ------------------------------------------------------ hint and wrap-up
// "Help me say it" in a group: the suggestion is for the person the learner is talking to (named in the wish,
// otherwise the last speaker), so the speech level matches that person.
export async function groupHint(session, wish, picked = null) {
  const scene = sceneById.get(session.scenario_id);
  const to = castOf(scene, picked) ? picked : addresseeOf(scene, wish || "", session.messages);
  const h = await roleplayHint(session, wish, { scenario: coachScenario(scene, to), convo: transcriptOf(scene, session.messages, 10) });
  return { ...h, to };
}

export async function groupWrapUp(session, notes) {
  const scene = sceneById.get(session.scenario_id);
  return roleplayWrapUp(session, notes, {
    scenario: tableScenario(scene),
    convo: transcriptOf(scene, session.messages, 80),
    extra: `\n- This was a GROUP conversation. In goals, include one goal "Right speech level with each person" (met only if the learner used the right level with everyone they spoke to; name who in evidence). In focus, prefer slips where the learner mixed up who gets 반말 and who gets honorifics.`,
  });
}
