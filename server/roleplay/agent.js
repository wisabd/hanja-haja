// Role-play conversation coach: an orchestrator around plain Claude API calls (no agent framework).
//
// Each learner turn:
//   1. precheck      rule-based Korean checks (korean.js): 당신/너/나, 반말 endings, missing -(으)시- …
//   2. in parallel   persona  — the character's next line, in Korean, reacting with 눈치 to slips
//                    critic   — the "Culture & Nuance Note" (grammatical? socially appropriate? natural alternative);
//                               not called for a plain 네 or 감사합니다 with nothing to judge (routine.js)
//   3. level guard   the persona's line is checked against the app's TOPIK word lists; if too much of it is
//                    above the learner's level it is rewritten once (reflection step)
//   4. memory        the note and its issue types are saved per account (roleplay_turns), so later chats and
//                    the picker page can show recurring slips.
import { readFileSync } from "node:fs";
import { MODEL, callClaude, jsonOf } from "../claude.js";
import { precheck, getVocab, levelCheck } from "./korean.js";
import { isRoutine, routineNote, sinceLearner } from "./routine.js";
import { LESSON_SCENARIOS, lessonCheck, lessonKorean, withoutNames } from "../lessons/lessons.js";

export const SCENARIOS = JSON.parse(readFileSync(new URL("./scenarios.json", import.meta.url), "utf8"));
// The Beginner path's chats (s.unit set) run on the same agent, but stay off the picker and out of the weekly plan.
export const scenarioById = new Map([...SCENARIOS, ...LESSON_SCENARIOS].map((s) => [s.id, s]));

export const PERSONA_MODEL = process.env.ROLEPLAY_MODEL || MODEL;
export const CRITIC_MODEL = process.env.ROLEPLAY_CRITIC_MODEL || PERSONA_MODEL;

const SPEECH = {
  haeyo: "polite 해요체 (-아/어요)",
  haeyo_hon: "polite 해요체 with subject honorifics -(으)시- and honorific words (드시다, 계시다, 성함, 연세)",
  hapsyo: "formal 하십시오체 (-습니다/-습니까), or very careful 해요체 with honorifics and humble forms",
  banmal: "반말 (casual 해체), because both sides agreed to it",
};
export const speechLabel = (code) => SPEECH[code] || code;

const LEVEL_STYLE = {
  1: "Absolute beginner: one or two very short sentences of 2 to 5 words, in the -아/어요 or 이에요/예요 style. No past or future tense and no connectors.",
  2: "TOPIK 2: short, simple sentences; everyday TOPIK I words; common endings and connectors (-아/어요, -고, -아/어서, -(으)ㄹ까요?, -(으)세요). Avoid Sino-Korean words outside daily life.",
  3: "TOPIK 3: everyday and social vocabulary; common connectors (-는데, -(으)니까, -기 때문에, -(으)면서, -(으)ㄹ 것 같다). Short spoken turns, no rare idioms.",
  4: "TOPIK 4: natural adult speech including workplace and social-issue vocabulary; connectors such as -는 반면에, -(으)ㄹ 뿐만 아니라, -다고 하다, -는 바람에. Still spoken, not written style.",
};
export const levelStyle = (n) => LEVEL_STYLE[Math.min(4, Math.max(1, n))];

// The scenario block both prompts share, in the shape of the person's spec
export function scenarioBlock(s) {
  return JSON.stringify({
    scenario: `${s.title} (${s.title_ko})`,
    setting: s.setting,
    learner_task: s.task,
    user_role: `${s.user_role.en} (${s.user_role.ko})`,
    agent_role: `${s.agent.role_en} (${s.agent.role_ko}, age ${s.agent.age}), called ${s.agent.name}`,
    agent_is_socially_above_learner: !!s.agent.higher,
    relationship: s.relationship,
    required_speech_level: speechLabel(s.speech_level),
    forbidden_terms: (s.forbidden || []).map((f) => `${f.term}: ${f.why}`),
    target_expressions: s.targets.map((t) => `${t.ko} (${t.en})`),
    target_etiquette_skills: s.etiquette,
    character_notes: s.agent.persona,
  }, null, 2);
}

// Beginner path chats: what the learner has been taught so far, for every prompt that writes Korean for them
const taught = (s) => (s.unit ? `\n\n<taught_so_far>\n${lessonKorean(s.unit)}\n</taught_so_far>` : "");

const flagsText = (flags) => flags.length
  ? flags.map((f) => `- [${f.level}] ${f.type}: "${f.term}" — ${f.message}`).join("\n")
  : "(no rule hits)";

// ------------------------------------------------------------------ persona
const PERSONA_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "reply_en", "hard_words", "scene_done"],
  properties: {
    reply: { type: "string", description: "Your next spoken line, in Korean only" },
    reply_en: { type: "string", description: "Natural English translation of reply" },
    hard_words: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["word", "meaning"], properties: { word: { type: "string" }, meaning: { type: "string" } } },
    },
    scene_done: { type: "boolean" },
  },
};

function personaSystem(s, level, focus) {
  return `You are playing a character in a Korean conversation role-play inside 한자하자 (Let's Learn Hanja), ${s.unit ? "an app for Korean learners. This learner is an absolute beginner who has just finished a short lesson" : "an app for learners moving from TOPIK 2 to TOPIK 4"}. A separate coach gives the learner feedback; your only job is to be a believable person in the scene.

<scenario>
${scenarioBlock(s)}
</scenario>${taught(s)}

How to play:
- Stay in character the whole time as ${s.agent.name}. Speak only Korean, the way a real ${s.agent.role_en.toLowerCase()} aged ${s.agent.age} would speak to the learner in this relationship. (An elder or senior may naturally use 반말 to the learner; a clerk uses service honorifics.)
${s.unit ? `- One very short spoken turn: 1 or 2 sentences, with at most one question. Build your lines from the words, phrases and patterns in <taught_so_far>; names and numbers are fine too. Never complicate the scene. If the learner answers with one word, accept it and go on.`
    : `- One short spoken turn: 1 to 3 sentences. Ask or do one thing at a time and keep moving the scene toward the learner's task. Push back or complicate things once, as the character notes say, so the learner has to practise; let them succeed when they handle it well.`}
- Pitch your Korean for the learner: ${levelStyle(level)}
- Never correct the learner, translate, explain grammar or switch to English. If the learner writes English or something you can't follow, react as the character would: a short puzzled question, or say your last point again more simply.
- 눈치 cues: the learner's message may come with a <precheck> block of likely etiquette slips (당신 or 반말 to a superior, a missing honorific, a blunt "no", 수고하세요 to a boss). If a slip is real, react the way a real person would: a brief pause, mild surprise or a slightly cooler tone (어? …, 아… 네.), then carry on. Keep it subtle; never lecture. When the learner is polite and appropriate, be warm.
- When the learner has completed the task, or the scene has run about ${s.unit ? 5 : 10} learner turns, close the scene naturally in character and set scene_done to true. Otherwise scene_done is false.
- reply_en is a natural English translation of your reply. hard_words lists up to 3 words in your reply that ${s.unit ? "are not in <taught_so_far>" : `a TOPIK ${level} learner may not know`}, with short English meanings (empty if none).${focus ? `\n- This week the learner is practising: ${focus}. Without mentioning it, steer the scene so that they need it at least once or twice.` : ""}`;
}

function historyMessages(session) {
  const msgs = [{ role: "user", content: "(The scene begins.)" }];
  for (const m of session.messages) {
    const role = m.role === "agent" ? "assistant" : "user";
    const last = msgs[msgs.length - 1];
    if (last.role === role) last.content += "\n" + m.text;   // keep roles alternating
    else msgs.push({ role, content: m.text });
  }
  return msgs;
}

async function runPersona(s, session, learnerText, flags) {
  const messages = historyMessages(session);
  messages.push({
    role: "user",
    content: [
      { type: "text", text: learnerText },
      { type: "text", text: `<precheck>\n${flagsText(flags)}\n</precheck>` },
    ],
  });
  const res = await callClaude({
    model: PERSONA_MODEL,
    max_tokens: 3000,
    system: [{ type: "text", text: personaSystem(s, session.learner_level, session.focus), cache_control: { type: "ephemeral" } }],
    output_config: { effort: process.env.ROLEPLAY_EFFORT || "low", format: { type: "json_schema", schema: PERSONA_SCHEMA } },
    messages,
  }, { what: "roleplay persona" });
  return { out: jsonOf(res), usage: res.usage, model: res.model };
}

// ------------------------------------------------------------------- critic
const ISSUE_TYPES = ["grammar", "particle", "conjugation", "speech_level", "honorific", "humble_form", "address_term", "directness", "set_phrase", "word_choice", "spelling_spacing", "naturalness"];
const CRITIC_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["grammatical", "socially_appropriate", "severity", "issues", "natural_alternative", "alternative_en", "praise", "targets_used", "grammar_points", "nunchi"],
  properties: {
    grammatical: { type: "boolean" },
    socially_appropriate: { type: "boolean" },
    severity: { type: "string", enum: ["none", "minor", "major"] },
    issues: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["type", "quote", "explanation"],
        properties: { type: { type: "string", enum: ISSUE_TYPES }, quote: { type: "string" }, explanation: { type: "string" } },
      },
    },
    natural_alternative: { type: "string" },
    alternative_en: { type: "string" },
    praise: { type: "string" },
    targets_used: { type: "array", items: { type: "string" } },
    grammar_points: { type: "array", items: { type: "string" } },
    nunchi: { type: "integer", description: "1-5" },
  },
};

function criticSystem(s, level, recurring) {
  return `You are an expert Korean teacher and Korean etiquette (예절) coach for ${s.unit ? "absolute beginners" : "learners moving from TOPIK 2 to TOPIK 4"}. You review ONE message a learner wrote during a role-play and write a short "Culture & Nuance Note". The learner's explanation language is English.

<scenario>
${scenarioBlock(s)}
</scenario>${taught(s)}

Judge the learner's message in context: the conversation so far, who is speaking to whom (age, rank, closeness), and the required speech level. Check:
1. Grammar: particles (은/는 vs 이/가, 을/를, 에/에서), conjugation, tense, connectors, spelling and spacing (띄어쓰기).
2. Speech level: 하십시오체 / 해요체 / 반말 right for this relationship, and used consistently.
3. Subject honorifics: -(으)시-, 께서, honorific verbs and nouns (드시다, 계시다, 주무시다, 말씀, 성함, 연세, 댁) when the subject or listener is a superior or elder.
4. Humble forms towards superiors: 저/제, 드리다, 말씀드리다, 여쭤보다, 뵙다.
5. 호칭: titles (팀장님, 교수님, 선배님, 선생님, 사장님), name + 씨/님; no 당신 or 너 in polite speech.
6. Directness and face (체면, 눈치): refusals, complaints and disagreements need cushion phrases (죄송하지만, 혹시, 실례지만, -는데요, -(으)ㄹ 것 같아요, 좀 어려울 것 같아요) and ideally a positive close (다음에 꼭 …).
7. Set phrases and rituals: greetings, 잘 먹겠습니다 / 잘 먹었습니다, 수고하셨습니다 / 고생하셨습니다 vs. 수고하세요 to a superior, 실례합니다, 죄송합니다 vs. 미안해요, 먼저 들어가 보겠습니다.
8. Naturalness: would a native speaker say it this way here?

The <precheck> block lists automatic rule hits. They can be wrong: confirm the real ones and ignore the rest.
${recurring.length ? `This learner's recurring slips in earlier chats: ${recurring.join(", ")}. Mention it briefly if the same slip appears again.\n` : ""}
Rules for the note:
- Be encouraging and precise. Don't flag acceptable stylistic choices; short answers are fine if natural. If the message is fine, return no issues, severity "none", and say in praise what was good (e.g. a well-used cushion phrase).
- grammatical: false only for real grammar/spelling errors. socially_appropriate: false for register, honorific, 호칭, directness or set-phrase problems that a Korean in this situation would notice.
- issues: at most 3, most important first; quote the learner's exact words; explanation in English, one or two sentences, quoting Korean.
- natural_alternative: what a native speaker in the learner's role would say here, keeping the learner's intent, at TOPIK ${level} level and in the right speech level. Empty string if the message is already natural. alternative_en: its English meaning.
- targets_used: copy exactly the Korean part of any target expressions the learner used or closely paraphrased in this message.
- grammar_points: up to 3 grammar patterns behind the issues or the alternative, written as a grammar list writes them (e.g. "-(으)시-", "-는데요", "-(으)ㄹ 것 같다").
- nunchi: 1 to 5, how socially smooth this message was for this relationship (5 = exactly right).${s.unit ? `

This learner has only had the lessons in <taught_so_far>, so be gentle. This overrides the rules above:
- Give at most ONE issue, the one that helps most, and only if it is about something in <taught_so_far> or would really confuse or offend. Let everything else pass without a mention, including spacing, missing particles that Koreans also drop, and one-word answers.
- Explain it in one short sentence of plain English with no grammar terms beyond the ones they were taught.
- natural_alternative uses only <taught_so_far>. Always write a short, specific praise.` : ""}`;
}

function transcript(session, upto = 8) {
  const s = scenarioById.get(session.scenario_id);
  return session.messages.slice(-upto).map((m) => `${m.role === "agent" ? s.agent.name : "Learner"}: ${m.text}`).join("\n");
}

// s and convo can be passed in by the group scenes (server/scenes/swarm.js), which build their own scene and transcript
export async function runCritic(s, session, learnerText, flags, recurring, convo = transcript(session)) {
  const res = await callClaude({
    model: CRITIC_MODEL,
    max_tokens: 6000,
    system: [{ type: "text", text: criticSystem(s, session.learner_level, recurring), cache_control: { type: "ephemeral" } }],
    output_config: { effort: process.env.ROLEPLAY_CRITIC_EFFORT || "medium", format: { type: "json_schema", schema: CRITIC_SCHEMA } },
    messages: [{
      role: "user",
      content: `<conversation_so_far>\n${convo || "(none yet)"}\n</conversation_so_far>\n\n<learner_message>\n${learnerText}\n</learner_message>\n\n<precheck>\n${flagsText(flags)}\n</precheck>\n\nWrite the Culture & Nuance Note for the learner's message.`,
    }],
  }, { what: "roleplay critic" });
  const note = jsonOf(res);
  note.nunchi = Math.min(5, Math.max(1, Math.round(Number(note.nunchi) || 3)));
  return { note, usage: res.usage, model: res.model };
}

// When the critic fails, the learner still gets the rule-based hints
export function fallbackNote(flags) {
  const real = flags.filter((f) => f.level === "likely");
  return {
    fallback: true,
    grammatical: null,
    socially_appropriate: real.length ? false : null,
    severity: real.length ? "minor" : "none",
    issues: flags.slice(0, 3).map((f) => ({ type: f.type === "forbidden" ? "directness" : f.type, quote: f.term, explanation: f.message })),
    natural_alternative: "", alternative_en: "", praise: "", targets_used: [], grammar_points: [], nunchi: null,
  };
}

// ------------------------------------------------------- level guard rewrite
const REWRITE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["reply", "reply_en"],
  properties: { reply: { type: "string" }, reply_en: { type: "string" } },
};
async function rewriteForLevel(s, level, out, words) {
  const res = await callClaude({
    model: PERSONA_MODEL,
    max_tokens: 2000,
    system: `You simplify one line of Korean dialogue for a TOPIK ${level} learner. Keep the meaning, the character (${s.agent.role_en}, ${s.agent.name}), the speech level and the tone, and keep it 1 to 3 short spoken sentences. ${levelStyle(level)}${taught(s)}`,
    output_config: { effort: "low", format: { type: "json_schema", schema: REWRITE_SCHEMA } },
    messages: [{ role: "user", content: `Line: ${out.reply}\n\nThese words are probably above the learner's level; replace them with simpler everyday words or rephrase: ${words.join(", ")}` }],
  }, { what: "roleplay level rewrite" });
  return { out: jsonOf(res), usage: res.usage, model: res.model };
}

// ------------------------------------------------------------------ one turn
export async function takeTurn(session, learnerText, recurring = []) {
  const s = scenarioById.get(session.scenario_id);
  const flags = precheck(s, learnerText);
  const usage = { input_tokens: 0, output_tokens: 0 };
  const calls = [];   // every Claude call of this turn, for the cost log
  const add = (u, model, step) => { if (u) { calls.push({ step, model, usage: u }); usage.input_tokens += (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0); usage.output_tokens += u.output_tokens || 0; } };

  const heard = sinceLearner(session.messages).map((m) => m.text).join("\n");
  const routine = isRoutine(s, learnerText, flags, heard, session.messages.filter((m) => m.role === "learner"));
  const [persona, critic] = await Promise.allSettled([
    runPersona(s, session, learnerText, flags),
    routine ? { note: routineNote() } : runCritic(s, session, learnerText, flags, recurring),
  ]);
  if (persona.status === "rejected") throw persona.reason;   // no reply, no turn
  add(persona.value.usage, persona.value.model, "persona");
  let out = persona.value.out;
  let note;
  if (critic.status === "fulfilled") { add(critic.value.usage, critic.value.model, "critic"); note = critic.value.note; }
  else { console.warn("critic failed, using pre-check only:", critic.reason?.message); note = fallbackNote(flags); }

  // level guard (reflection): at most one rewrite
  const vocab = await getVocab();
  const whitelist = [s.agent.name, s.agent.role_ko, ...s.targets.map((t) => t.ko)];
  // a Beginner path chat is measured against what its lessons taught, not the whole TOPIK I list
  const measure = (text) => ({ ...levelCheck(vocab, s.unit ? withoutNames(s.unit, text) : text, session.learner_level, whitelist), ...(s.unit ? lessonCheck(s.unit, text) : {}) });
  let check = measure(out.reply);
  let rewritten = false;
  if (check.tooHard && process.env.ROLEPLAY_LEVEL_GUARD !== "off") {
    try {
      const r = await rewriteForLevel(s, session.learner_level, out, [...check.hard, ...check.unknown].slice(0, 8));
      add(r.usage, r.model, "rewrite");
      const again = measure(r.out.reply);
      if (again.coverage >= check.coverage) { out = { ...out, ...r.out }; check = again; rewritten = true; }
    } catch (e) { console.warn("level rewrite failed, keeping the original line:", e.message); }
  }

  const issueTypes = [...new Set((note.issues || []).map((i) => i.type))];
  return {
    reply: String(out.reply || "").trim(),
    reply_en: out.reply_en || "",
    hard_words: (out.hard_words || []).slice(0, 3),
    scene_done: !!out.scene_done,
    words: check.glossary,
    level: { coverage: Math.round(check.coverage * 100), rewritten },
    note, flags, issueTypes, usage, calls,
    model: persona.value.model,
    criticModel: critic.value?.model || null,
  };
}

// ---------------------------------------------------------- help me say it
const HINT_SCHEMA = {
  type: "object", additionalProperties: false, required: ["korean", "english", "tip"],
  properties: { korean: { type: "string" }, english: { type: "string" }, tip: { type: "string" } },
};
export async function hint(session, wish, { scenario = scenarioById.get(session.scenario_id), convo = null } = {}) {
  const s = scenario;
  const res = await callClaude({
    model: CRITIC_MODEL,
    max_tokens: 3000,
    system: `You help a Korean learner (TOPIK ${session.learner_level}) say what they want in a role-play. Give ONE natural Korean line they could say next, as ${s.user_role.en}, with the right speech level (${speechLabel(s.speech_level)}), 호칭 and etiquette for this relationship (${s.relationship}). Prefer the scenario's target expressions when they fit. Keep it at their level${s.unit ? ", built only from <taught_so_far>" : ""}. tip: one short English sentence on the etiquette or grammar point in your line.\n\n<scenario>\n${scenarioBlock(s)}\n</scenario>${taught(s)}`,
    output_config: { effort: "low", format: { type: "json_schema", schema: HINT_SCHEMA } },
    messages: [{ role: "user", content: `<conversation_so_far>\n${convo ?? transcript(session)}\n</conversation_so_far>\n\nWhat I want to say: ${wish || "(I don't know what to say next. Suggest a good next line.)"}` }],
  }, { what: "roleplay hint" });
  return { ...jsonOf(res), usage: res.usage, model: res.model };
}

// ------------------------------------------------------------------ wrap-up
const SUMMARY_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["summary", "goals", "strengths", "focus", "etiquette_score", "grammar_score", "intent_quiz", "next_step"],
  properties: {
    summary: { type: "string" },
    goals: { type: "array", items: { type: "object", additionalProperties: false, required: ["goal", "met", "evidence"], properties: { goal: { type: "string" }, met: { type: "boolean" }, evidence: { type: "string" } } } },
    strengths: { type: "array", items: { type: "string" } },
    focus: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["title", "explanation", "example_ko", "example_en", "grammar_point"],
        properties: { title: { type: "string" }, explanation: { type: "string" }, example_ko: { type: "string" }, example_en: { type: "string" }, grammar_point: { type: "string" } },
      },
    },
    etiquette_score: { type: "integer" },
    grammar_score: { type: "integer" },
    intent_quiz: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["dialogue", "question", "options", "answer", "why"],
        properties: {
          dialogue: { type: "string" }, question: { type: "string" },
          options: { type: "array", items: { type: "string" } },
          answer: { type: "integer", description: "1-4" }, why: { type: "string" },
        },
      },
    },
    next_step: { type: "string" },
  },
};

export async function wrapUp(session, notes, { scenario = scenarioById.get(session.scenario_id), convo = null, extra = "" } = {}) {
  const s = scenario;
  const notesText = notes.map((n, i) => `${i + 1}. "${n.learner_text}" → ${n.note ? `grammatical=${n.note.grammatical}, appropriate=${n.note.socially_appropriate}, issues: ${(n.note.issues || []).map((x) => `${x.type}: ${x.explanation}`).join(" | ") || "none"}` : "(no note)"}`).join("\n");
  const res = await callClaude({
    model: CRITIC_MODEL,
    max_tokens: 8000,
    system: `You are a warm, precise Korean teacher and etiquette coach. A learner (${s.unit ? "an absolute beginner" : `TOPIK ${session.learner_level}, aiming for TOPIK 4`}) just finished a role-play. Write their wrap-up in English, quoting Korean.

<scenario>
${scenarioBlock(s)}
</scenario>

- summary: two or three sentences on how the conversation went.
- goals: one entry for the learner task and one per target etiquette skill; met = whether the learner actually did it; evidence = a short quote or reason.
- strengths: up to 3 concrete things they did well.
- focus: up to 3 things to practise, most useful first, each with a short explanation, a model Korean sentence for this situation (example_ko/example_en), and the grammar pattern as a grammar list writes it (e.g. "-(으)시-", "-는데요"), or "" if none.
- etiquette_score and grammar_score: 1 to 5.
- intent_quiz: exactly 2 TOPIK II listening-style mini dialogues (2 to 4 short lines, Korean, 남자:/여자: speakers) built on this scenario's cultural scripts (indirect refusals, apologies, cushion phrases, honorific situations). Ask what the speaker really means or why they said it; 4 options in English, answer is 1-4, why explains the cultural cue in one sentence.
- next_step: one sentence suggesting what to practise next.${s.unit ? `

This learner is an absolute beginner who has only had the lessons below, so this overrides the list above: summary is one or two warm sentences; goals has only the learner task; at most 1 focus point, taken from the lessons; example_ko uses only taught Korean; intent_quiz is an empty array.${taught(s)}` : ""}${extra}`,
    output_config: { effort: "medium", format: { type: "json_schema", schema: SUMMARY_SCHEMA } },
    messages: [{ role: "user", content: `<conversation>\n${convo ?? transcript(session, 60)}\n</conversation>\n\n<notes_per_learner_message>\n${notesText || "(none)"}\n</notes_per_learner_message>\n\nWrite the wrap-up.` }],
  }, { what: "roleplay wrap-up" });
  const out = jsonOf(res);
  const clamp = (n) => Math.min(5, Math.max(1, Math.round(Number(n) || 3)));
  out.etiquette_score = clamp(out.etiquette_score);
  out.grammar_score = clamp(out.grammar_score);
  out.intent_quiz = (out.intent_quiz || []).filter((q) => Array.isArray(q.options) && q.options.length === 4 && q.answer >= 1 && q.answer <= 4).slice(0, 2);
  return { out, usage: res.usage, model: res.model };
}
