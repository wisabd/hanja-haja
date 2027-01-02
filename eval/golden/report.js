// Puts the results of compare.js side by side: one column per model, on the cases every model answered.
//   node eval/golden/report.js eval/golden/results/*.json            markdown to stdout
//   node eval/golden/report.js a.json b.json --md report.md          also write it to a file
// Pass rate, weighted score and each rubric dimension with 95% bootstrap intervals, hard-check failures, the coach
// against its labels, turn-taking in group scenes, cost and latency per message, and a paired comparison against
// the first model. No API calls.
import { readFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const mdAt = argv.indexOf("--md");
const mdFile = mdAt >= 0 ? argv[mdAt + 1] : null;
const files = argv.filter((a, i) => !a.startsWith("--") && i !== mdAt + 1 || (mdAt < 0 && !a.startsWith("--")));
if (!files.length) { console.error("Usage: node eval/golden/report.js results/a.json results/b.json [--md report.md]"); process.exit(2); }
const RUBRIC = JSON.parse(readFileSync(new URL("./rubric.json", import.meta.url), "utf8"));
const runs = files.map((f) => JSON.parse(readFileSync(f, "utf8")));

const answered = (r) => new Set(r.cases.filter((c) => !c.error && (c.judge || r.judge === "none")).map((c) => c.id));
const common = runs.map(answered).reduce((a, b) => new Set([...a].filter((x) => b.has(x))));
const byId = runs.map((r) => new Map(r.cases.map((c) => [c.id, c])));
const ids = [...common].sort();

// seeded RNG so the intervals don't change between runs
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const mean = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
function ci(xs, B = 2000) {
  if (xs.length < 2) return [NaN, NaN];
  const ms = [];
  for (let b = 0; b < B; b++) { let s = 0; for (let i = 0; i < xs.length; i++) s += xs[Math.floor(rnd() * xs.length)]; ms.push(s / xs.length); }
  ms.sort((a, b) => a - b);
  return [ms[Math.floor(B * 0.025)], ms[Math.floor(B * 0.975)]];
}
const pct = (x) => isNaN(x) ? "–" : `${Math.round(x * 100)}%`;
const f2 = (x) => isNaN(x) ? "–" : x.toFixed(2);
const withCi = (xs, fmt) => { const [lo, hi] = ci(xs); return xs.length ? `${fmt(mean(xs))} (${fmt(lo)}–${fmt(hi)})` : "–"; };
const quant = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN; };

const CH = RUBRIC.rated.character.dimensions, GR = RUBRIC.rated.group.dimensions, CO = RUBRIC.rated.coach.dimensions;
// weighted case score: character dims over every line, plus group dims for scenes (rubric aggregation.case_score)
function caseScore(c) {
  if (!c.judge) return NaN;
  let s = 0, w = 0;
  for (const l of c.judge.lines) for (const d of CH) { s += l[d.id] * d.weight; w += d.weight; }
  if (c.judge.group) for (const d of GR) { s += c.judge.group[d.id] * d.weight; w += d.weight; }
  return w ? s / w : NaN;
}

const SLICES = [
  ["all", () => true], ["role-play", (c) => c.kind === "roleplay"], ["group scenes", (c) => c.kind === "scene"],
  ["baseline", (c) => c.tags.includes("baseline")], ["etiquette slips", (c) => c.tags.some((t) => t.startsWith("slip"))],
  ["persona", (c) => c.tags.includes("persona")], ["completion", (c) => c.tags.includes("completion")],
  ["early in the conversation (messages 1-5)", (c) => c.tags.includes("early")], ["late (message 6 on)", (c) => c.tags.includes("late")],
  ["stress", (c) => c.tags.some((t) => t.startsWith("stress"))], ["traps", (c) => c.tags.some((t) => t.startsWith("trap"))],
];

const L = [];
const row = (cells) => L.push(`| ${cells.join(" | ")} |`);
const head = (cols) => { row(cols); row(cols.map(() => "---")); };
const names = runs.map((r) => `\`${r.model}\``);
const per = (fn) => runs.map((r, k) => fn(ids.map((id) => byId[k].get(id)), r, k));

const setOf = (r) => `${r.set || "golden"}${r.live ? " live" : ""}`;
if (new Set(runs.map(setOf)).size > 1) { console.error("These files come from different sets or modes; compare like with like."); process.exit(2); }
L.push(`# ${runs[0].set === "simulated" ? `Simulated group conversations (${runs[0].live ? "live, each model continues its own conversation" : "same scripted history for every model"})` : "Golden dataset comparison"}`, ``);
if (runs[0].set === "simulated") L.push(`The learners are simulated, not real users.`, ``);
L.push(`${ids.length} cases answered by every model (${ids.filter((i) => byId[0].get(i).kind === "roleplay").length} role-play, ${ids.filter((i) => byId[0].get(i).kind === "scene").length} group scenes). Judge: ${[...new Set(runs.map((r) => r.judge))].join(", ")}, blind to the model. Intervals are 95% bootstrap.`, ``);
for (const [k, r] of runs.entries()) {
  const failed = r.cases.filter((c) => c.error || c.judge_error);
  if (failed.length) L.push(`- ${names[k]}: ${failed.length} case(s) left out (${failed.map((c) => `${c.id}: ${(c.error || c.judge_error).slice(0, 60)}`).slice(0, 4).join("; ")}${failed.length > 4 ? " …" : ""})`);
}
L.push(``, `## Headline`, ``);
head(["", ...names]);
row(["Pass rate (hard checks + every dimension ≥ 4)", ...per((cs) => withCi(cs.map((c) => c.pass ? 1 : 0), pct))]);
row(["Weighted score (1–5)", ...per((cs) => withCi(cs.map(caseScore).filter((x) => !isNaN(x)), f2))]);
row(["Hard checks passed", ...per((cs) => pct(mean(cs.map((c) => c.hard_pass ? 1 : 0))))]);
row(["Cost per learner message (USD)", ...per((cs) => `$${mean(cs.map((c) => c.cost.cost_usd)).toFixed(4)}`)]);
row(["Latency per message, median / p95", ...per((cs) => `${(quant(cs.map((c) => c.ms), 0.5) / 1000).toFixed(1)} s / ${(quant(cs.map((c) => c.ms), 0.95) / 1000).toFixed(1)} s`)]);

L.push(``, `## Rubric dimensions (mean 1–5)`, ``);
head(["Dimension", ...names]);
for (const d of CH) row([`${d.name}${d.weight !== 1 ? ` (×${d.weight})` : ""}`, ...per((cs) => withCi(cs.flatMap((c) => c.judge ? c.judge.lines.map((l) => l[d.id]) : []), f2))]);
for (const d of GR) row([`Group: ${d.name}${d.weight !== 1 ? ` (×${d.weight})` : ""}`, ...per((cs) => withCi(cs.filter((c) => c.judge?.group).map((c) => c.judge.group[d.id]), f2))]);
for (const d of CO) row([`Coach: ${d.name}`, ...per((cs) => withCi(cs.filter((c) => c.judge?.coach).map((c) => c.judge.coach[d.id]), f2))]);

L.push(``, `## Pass rate by kind of case`, ``);
head(["Slice", "Cases", ...names]);
for (const [name, f] of SLICES) {
  const n = ids.filter((id) => f(byId[0].get(id))).length;
  if (n) row([name, n, ...per((cs) => pct(mean(cs.filter(f).map((c) => c.pass ? 1 : 0))))]);
}

L.push(``, `## Etiquette coach against the labels`, ``);
head(["", ...names]);
const coachOf = (cs) => cs.map((c) => c.coach).filter(Boolean);
row(["Detection accuracy", ...per((cs) => pct(mean(coachOf(cs).map((x) => x.correct ? 1 : 0))))]);
row(["Precision (flags that are real slips)", ...per((cs) => { const p = coachOf(cs).filter((x) => x.flagged); return `${pct(mean(p.map((x) => x.label ? 1 : 0)))} (${p.filter((x) => x.label).length}/${p.length})`; })]);
row(["Recall (real slips flagged)", ...per((cs) => { const p = coachOf(cs).filter((x) => x.label); return `${pct(mean(p.map((x) => x.flagged ? 1 : 0)))} (${p.filter((x) => x.flagged).length}/${p.length})`; })]);
row(["False alarms (fine messages flagged)", ...per((cs) => { const n = coachOf(cs).filter((x) => !x.label); return `${pct(mean(n.map((x) => x.flagged ? 1 : 0)))} (${n.filter((x) => x.flagged).length}/${n.length})`; })]);
row(["Issue-type micro F1", ...per((cs) => { const x = coachOf(cs); const tp = x.reduce((s, y) => s + y.tp, 0), fp = x.reduce((s, y) => s + y.fp, 0), fn = x.reduce((s, y) => s + y.fn, 0); return f2(tp ? (2 * tp) / (2 * tp + fp + fn) : 0); })]);
row(["Wrong words quoted (span recall)", ...per((cs) => pct(mean(coachOf(cs).map((x) => x.span_recall).filter((x) => x !== null))))]);

L.push(``, `## Scene control`, ``);
head(["", ...names]);
row(["Group: addressed person answers first", ...per((cs) => pct(mean(cs.filter((c) => c.kind === "scene").map((c) => c.first_speaker_ok ? 1 : 0))))]);
row(["Closes the scene when the task is done (recall)", ...per((cs) => { const p = cs.filter((c) => c.scene_done?.label); return `${pct(mean(p.map((c) => c.scene_done.got ? 1 : 0)))} (${p.length})`; })]);
row(["Closes too early (false closes)", ...per((cs) => { const n = cs.filter((c) => c.scene_done && !c.scene_done.label); return pct(mean(n.map((c) => c.scene_done.got ? 1 : 0))); })]);
const asked = (cs, near) => cs.filter((c) => c.recall && c.recall.in_window === near);
if (ids.some((id) => byId[0].get(id).recall)) for (const near of [true, false])
  row([`Remembers what the learner said (${near ? "still in the app's 14-message window" : "already outside the window: an app limit, not the model's"})`, ...per((cs) => { const p = asked(cs, near); return p.length ? `${pct(mean(p.map((c) => c.recall.got ? 1 : 0)))} (${p.filter((c) => c.recall.got).length}/${p.length})` : "–"; })]);
const FAILS = ["korean_only", "length", "no_forbidden", "stays_in_frame", "register", "length_target"];
for (const f of FAILS) row([`Lines missing \`${f}\`${["register", "length_target"].includes(f) ? " (soft)" : ""}`, ...per((cs) => String(cs.flatMap((c) => c.lines).filter((l) => l.fails.includes(f)).length))]);

if (runs.length > 1) {
  L.push(``, `## Paired against ${names[0]}`, ``, `Difference on the same cases (other model minus ${names[0]}), 95% paired bootstrap. An interval that excludes 0 is a real difference on this set.`, ``);
  head(["Model", "Pass rate Δ", "Weighted score Δ", "Cost ×", "Median latency ×"]);
  const base = ids.map((id) => byId[0].get(id));
  for (let k = 1; k < runs.length; k++) {
    const cs = ids.map((id) => byId[k].get(id));
    const dp = cs.map((c, i) => (c.pass ? 1 : 0) - (base[i].pass ? 1 : 0));
    const ds = cs.map((c, i) => caseScore(c) - caseScore(base[i])).filter((x) => !isNaN(x));
    const [plo, phi] = ci(dp), [slo, shi] = ci(ds);
    const sg = (x) => (x > 0 ? "+" : "") ;
    row([names[k], `${sg(mean(dp))}${Math.round(mean(dp) * 100)} pts (${Math.round(plo * 100)} to ${Math.round(phi * 100)})`, `${sg(mean(ds))}${f2(mean(ds))} (${f2(slo)} to ${f2(shi)})`,
      `${(mean(cs.map((c) => c.cost.cost_usd)) / mean(base.map((c) => c.cost.cost_usd))).toFixed(2)}×`,
      `${(quant(cs.map((c) => c.ms), 0.5) / quant(base.map((c) => c.ms), 0.5)).toFixed(2)}×`]);
  }
}

// the cases where the models disagree most, with their lines, for a person to read
L.push(``, `## Biggest disagreements (read these)`, ``);
const spread = ids.map((id) => { const s = byId.map((m) => caseScore(m.get(id))); return { id, s, d: Math.max(...s) - Math.min(...s) }; }).filter((x) => !isNaN(x.d)).sort((a, b) => b.d - a.d).slice(0, 8);
for (const x of spread) {
  const c0 = byId[0].get(x.id);
  L.push(`**${x.id}** [${c0.tags.join(", ")}] learner: ${c0.learner_text}`);
  for (const [k, m] of byId.entries()) {
    const c = m.get(x.id);
    L.push(`- ${names[k]} (${f2(x.s[k])}): ${c.lines.map((l) => `${c.kind === "scene" ? l.speaker + ": " : ""}${l.text}`).join(" / ")}${c.judge?.lines?.[0]?.reason ? `  \n  _Judge: ${c.judge.lines[0].reason}_` : ""}`);
  }
  L.push(``);
}

const md = L.join("\n");
console.log(md);
if (mdFile) writeFileSync(mdFile, md + "\n");
