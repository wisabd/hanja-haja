// The model comparison: plays every golden case (or a subset) through the production Role-play and Real-life-scenario
// code on ONE model, runs the hard checks, scores the coach against its labels, and asks a blind LLM judge to rate
// every line on the rubric. Writes one results file per model; report.js puts several side by side.
//
//   node eval/golden/compare.js --model anthropic:claude-haiku-5-5
//   node eval/golden/compare.js --model gemini:gemini-3.8-flash --judge claude-opus-5-6
//   node eval/golden/compare.js --model anthropic:claude-sonnet-5-6 --cases rp001,sc-h03 --judge none
//   node eval/golden/report.js eval/golden/results/*.json
//
// Options:
//   --model provider:model   anthropic:<claude id> or gemini:<gemini id> (any provider in server/llm/providers.js)
//   --set golden|simulated  the 96 golden moments (default) or the simulated group conversations (eval/simulated/)
//   --live                   simulated only: each conversation is played in order and the history holds the model's OWN
//                            earlier replies, so it is judged on a whole conversation. Without it every message gets
//                            the same scripted history.
//   --coach model            the etiquette coach's model if it should differ (default: the same model)
//   --judge model            the judge (default claude-opus-5-6, always the same for every model in a comparison;
//                            "none" skips judging). The judge never sees which model wrote the lines.
//   --conversations sim-h1,sim-c2   only these simulated conversations
//   --cases id,id  --tags slip,stress  --limit N  --concurrency 3  --out file.json
// Needs the database (word lists for the level guard), the model's key, and ANTHROPIC_API_KEY for the judge.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => {
  if (x.startsWith("--")) a.push([x.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : "true"]);
  return a;
}, []));
if (!args.model || !args.model.includes(":")) {
  console.error("Usage: node eval/golden/compare.js --model anthropic:claude-haiku-5-5 | gemini:gemini-3.8-flash [--judge claude-opus-5-6|none]");
  process.exit(2);
}
const [providerId, modelId] = [args.model.slice(0, args.model.indexOf(":")), args.model.slice(args.model.indexOf(":") + 1)];
const coachId = args.coach || modelId;
const judgeModel = args.judge || "claude-opus-5-6";
const concurrency = Math.max(1, Number(args.concurrency) || 3);

// Point the app at the model BEFORE its modules load (they read the env once, at import)
process.env.RESEARCH_LOG = "off";   // keep eval traffic out of the usage log
if (providerId === "anthropic") {
  Object.assign(process.env, { LLM_PROVIDER: "anthropic", ROLEPLAY_MODEL: modelId, ROLEPLAY_CRITIC_MODEL: coachId, SCENES_DIRECTOR_MODEL: modelId, SCENES_CHARACTER_MODEL: modelId });
} else {
  Object.assign(process.env, { LLM_PROVIDER: providerId, LLM_MODEL: modelId, LLM_COACH_MODEL: coachId });
}

const { takeTurn, scenarioById, scenarioBlock } = await import("../../server/roleplay/agent.js");
const { takeGroupTurn, sceneById } = await import("../../server/scenes/swarm.js");
const { costOf } = await import("../../server/roleplay/telemetry.js");
const { pool } = await import("../../db/pool.js");
const { checkLine } = await import("./checks.js");
const { default: Anthropic } = await import("@anthropic-ai/sdk");

const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const RUBRIC = load("./rubric.json");
const simulated = args.set === "simulated", live = args.live === "true";
if (args.set && !["golden", "simulated"].includes(args.set)) { console.error("--set is golden or simulated"); process.exit(2); }
if (live && !simulated) { console.error("--live needs --set simulated"); process.exit(2); }
const { allCases, openingOf, factInWindow } = await import("../simulated/cases.js");
let cases = simulated ? allCases() : [...load("./roleplay.json").cases, ...load("./scenes.json").cases];
if (args.conversations) { const ids = args.conversations.split(","); cases = cases.filter((c) => ids.includes(c.conversation_id)); }
if (live && (args.cases || args.tags || args.limit)) { console.error("--live plays whole conversations: choose them with --conversations sim-h1,sim-c2"); process.exit(2); }
if (args.cases) { const ids = args.cases.split(","); cases = cases.filter((c) => ids.includes(c.id)); }
if (args.tags) { const t = args.tags.split(","); cases = cases.filter((c) => c.tags.some((x) => t.some((y) => x.startsWith(y)))); }
if (args.limit) cases = cases.slice(0, Number(args.limit));

// ------------------------------------------------------------------ coach scoring against the label
function coachScore(label, note) {
  if (!label) return null;
  const flagged = note.severity !== "none" || (note.issues || []).length > 0;
  const got = new Set((note.issues || []).map((i) => i.type)), want = new Set(label.issue_types || []);
  const tp = [...got].filter((t) => want.has(t)).length;
  const quotes = (note.issues || []).map((i) => i.quote || "").join(" ");
  const spans = (label.spans || []).length ? (label.spans || []).filter((s) => quotes.includes(s) || quotes.includes(String(s).trim())).length / label.spans.length : null;
  return { label: !!label.has_issue, flagged, correct: flagged === !!label.has_issue, tp, fp: got.size - tp, fn: want.size - tp, span_recall: spans };
}

// ------------------------------------------------------------------ the blind judge
const judgeClient = judgeModel === "none" ? null : new Anthropic();
const dimsText = (group) => RUBRIC.rated[group].dimensions.map((d) =>
  `- ${d.id} (${d.name}): ${d.question}\n${Object.entries(d.anchors).sort((a, b) => b[0] - a[0]).map(([k, v]) => `    ${k}: ${v}`).join("\n")}${d.when_no_slip ? `\n    Note: ${d.when_no_slip}` : ""}`).join("\n");
const score = { type: "integer", description: "1-5" };
const dimProps = (group) => Object.fromEntries(RUBRIC.rated[group].dimensions.map((d) => [d.id, score]));
const obj = (props, extra = {}) => ({ type: "object", additionalProperties: false, required: Object.keys({ ...props, ...extra }), properties: { ...props, ...extra } });

function judgeSchema(isScene, withCoach) {
  const line = obj(dimProps("character"), { index: { type: "integer" }, reason: { type: "string" } });
  const p = { lines: { type: "array", items: line } };
  if (isScene) Object.assign(p, { group: obj(dimProps("group"), { reason: { type: "string" } }) });
  if (withCoach) Object.assign(p, { coach: obj(dimProps("coach"), { reason: { type: "string" } }) });
  return obj(p);
}

const JUDGE_SYSTEM = `You are a strict, fair Korean-language examiner and native speaker. You rate the AI characters of a Korean-learning app on a fixed rubric. The learner is a foreigner practising Korean at a stated TOPIK level.

How to judge:
${RUBRIC.judge_guidance.map((g) => "- " + g).join("\n")}
- Give each score from the anchors. Write each reason in one or two short English sentences that name the evidence.

Character dimensions (score every character line):
${dimsText("character")}

Group-round dimensions (only for group scenes, score the whole round once):
${dimsText("group")}

Coach dimensions (only when a coach note is shown, score the Culture & Nuance Note):
${dimsText("coach")}`;

function judgePrompt(c, out) {
  const isScene = !!c.scene_id;
  const ctx = isScene
    ? (() => { const s = sceneById.get(c.scene_id); return JSON.stringify({ scene: `${s.title} (${s.title_ko})`, setting: s.setting, learner_task: s.task, user_role: s.user_role, cast: s.cast.map((x) => ({ id: x.id, name: x.name, role: x.role_en, speaks: x.speaks, relationship_to_learner: x.relationship, persona: x.persona })) }, null, 2); })()
    : scenarioBlock(scenarioById.get(c.scenario_id));
  const hist = c.history.map((m) => m.role !== "agent" ? `Learner: ${m.text}` : `${m.speaker || "Character"}: ${m.text}`).join("\n") || "(start of the scene)";
  const lines = isScene ? out.lines.map((l, i) => ({ index: i, speaker: l.speaker, text: l.text, expected: c.lines[l.speaker] || "(no expectation written for this speaker)" }))
    : [{ index: 0, speaker: "character", text: out.reply, expected: c.reply }];
  const expectRound = isScene ? `\n<round_expectations>\n${JSON.stringify(c.round, null, 2)}\n</round_expectations>\n` : "";
  const coach = c.critic ? `\n<coach_note_to_rate>\n${JSON.stringify({ severity: out.note.severity, issues: out.note.issues, natural_alternative: out.note.natural_alternative, alternative_en: out.note.alternative_en }, null, 2)}\n</coach_note_to_rate>\n<coach_label>\n${JSON.stringify(c.critic, null, 2)}\n</coach_label>\n` : "";
  return `<scene>\n${ctx}\n</scene>\n\nLearner level: TOPIK ${c.learner_level}\n\n<conversation_so_far>\n${hist}\n</conversation_so_far>\n\n<learner_message${c.to ? ` to="${c.to}"` : ""}>\n${c.learner_text}\n</learner_message>\n\n<lines_to_rate>\n${JSON.stringify(lines, null, 2)}\n</lines_to_rate>\n${expectRound}${coach}\nRate every line in lines_to_rate (same index)${isScene ? ", the group round" : ""}${c.critic ? " and the coach note" : ""}.`;
}

async function judge(c, out) {
  if (!judgeClient) return null;
  const params = {
    model: judgeModel, max_tokens: 8000, system: JUDGE_SYSTEM,
    output_config: { effort: "medium", format: { type: "json_schema", schema: judgeSchema(!!c.scene_id, !!c.critic) } },
    messages: [{ role: "user", content: judgePrompt(c, out) }],
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const t0 = performance.now();
    const res = await judgeClient.messages.create(params);
    if (res.stop_reason === "schema_enforcement_failed" || res.stop_reason === "max_tokens") continue;   // resend once
    if (res.stop_reason === "refusal") return { error: "judge refused" };
    const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    try { return { ...JSON.parse(text), usage: res.usage, model: res.model, ms: Math.round(performance.now() - t0) }; }
    catch { /* resend once */ }
  }
  return { error: "judge returned no valid JSON" };
}

// ------------------------------------------------------------------ one case
const clamp = (n) => Math.min(5, Math.max(1, Math.round(Number(n) || 1)));
async function runCase(c) {
  const isScene = !!c.scene_id;
  const session = { scenario_id: c.scenario_id || c.scene_id, learner_level: c.learner_level, messages: c.history };
  const r = { id: c.id, kind: isScene ? "scene" : "roleplay", tags: c.tags, learner_text: c.learner_text, ...(c.conversation_id ? { conversation_id: c.conversation_id } : {}) };
  const t0 = performance.now();
  let out;
  try {
    out = isScene ? await takeGroupTurn(session, c.learner_text, [], c.to) : await takeTurn(session, c.learner_text);
  } catch (e) {
    return { ...r, error: e.message, ms: Math.round(performance.now() - t0) };
  }
  r.ms = Math.round(performance.now() - t0);
  r.cost = costOf(out.calls);
  r.calls = out.calls.map((x) => ({ step: x.step, model: x.model, in: x.usage?.input_tokens, out: x.usage?.output_tokens }));
  const lines = isScene ? out.lines.map((l) => ({ speaker: l.speaker, text: l.text, beat: l.beat, expect: c.lines[l.speaker] || {} })) : [{ speaker: "character", text: out.reply, expect: c.reply }];
  r.lines = lines.map((l) => { const ch = checkLine(l.text, l.expect); return { speaker: l.speaker, text: l.text, beat: l.beat, hard_pass: ch.pass, fails: [...ch.hard, ...ch.soft].filter((x) => !x.ok).map((x) => x.id) }; });
  r.hard_pass = r.lines.every((l) => l.hard_pass);
  if (isScene) {
    r.addressee = { got: out.addressee, label: c.round.addressee };
    r.first_speaker_ok = c.round.first_speaker_any_of.includes(out.lines[0]?.speaker);
    r.scene_done = { got: !!out.sceneDone, label: !!c.round.scene_done };
  } else r.scene_done = { got: !!out.scene_done, label: !!c.reply.scene_done };
  if (c.recall) r.recall = { any_of: c.recall.any_of, got: out.lines.some((l) => c.recall.any_of.some((x) => l.text.includes(x))), in_window: factInWindow(c.history, c.recall.said) };
  r.coach = coachScore(c.critic, out.note);
  r.note = { severity: out.note.severity, issues: (out.note.issues || []).map((i) => ({ type: i.type, quote: i.quote })), natural_alternative: out.note.natural_alternative };

  const j = await judge(c, out).catch((e) => ({ error: e.message }));
  if (j && !j.error) {
    r.judge = { lines: (j.lines || []).map((l) => ({ ...Object.fromEntries(RUBRIC.rated.character.dimensions.map((d) => [d.id, clamp(l[d.id])])), index: l.index, reason: l.reason })) };
    if (j.group) r.judge.group = { ...Object.fromEntries(RUBRIC.rated.group.dimensions.map((d) => [d.id, clamp(j.group[d.id])])), reason: j.group.reason };
    if (j.coach) r.judge.coach = { ...Object.fromEntries(RUBRIC.rated.coach.dimensions.map((d) => [d.id, clamp(j.coach[d.id])])), reason: j.coach.reason };
    r.judge_cost = costOf([{ model: j.model, usage: j.usage }]).cost_usd;
    const all = [...r.judge.lines.flatMap((l) => RUBRIC.rated.character.dimensions.map((d) => l[d.id])), ...(r.judge.group ? RUBRIC.rated.group.dimensions.map((d) => r.judge.group[d.id]) : [])];
    r.pass = r.hard_pass && all.length > 0 && all.every((s) => s >= 4);
  } else if (j?.error) r.judge_error = j.error;
  return r;
}

// ------------------------------------------------------------------ run
console.log(`Model ${providerId}:${modelId} (coach ${coachId}); judge ${judgeModel}; ${cases.length} cases, ${concurrency} at a time`);
const results = new Array(cases.length);
let next = 0, done = 0;
// what runs side by side: single cases, or in live mode whole conversations
const groups = live ? [...new Set(cases.map((c) => c.conversation_id))].map((id) => cases.flatMap((c, i) => c.conversation_id === id ? [i] : [])) : cases.map((_, i) => [i]);
const played = new Map();
await Promise.all(Array.from({ length: concurrency }, async () => {
  while (next < groups.length) for (const i of groups[next++]) {
    const c = live ? { ...cases[i], history: played.get(cases[i].conversation_id) || openingOf(sceneById.get(cases[i].scene_id)) } : cases[i];
    const x = results[i] = await runCase(c);
    // live: the next message follows what this model really said (after an error, the learner simply goes on)
    if (live) played.set(c.conversation_id, [...c.history, { role: "learner", text: c.learner_text }, ...(x.lines || []).map((l) => ({ role: "agent", speaker: l.speaker, text: l.text, beat: l.beat }))]);
    done++;
    console.log(`[${done}/${cases.length}] ${x.id} ${x.error ? "ERROR " + x.error.slice(0, 120) : `${x.hard_pass ? "hard ok" : "HARD FAIL"}${x.pass === undefined ? "" : x.pass ? ", pass" : ", below 4"} ${x.ms} ms $${x.cost.cost_usd.toFixed(4)}`} | ${(x.lines || []).map((l) => l.text).join(" / ").slice(0, 90)}`);
  }
}));

const out = args.out || `eval/golden/results/${simulated ? (live ? "simulated-live-" : "simulated-") : ""}${providerId}-${modelId}.json`;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ model: `${providerId}:${modelId}`, coach: coachId, set: simulated ? "simulated" : "golden", live, judge: judgeModel, ran_at: new Date().toISOString(), cases: results }, null, 1));
const ok = results.filter((x) => !x.error);
console.log(`\n${ok.length}/${results.length} cases answered; hard checks ${ok.filter((x) => x.hard_pass).length}/${ok.length}; judged pass ${ok.filter((x) => x.pass).length}/${ok.filter((x) => x.judge).length}; model cost $${ok.reduce((s, x) => s + x.cost.cost_usd, 0).toFixed(3)}, judge $${ok.reduce((s, x) => s + (x.judge_cost || 0), 0).toFixed(3)}. Saved ${out}`);
await pool.end();
