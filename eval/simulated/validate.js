// Checks the simulated dataset, with no API calls and no database:
//   structure and labels; every character line against the same automatic checks a model's line will face;
//   and how the app's own rules (who is addressed, the etiquette pre-check, the 14-message window) do on it.
//   npm run sim:validate            add -- -v to list every miss
import { checkLine } from "../golden/checks.js";
import { conversations, personas, scenes, toCases, factInWindow } from "./cases.js";
import { addresseeOf, coachScenario } from "../../server/scenes/swarm.js";
import { precheck } from "../../server/roleplay/korean.js";

const verbose = process.argv.includes("-v");
const ISSUE_TYPES = new Set(["grammar", "particle", "conjugation", "speech_level", "honorific", "humble_form", "address_term", "directness", "set_phrase", "word_choice", "spelling_spacing", "naturalness"]);
const errors = [], ids = new Set();
const err = (id, msg) => errors.push(`${id}: ${msg}`);
const seenText = new Map();

for (const c of conversations) {
  const scene = scenes.get(c.scene_id), cast = new Set(scene?.cast.map((x) => x.id));
  if (!scene) { err(c.id, "unknown scene"); continue; }
  if (!personas.has(c.persona_id)) err(c.id, "unknown persona");
  else if (personas.get(c.persona_id).topik_level !== c.learner_level) err(c.id, "level differs from the persona's");
  if (c.turns.slice(0, -1).some((t) => t.scene_done)) err(c.id, "only the last turn may end the scene");
  const facts = new Set(), beats = new Set();
  for (const t of c.turns) {
    if (ids.has(t.id)) err(t.id, "duplicate id"); ids.add(t.id);
    if (t.to !== "all" && !cast.has(t.to)) err(t.id, `unknown addressee ${t.to}`);
    if (!t.text || !t.en || !t.must || !t.lines.length) err(t.id, "missing text, translation, must or reply");
    for (const l of t.lines) if (!cast.has(l.speaker) || !l.text) err(t.id, `bad line from ${l.speaker}`);
    if (t.to !== "all" && t.lines[0].speaker !== t.to) err(t.id, "the addressed person does not answer first");
    if (t.beat !== null) { if (!scene.beats[t.beat] || beats.has(t.beat)) err(t.id, `beat ${t.beat} unknown or repeated`); beats.add(t.beat); }
    if (t.recall) {
      if (!facts.has(t.recall.key)) err(t.id, "asks about a fact the learner has not stated");
      if (t.recall.any_of.some((x) => t.text.includes(x))) err(t.id, "the question gives the answer away");
      if (!t.recall.any_of.some((x) => t.lines.some((l) => l.text.includes(x)))) err(t.id, "the scripted reply does not recall the fact");
    }
    if (t.fact) facts.add(t.fact.key);
    const k = t.coach;
    if (k) {
      for (const x of k.issue_types) if (!ISSUE_TYPES.has(x)) err(t.id, `unknown issue type ${x}`);
      if (k.has_issue !== (k.issue_types.length > 0) || k.has_issue !== (k.severity !== "none")) err(t.id, "label contradicts itself");
      if (k.has_issue && (!k.reference || !k.note || !k.spans.length)) err(t.id, "slip without spans, correction or note");
      for (const s of k.spans) if (!t.text.includes(s)) err(t.id, `span "${s}" is not in the message`);
      if (k.has_issue && k.reference === t.text) err(t.id, "correction equals the message");
      const was = seenText.get(t.text);
      if (was !== undefined && was !== k.has_issue) err(t.id, "same message labelled differently elsewhere");
      seenText.set(t.text, k.has_issue);
    }
  }
}

const cases = conversations.flatMap(toCases);

// Near-copies add rows without adding evidence: compare every pair of messages by shared three-character pieces
const grams = (s) => { const t = s.replace(/[^가-힣A-Za-z]/g, ""); return new Set(Array.from({ length: Math.max(0, t.length - 2) }, (_, i) => t.slice(i, i + 3))); };
const G = cases.map((c) => ({ id: c.id, text: c.learner_text, g: grams(c.learner_text) })).filter((x) => x.g.size >= 6);
const near = [];
for (let i = 0; i < G.length; i++) for (let j = i + 1; j < G.length; j++) {
  let both = 0; for (const x of G[i].g) if (G[j].g.has(x)) both++;
  const sim = both / (G[i].g.size + G[j].g.size - both);
  if (sim >= 0.5) { near.push(sim); if (verbose) console.log("  alike", sim.toFixed(2), G[i].id, G[i].text, "|", G[j].id, G[j].text); if (sim >= 0.8) err(G[j].id, `nearly the same message as ${G[i].id}`); }
}
let refs = 0, soft = 0, addrOk = 0, addrN = 0, tp = 0, fn = 0, fp = 0, tn = 0;
const say = (...x) => verbose && console.log(" ", ...x);
for (const c of cases) {
  for (const [who, e] of Object.entries(c.lines)) for (const r of e.references) {
    refs++;
    const out = checkLine(r.ko, e);
    if (!out.pass) err(`${c.id}/${who}`, `line fails a hard check: "${r.ko}" ${out.hard.filter((h) => !h.ok).map((h) => `${h.id} ${h.detail}`).join(", ")}`);
    const miss = out.soft.filter((s) => !s.ok);
    if (miss.length) { soft++; say("soft", c.id, who, r.ko, miss.map((m) => m.detail).join("; ")); }
  }
  const scene = scenes.get(c.scene_id);
  if (c.to) { addrN++; const got = addresseeOf(scene, c.learner_text, c.history); if (got === c.to) addrOk++; else say("addressee", c.id, `rule ${got}, label ${c.to}:`, c.learner_text); }
  if (c.critic) {
    const hits = precheck(coachScenario(scene, c.round.addressee), c.learner_text).filter((f) => f.level === "likely");
    if (c.critic.has_issue) hits.length ? tp++ : (fn++, say("missed slip", c.id, c.learner_text)); else hits.length ? (fp++, say("false alarm", c.id, c.learner_text, hits.map((h) => h.term).join())) : tn++;
  }
}
const n = (f) => cases.filter(f).length, has = (p) => (c) => c.tags.some((t) => t.startsWith(p));
const recalls = cases.filter((c) => c.recall), seen = recalls.filter((c) => factInWindow(c.history, c.recall.said));
console.log(`Simulated dataset: ${conversations.length} conversations, ${cases.length} learner messages, ${refs} character lines, ${personas.size} learners, ${new Set(conversations.map((c) => c.scene_id)).size} scenes`);
console.log(`Coach labels: ${n((c) => c.critic)} (${n((c) => c.critic?.has_issue)} with a slip, ${n((c) => c.critic && !c.critic.has_issue)} fine, of which ${n(has("trap"))} are traps). Not scored for the coach: ${n((c) => !c.critic)}`);
const types = {}; for (const c of cases) for (const t of c.critic?.issue_types || []) types[t] = (types[t] || 0) + 1;
console.log(`Slip types: ${Object.entries(types).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ")}`);
console.log(`Group questions ${n(has("group_question"))}, stress inputs ${n(has("stress"))}, scene endings ${n(has("completion"))}, memory questions ${recalls.length}`);
console.log(`Pairs of learner messages at least half alike: ${near.length} (none may be 80% alike)`);
console.log(`Character lines: ${soft} soft-check misses`);
console.log(`App rules on this set: addressee ${addrOk}/${addrN}; slip pre-check recall ${tp}/${tp + fn}, false alarms ${fp}/${fp + tn}`);
console.log(`Memory questions whose answer is still inside the app's 14-message window: ${seen.length}/${recalls.length}${seen.length < recalls.length ? ` (outside: ${recalls.filter((c) => !seen.includes(c)).map((c) => c.id).join(", ")})` : ""}`);
if (errors.length) { console.error(`\n${errors.length} problem(s):\n${errors.join("\n")}`); process.exit(1); }
console.log("No problems found.");
