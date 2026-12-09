// Offline evaluation of the role-play critic (the "Culture & Nuance Note").
//
// Runs every case in cases.json through:
//   rules   the deterministic pre-check alone (korean.js), i.e. what learners get when the critic call fails
//   <model> the real critic prompt and schema from server/roleplay/agent.js, once per model
// and scores each against the reference labels: error detection, grammatical / socially-appropriate
// agreement, issue categories, whether the problem words were quoted, and (with an LLM judge) whether
// the suggested correction is acceptable. Cost and latency come from the API's usage numbers.
//
//   npm run eval:critic                                     Haiku 5.5 vs Sonnet 5.5, Opus 5.5 as judge
//   npm run eval:critic -- --models claude-haiku-5-5 --judge off --limit 10
//   npm run eval:critic -- --approved-only                  only cases a Korean expert has approved
//
// Needs ANTHROPIC_API_KEY (or `ant auth login`). With ANTHROPIC_BASE_URL pointing at tools/mock-claude.js it
// runs for free, but the model numbers are then fake (the report says so); only the rules row is real.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { runCritic, fallbackNote, scenarioById, speechLabel } from "../../server/roleplay/agent.js";
import { precheck } from "../../server/roleplay/korean.js";
import { callClaude, jsonOf } from "../../server/claude.js";
import { costOf } from "../../server/roleplay/telemetry.js";
import { pool } from "../../db/pool.js";

const HERE = new URL(".", import.meta.url);

// ------------------------------------------------------------------ options
const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i < 0 ? dflt : (argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : true); };
const MODELS = String(opt("models", "claude-haiku-5-5,claude-sonnet-5-5")).split(",").map((s) => s.trim()).filter(Boolean);
const JUDGE = opt("judge", "claude-opus-5-5");
const LIMIT = Number(opt("limit", 0)) || Infinity;
const IDS = opt("ids", null) ? String(opt("ids")).split(",") : null;
const CONCURRENCY = Number(opt("concurrency", 4)) || 4;
const APPROVED_ONLY = !!opt("approved-only", false);
const MOCK = /localhost|127\.0\.0\.1/.test(process.env.ANTHROPIC_BASE_URL || "");
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const OUT = new URL(String(opt("out", `results/${MOCK ? "mock-" : ""}${stamp}`)) + "/", HERE);

// --------------------------------------------------------------- the cases
const { cases: ALL } = JSON.parse(readFileSync(new URL("cases.json", HERE), "utf8"));
const CASES = ALL
  .filter((c) => c.review?.status !== "removed")
  .filter((c) => !IDS || IDS.includes(c.id))
  .filter((c) => !APPROVED_ONLY || ["approved", "fixed"].includes(c.review?.status))
  .slice(0, LIMIT);
if (!CASES.length) { console.error("No cases selected."); process.exit(1); }

// Issue types grouped into the categories we score (fine-grained types are too easy to disagree on)
const CATEGORY = {
  grammar: "grammar", particle: "grammar", conjugation: "grammar", spelling_spacing: "grammar",
  speech_level: "speech_level",
  honorific: "honorific", humble_form: "honorific",
  address_term: "address_term",
  directness: "politeness", set_phrase: "politeness", forbidden: "politeness",
  word_choice: "naturalness", naturalness: "naturalness", code_switching: "naturalness",
};
const CATS = ["grammar", "speech_level", "honorific", "address_term", "politeness", "naturalness"];
const catsOf = (types) => [...new Set(types.map((t) => CATEGORY[t] || "naturalness"))];
const squash = (s) => String(s || "").replace(/[\s.,!?~'"“”‘’…]/g, "");

const sessionFor = (c) => ({ scenario_id: c.scenario_id, learner_level: c.learner_level, messages: c.context });

// ------------------------------------------------------------- predictions
function normalise(note, flags) {
  const issues = note.issues || [];
  return {
    flagged: issues.length > 0 || (note.severity && note.severity !== "none") || note.grammatical === false || note.socially_appropriate === false,
    grammatical: note.grammatical !== false,
    socially_appropriate: note.socially_appropriate !== false,
    severity: note.severity || "none",
    categories: catsOf(issues.map((i) => i.type)),
    quotes: issues.map((i) => i.quote),
    alternative: note.natural_alternative || "",
    note, flags,
  };
}

async function predictRules(c) {
  const s = scenarioById.get(c.scenario_id);
  const t0 = performance.now();
  const flags = precheck(s, c.learner_text).filter((f) => f.level === "likely");   // "info" hints are never shown as errors
  const note = fallbackNote(flags);
  return { ...normalise(note, flags), latency_ms: performance.now() - t0, cost_usd: 0, input_tokens: 0, output_tokens: 0 };
}

async function predictModel(c, model) {
  const s = scenarioById.get(c.scenario_id);
  const flags = precheck(s, c.learner_text);
  const t0 = performance.now();
  const r = await runCritic(s, sessionFor(c), c.learner_text, flags, [], { model });
  const latency = performance.now() - t0;
  const cost = costOf([{ model: r.model || model, usage: r.usage }]);
  return { ...normalise(r.note, flags), latency_ms: latency, cost_usd: cost.cost_usd, input_tokens: cost.input_tokens + cost.cache_read_tokens + cost.cache_write_tokens, output_tokens: cost.output_tokens, served_by: r.model };
}

// ------------------------------------------------------------ LLM-as-judge
const JUDGE_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["fixes_errors", "keeps_meaning", "right_register", "introduces_errors", "naturalness", "verdict", "reason"],
  properties: {
    fixes_errors: { type: "boolean" }, keeps_meaning: { type: "boolean" }, right_register: { type: "boolean" },
    introduces_errors: { type: "boolean" }, naturalness: { type: "integer", description: "1-5" },
    verdict: { type: "string", enum: ["acceptable", "unacceptable"] }, reason: { type: "string" },
  },
};
async function judgeCorrection(c, alternative) {
  const s = scenarioById.get(c.scenario_id);
  const res = await callClaude({
    model: JUDGE,
    max_tokens: 4000,
    system: `You are a strict, fair Korean language examiner. You grade ONE suggested correction of a learner's message in a role-play. The reference correction from a teacher is one good answer, not the only one: accept any correction a native-speaking teacher would accept.

acceptable = it fixes every real problem listed in the reference notes, keeps the learner's intent, uses the right speech level and honorifics for this relationship, adds no new errors, and sounds natural (naturalness 4 or 5). Otherwise unacceptable.`,
    output_config: { effort: "medium", format: { type: "json_schema", schema: JUDGE_SCHEMA } },
    messages: [{ role: "user", content: `<situation>
${s.title} (${s.title_ko}). The learner is ${s.user_role.en} (${s.user_role.ko}) speaking to ${s.agent.role_en} (${s.agent.role_ko}). Relationship: ${s.relationship}. Required speech level: ${speechLabel(s.speech_level)}.
</situation>
<previous_line>${c.context.at(-1)?.text || ""}</previous_line>
<learner_message>${c.learner_text}</learner_message>
<reference_problems>${c.gold.issue_types.join(", ")}: ${c.gold.note}</reference_problems>
<reference_correction>${c.gold.reference}</reference_correction>
<suggested_correction>${alternative}</suggested_correction>

Grade the suggested correction.` }],
  }, { what: "eval judge" });
  const out = jsonOf(res);
  return { ...out, acceptable: out.verdict === "acceptable", cost_usd: costOf([{ model: res.model || JUDGE, usage: res.usage }]).cost_usd };
}

// ------------------------------------------------------------------ scoring
const mean = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const pct = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const f1 = (p, r) => (p + r ? (2 * p * r) / (p + r) : 0);

function score(rows) {
  const ok = rows.filter((r) => !r.error);
  const d = { tp: 0, fp: 0, fn: 0, tn: 0 };
  for (const r of ok) d[r.gold.has_issue ? (r.pred.flagged ? "tp" : "fn") : (r.pred.flagged ? "fp" : "tn")]++;
  const precision = d.tp + d.fp ? d.tp / (d.tp + d.fp) : 0, recall = d.tp + d.fn ? d.tp / (d.tp + d.fn) : 0;

  let ctp = 0, cfp = 0, cfn = 0;
  const perCat = Object.fromEntries(CATS.map((k) => [k, { gold: 0, found: 0, predicted: 0 }]));
  for (const r of ok) {
    const g = new Set(catsOf(r.gold.issue_types)), p = new Set(r.pred.categories);
    for (const k of p) { if (g.has(k)) ctp++; else cfp++; if (perCat[k]) perCat[k].predicted++; }
    for (const k of g) { if (!p.has(k)) cfn++; perCat[k].gold++; if (p.has(k)) perCat[k].found++; }
  }
  const cp = ctp + cfp ? ctp / (ctp + cfp) : 0, cr = ctp + cfn ? ctp / (ctp + cfn) : 0;

  const spans = ok.filter((r) => r.gold.has_issue).flatMap((r) => r.gold.spans.map((sp) =>
    r.pred.quotes.some((q) => { const a = squash(q), b = squash(sp); return a && b && (a.includes(b) || b.includes(a)); })));

  const issueRows = ok.filter((r) => r.gold.has_issue);
  const judged = issueRows.filter((r) => r.judge);

  return {
    n: rows.length, errors: rows.length - ok.length,
    detection: { ...d, accuracy: (d.tp + d.tn) / (ok.length || 1), precision, recall, f1: f1(precision, recall), false_alarm_rate: d.fp + d.tn ? d.fp / (d.fp + d.tn) : 0 },
    grammatical_agreement: mean(ok.map((r) => +(r.pred.grammatical === r.gold.grammatical))),
    social_agreement: mean(ok.map((r) => +(r.pred.socially_appropriate === r.gold.socially_appropriate))),
    severity_agreement: mean(ok.map((r) => +(r.pred.severity === r.gold.severity))),
    categories: { precision: cp, recall: cr, f1: f1(cp, cr), per_category: perCat },
    span_hit_rate: mean(spans.map(Number)),
    correction: judged.length ? { judged: judged.length, acceptable_rate: mean(judged.map((r) => +r.judge.acceptable)), naturalness: mean(judged.map((r) => r.judge.naturalness)) } : null,
    cost: { total_usd: ok.reduce((a, r) => a + r.pred.cost_usd, 0), per_message_usd: mean(ok.map((r) => r.pred.cost_usd)), per_1000_messages_usd: 1000 * (mean(ok.map((r) => r.pred.cost_usd)) || 0), input_tokens: mean(ok.map((r) => r.pred.input_tokens)), output_tokens: mean(ok.map((r) => r.pred.output_tokens)) },
    latency_ms: { mean: mean(ok.map((r) => r.pred.latency_ms)), p50: pct(ok.map((r) => r.pred.latency_ms), 0.5), p95: pct(ok.map((r) => r.pred.latency_ms), 0.95) },
  };
}

// 95% bootstrap interval of a statistic over cases (seeded, so reruns give the same interval)
function rng(seed) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
function bootstrap(rows, stat, B = 1000) {
  const rand = rng(42), vals = [];
  for (let b = 0; b < B; b++) vals.push(stat(rows.map(() => rows[Math.floor(rand() * rows.length)])));
  vals.sort((a, b) => a - b);
  return [vals[Math.floor(0.025 * B)], vals[Math.floor(0.975 * B)]];
}
// paired: resample case ids, compare two systems on the same cases
function pairedDiff(a, b, stat, B = 1000) {
  const rand = rng(7), n = a.length, vals = [];
  for (let k = 0; k < B; k++) { const idx = Array.from({ length: n }, () => Math.floor(rand() * n)); vals.push(stat(idx.map((i) => b[i])) - stat(idx.map((i) => a[i]))); }
  vals.sort((x, y) => x - y);
  return { diff: stat(b) - stat(a), ci: [vals[Math.floor(0.025 * B)], vals[Math.floor(0.975 * B)]] };
}
const accOf = (rs) => mean(rs.filter((r) => !r.error).map((r) => +(r.pred.flagged === r.gold.has_issue))) || 0;
const f1Of = (rs) => score(rs).detection.f1;
const catF1Of = (rs) => score(rs).categories.f1;
const accOkOf = (rs) => { const j = rs.filter((r) => r.judge); return j.length ? mean(j.map((r) => +r.judge.acceptable)) : 0; };

// -------------------------------------------------------------------- run
async function pMap(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

const systems = ["rules", ...MODELS];
const results = {};
mkdirSync(OUT, { recursive: true });
console.log(`${CASES.length} cases (${CASES.filter((c) => c.review?.status === "approved" || c.review?.status === "fixed").length} expert-approved) · systems: ${systems.join(", ")} · judge: ${JUDGE}${MOCK ? " · MOCK API" : ""}`);

for (const sys of systems) {
  let done = 0;
  results[sys] = await pMap(CASES, sys === "rules" ? 1 : CONCURRENCY, async (c) => {
    const row = { id: c.id, system: sys, scenario_id: c.scenario_id, learner_text: c.learner_text, gold: c.gold };
    try {
      row.pred = sys === "rules" ? await predictRules(c) : await predictModel(c, sys);
      if (JUDGE !== "off" && sys !== "rules" && c.gold.has_issue) {
        if (!row.pred.alternative) row.judge = { acceptable: false, naturalness: 1, verdict: "unacceptable", reason: "No correction offered for a message with a real problem.", cost_usd: 0 };
        else { try { row.judge = await judgeCorrection(c, row.pred.alternative); } catch (e) { row.judge_error = e.message; } }
      }
    } catch (e) { row.error = e.message; }
    if (process.stdout.isTTY) process.stdout.write(`\r${sys}: ${++done}/${CASES.length}   `);
    return row;
  });
  console.log(`${sys}: ${CASES.length} cases done`);
}

// ---------------------------------------------------------------- report
const summary = { created_at: new Date().toISOString(), mock: MOCK, judge: JUDGE, cases: CASES.length,
  expert_approved: CASES.filter((c) => ["approved", "fixed"].includes(c.review?.status)).length, systems: {} };
for (const sys of systems) {
  const s = score(results[sys]);
  s.ci = { accuracy: bootstrap(results[sys], accOf), f1: bootstrap(results[sys], f1Of), category_f1: bootstrap(results[sys], catF1Of) };
  if (s.correction) s.ci.acceptable_rate = bootstrap(results[sys].filter((r) => r.judge), accOkOf);
  s.judge_cost_usd = results[sys].reduce((a, r) => a + (r.judge?.cost_usd || 0), 0);
  summary.systems[sys] = s;
}
if (MODELS.length >= 2) {
  const [a, b] = MODELS.slice(0, 2);
  summary.comparison = { a, b,
    accuracy: pairedDiff(results[a], results[b], accOf),
    detection_f1: pairedDiff(results[a], results[b], f1Of),
    category_f1: pairedDiff(results[a], results[b], catF1Of) };
}

const fmt = (x, d = 1) => (x === null || x === undefined ? "–" : (100 * x).toFixed(d) + "%");
const ci = (c) => (c ? ` (${fmt(c[0], 0)}–${fmt(c[1], 0)})` : "");
const usd = (x, d = 4) => (x === null || x === undefined ? "–" : "$" + x.toFixed(d));
const ms = (x) => (x === null || x === undefined ? "–" : x < 10 ? "<10 ms" : Math.round(x) + " ms");
const label = (sys) => (sys === "rules" ? "Rules only (no LLM)" : sys);

let md = `# Role-play critic eval: ${MODELS.join(" vs ")}\n\n`;
if (MOCK) md += `> **MOCK RUN.** The API was tools/mock-claude.js, so every model number below is made up. Only the "Rules only" row is real. Run again with a real API key for results.\n\n`;
md += `${CASES.length} learner messages across ${new Set(CASES.map((c) => c.scenario_id)).size} role-play scenarios (${CASES.filter((c) => c.gold.has_issue).length} with a problem, ${CASES.filter((c) => !c.gold.has_issue).length} correct). Labels approved by a Korean expert: ${summary.expert_approved} of ${CASES.length}. Correction judge: ${JUDGE}. ${summary.created_at.slice(0, 10)}.\n\n`;
md += `| | ${systems.map(label).join(" | ")} |\n|---|${systems.map(() => "---").join("|")}|\n`;
const row = (name, f) => (md += `| ${name} | ${systems.map((s) => f(summary.systems[s], s)).join(" | ")} |\n`);
row("Error detection accuracy (95% CI)", (s) => fmt(s.detection.accuracy) + ci(s.ci.accuracy));
row("Detection precision / recall", (s) => `${fmt(s.detection.precision, 0)} / ${fmt(s.detection.recall, 0)}`);
row("Detection F1 (95% CI)", (s) => fmt(s.detection.f1) + ci(s.ci.f1));
row("False alarms on correct messages", (s) => fmt(s.detection.false_alarm_rate));
row("Issue category F1 (95% CI)", (s) => fmt(s.categories.f1) + ci(s.ci.category_f1));
row("Problem words quoted", (s) => fmt(s.span_hit_rate));
row("Grammatical? agreement", (s) => fmt(s.grammatical_agreement));
row("Socially appropriate? agreement", (s) => fmt(s.social_agreement));
row("Severity agreement", (s) => fmt(s.severity_agreement));
row("Acceptable corrections (judge)", (s, k) => (k === "rules" ? "n/a" : s.correction ? fmt(s.correction.acceptable_rate) + ci(s.ci.acceptable_rate) : "–"));
row("Cost per message", (s) => usd(s.cost.per_message_usd, 5));
row("Cost per 1,000 messages", (s) => usd(s.cost.per_1000_messages_usd, 2));
row("Latency p50 / p95", (s) => `${ms(s.latency_ms.p50)} / ${ms(s.latency_ms.p95)}`);
row("Tokens in / out (mean)", (s) => `${Math.round(s.cost.input_tokens || 0)} / ${Math.round(s.cost.output_tokens || 0)}`);
row("Failed calls", (s) => String(s.errors));
if (summary.comparison) {
  const { a, b, accuracy, detection_f1, category_f1 } = summary.comparison;
  const sd = (x) => `${x.diff >= 0 ? "+" : ""}${(100 * x.diff).toFixed(1)} pts (95% CI ${(100 * x.ci[0]).toFixed(1)} to ${(100 * x.ci[1]).toFixed(1)})`;
  md += `\n**${b} minus ${a}** (paired bootstrap over the same cases): accuracy ${sd(accuracy)}, detection F1 ${sd(detection_f1)}, category F1 ${sd(category_f1)}. An interval that crosses 0 means the set is too small to call a winner on that metric.\n`;
}
md += `\n## Recall by category\n\n| Category | Cases | ${systems.map(label).join(" | ")} |\n|---|---|${systems.map(() => "---").join("|")}|\n`;
for (const k of CATS) {
  const g = summary.systems.rules.categories.per_category[k].gold;
  if (!g) continue;
  md += `| ${k} | ${g} | ${systems.map((s) => { const p = summary.systems[s].categories.per_category[k]; return fmt(p.found / (p.gold || 1), 0); }).join(" | ")} |\n`;
}
md += `\n## Disagreements\n\nCases where a model's flagged / not-flagged call differs from the label (first 25 per model). Worth a second look: the label may be the thing that's wrong.\n`;
for (const sys of MODELS) {
  const bad = results[sys].filter((r) => !r.error && r.pred.flagged !== r.gold.has_issue).slice(0, 25);
  md += `\n**${sys}** (${results[sys].filter((r) => !r.error && r.pred.flagged !== r.gold.has_issue).length})\n\n`;
  for (const r of bad) md += `- ${r.id} \`${r.scenario_id}\` "${r.learner_text}": label ${r.gold.has_issue ? "has a problem (" + r.gold.issue_types.join(", ") + ")" : "correct"}, model ${r.pred.flagged ? "flagged " + (r.pred.categories.join(", ") || r.pred.severity) : "said fine"}\n`;
}

writeFileSync(new URL("raw.jsonl", OUT), systems.flatMap((s) => results[s]).map((r) => JSON.stringify(r)).join("\n") + "\n");
writeFileSync(new URL("summary.json", OUT), JSON.stringify(summary, null, 2) + "\n");
writeFileSync(new URL("report.md", OUT), md);
console.log("\n" + md.split("\n## Recall")[0]);
console.log(`Saved ${new URL("report.md", OUT).pathname}`);
await pool.end().catch(() => {});
