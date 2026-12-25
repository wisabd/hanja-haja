// Checks the golden dataset itself, with no API calls:
//   - every case points at a real scenario / scene and real cast members, and its labels use the known vocabularies
//   - every reference line passes the same automatic checks a model's line will face (checks.js), so the
//     hard checks are proven not to fail good answers
//   - how the app's own rules do on it today: the addressee picker (scenes) and the rule pre-check (coach labels)
//
//   npm run golden:validate            summary
//   npm run golden:validate -- -v      also list every reference line that misses a soft check
import { readFileSync } from "node:fs";
import { checkLine } from "./checks.js";

const verbose = process.argv.includes("-v");
const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const rp = load("./roleplay.json").cases;
const sc = load("./scenes.json").cases;
const scenarios = new Map(load("../../server/roleplay/scenarios.json").map((s) => [s.id, s]));
const scenes = new Map(load("../../server/scenes/scenarios.json").map((s) => [s.id, s]));

const ISSUE_TYPES = new Set(["grammar", "particle", "conjugation", "speech_level", "honorific", "humble_form", "address_term", "directness", "set_phrase", "word_choice", "spelling_spacing", "naturalness"]);
const REGISTERS = new Set(["hapsyo", "haeyo", "banmal"]);
const errors = [];
const err = (id, msg) => errors.push(`${id}: ${msg}`);

function checkCritic(id, c, learnerText) {
  if (c === null) return;   // stress inputs (English, gibberish) are not scored for the coach
  for (const k of ["has_issue", "grammatical", "socially_appropriate", "severity", "issue_types", "spans", "reference", "note"]) if (!(k in c)) err(id, `critic.${k} missing`);
  for (const t of c.issue_types || []) if (!ISSUE_TYPES.has(t)) err(id, `unknown issue type ${t}`);
  if (c.has_issue !== (c.issue_types.length > 0)) err(id, "has_issue disagrees with issue_types");
  if (c.has_issue !== (c.severity !== "none")) err(id, "has_issue disagrees with severity");
  if (c.has_issue && !c.reference) err(id, "a flagged message needs a reference correction");
  for (const s of c.spans || []) if (!learnerText.includes(s)) err(id, `span "${s}" is not in the learner text`);
}

function checkExpect(id, e) {
  if (!e.registers?.length || e.registers.some((r) => !REGISTERS.has(r))) err(id, "bad registers");
  if (!e.must?.length) err(id, "no must");
  if (!e.references?.length) err(id, "no reference line");
}

const refStats = { lines: 0, hardFail: 0, softMiss: 0 };
function runRefs(id, e) {
  for (const r of e.references) {
    refStats.lines++;
    const out = checkLine(r.ko, e);
    if (!out.pass) { refStats.hardFail++; err(id, `reference fails a hard check: "${r.ko}" ${out.hard.filter((h) => !h.ok).map((h) => `${h.id} (${h.detail})`).join(", ")}`); }
    const miss = out.soft.filter((s) => !s.ok);
    if (miss.length) { refStats.softMiss++; if (verbose) console.log(`  soft  ${id}: "${r.ko}" ${miss.map((m) => `${m.id}: ${m.detail}`).join("; ")}`); }
  }
}

// ---------------------------------------------------------------- role-play
const ids = new Set();
for (const c of rp) {
  if (ids.has(c.id)) err(c.id, "duplicate id"); ids.add(c.id);
  if (!scenarios.has(c.scenario_id)) { err(c.id, `unknown scenario ${c.scenario_id}`); continue; }
  checkCritic(c.id, c.critic, c.learner_text);
  checkExpect(c.id, c.reply);
  if (c.critic && c.reply.react_to_slip && c.critic.socially_appropriate) err(c.id, "react_to_slip but the message is socially fine");
  runRefs(c.id, c.reply);
}

// ------------------------------------------------------------------- scenes
for (const c of sc) {
  if (ids.has(c.id)) err(c.id, "duplicate id"); ids.add(c.id);
  const scene = scenes.get(c.scene_id);
  if (!scene) { err(c.id, `unknown scene ${c.scene_id}`); continue; }
  const cast = new Set(scene.cast.map((x) => x.id));
  for (const h of c.history) if (h.role === "agent" && !cast.has(h.speaker)) err(c.id, `unknown speaker ${h.speaker}`);
  for (const k of [c.round.addressee, ...c.round.first_speaker_any_of, ...c.round.should_not_speak_first, ...Object.keys(c.lines)]) if (!cast.has(k)) err(c.id, `unknown cast id ${k}`);
  if (!c.lines[c.round.addressee]) err(c.id, "no expectations for the addressee's line");
  checkCritic(c.id, c.critic, c.learner_text);
  for (const [cid, e] of Object.entries(c.lines)) { checkExpect(`${c.id}/${cid}`, e); runRefs(`${c.id}/${cid}`, e); }
}

// ------------------------------------------------- the app's rules, for info
let rulesReport = "";
try {
  const { addresseeOf, coachScenario } = await import("../../server/scenes/swarm.js");
  const { precheck } = await import("../../server/roleplay/korean.js");
  let hit = 0;
  const misses = [];
  for (const c of sc) {
    const got = c.to || addresseeOf(scenes.get(c.scene_id), c.learner_text, c.history);
    if (got === c.round.addressee) hit++; else misses.push(`${c.id} (rule: ${got}, gold: ${c.round.addressee})`);
  }
  rulesReport += `Addressee rule (server/scenes/swarm.js) matches the label on ${hit}/${sc.length} scene cases.${misses.length ? " Misses: " + misses.join(", ") : ""}\n`;
  let tp = 0, fn = 0, fp = 0, tn = 0;
  const all = [
    ...rp.filter((c) => c.critic).map((c) => ({ s: scenarios.get(c.scenario_id), c })),
    ...sc.filter((c) => c.critic).map((c) => ({ s: coachScenario(scenes.get(c.scene_id), c.round.addressee), c })),
  ];
  for (const { s, c } of all) {
    const flagged = precheck(s, c.learner_text).some((f) => f.level === "likely");
    if (c.critic.has_issue) flagged ? tp++ : fn++; else flagged ? fp++ : tn++;
  }
  rulesReport += `Rule pre-check on the ${all.length} coach labels: recall ${(tp / (tp + fn) * 100).toFixed(0)}% (${tp}/${tp + fn} problems caught), false alarms ${(fp / (fp + tn) * 100).toFixed(0)}% (${fp}/${fp + tn} fine messages flagged).\n`;
} catch (e) {
  rulesReport = `(Skipped the app-rule comparison: ${e.message}. Run npm install first.)\n`;
}

// ----------------------------------------------------------------- summary
const count = (arr, f) => arr.reduce((m, x) => { for (const k of [].concat(f(x))) m[k] = (m[k] || 0) + 1; return m; }, {});
const tagGroups = count([...rp, ...sc], (c) => c.tags.map((t) => t.split(":")[0]));
const status = count([...rp, ...sc], (c) => c.review.status);
const critic = [...rp, ...sc].filter((c) => c.critic);
console.log(`Golden dataset: ${rp.length} role-play cases (${new Set(rp.map((c) => c.scenario_id)).size}/${scenarios.size} scenarios), ${sc.length} group-scene cases (${new Set(sc.map((c) => c.scene_id)).size}/${scenes.size} scenes)`);
console.log(`Coach labels: ${critic.length} (${critic.filter((c) => c.critic.has_issue).length} with a problem, ${critic.filter((c) => !c.critic.has_issue).length} fine)`);
console.log(`Tags: ${Object.entries(tagGroups).map(([k, v]) => `${k} ${v}`).join(", ")}`);
console.log(`Review status: ${Object.entries(status).map(([k, v]) => `${k} ${v}`).join(", ")}`);
console.log(`Reference lines: ${refStats.lines}, hard-check failures ${refStats.hardFail}, soft-check misses ${refStats.softMiss}${refStats.softMiss && !verbose ? " (-v to list)" : ""}`);
process.stdout.write(rulesReport);
if (errors.length) { console.error(`\n${errors.length} problem(s):\n` + errors.map((e) => "  " + e).join("\n")); process.exit(1); }
console.log("OK");
