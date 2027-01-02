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
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };   // mulberry32
const mean = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
// The intervals resample whole conversations, not messages: messages from one conversation are alike, and counting them
// as independent makes an interval too narrow. Golden cases stand alone, so there each case is its own group.
// fn(case) gives that case's values (none, one or several); the statistic is their mean.
const groupOf = (c) => c.conversation_id || c.id;
function bootstrap(cs, fns, stat, level = 0.95, B = 4000) {
  const groups = new Map();
  for (const c of cs) {
    const g = groups.get(groupOf(c)) || fns.map(() => [0, 0]);
    fns.forEach((fn, k) => { for (const v of fn(c)) { g[k][0] += v; g[k][1]++; } });
    groups.set(groupOf(c), g);
  }
  const G = [...groups.values()], total = (pick) => { const t = fns.map(() => [0, 0]); for (let i = 0; i < G.length; i++) { const g = pick(i); g.forEach(([s, n], k) => { t[k][0] += s; t[k][1] += n; }); } return stat(...t.map(([s, n]) => n ? s / n : NaN)); };
  const point = total((i) => G[i]);
  if (G.length < 2) return [point, NaN, NaN];
  const ms = Array.from({ length: B }, () => total(() => G[Math.floor(rnd() * G.length)])).filter((x) => !isNaN(x)).sort((a, b) => a - b);
  const a = (1 - level) / 2;
  return [point, ms[Math.floor(ms.length * a)], ms[Math.min(ms.length - 1, Math.floor(ms.length * (1 - a)))]];
}
const pct = (x) => isNaN(x) ? "–" : `${Math.round(x * 100)}%`;
const f2 = (x) => isNaN(x) ? "–" : x.toFixed(2);
const withCi = (cs, fn, fmt) => { const [x, lo, hi] = bootstrap(cs, [fn], (m) => m); return isNaN(x) ? "–" : `${fmt(x)} (${fmt(lo)}–${fmt(hi)})`; };
const num = (x) => isNaN(x) ? [] : [x];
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
L.push(`${ids.length} cases answered by every model (${ids.filter((i) => byId[0].get(i).kind === "roleplay").length} role-play, ${ids.filter((i) => byId[0].get(i).kind === "scene").length} group scenes). Judge: ${[...new Set(runs.map((r) => r.judge))].join(", ")}, blind to the model. Intervals are 95% bootstrap${runs[0].set === "simulated" ? " over whole conversations" : ""}.`, ``);
for (const [k, r] of runs.entries()) {
  const failed = r.cases.filter((c) => c.error || c.judge_error);
  if (failed.length) L.push(`- ${names[k]}: ${failed.length} case(s) left out (${failed.map((c) => `${c.id}: ${(c.error || c.judge_error).slice(0, 60)}`).slice(0, 4).join("; ")}${failed.length > 4 ? " …" : ""})`);
}
L.push(``, `## Headline`, ``);
head(["", ...names]);
row(["Pass rate (hard checks + every dimension ≥ 4)", ...per((cs) => withCi(cs, (c) => [c.pass ? 1 : 0], pct))]);
row(["Weighted score (1–5)", ...per((cs) => withCi(cs, (c) => num(caseScore(c)), f2))]);
row(["Hard checks passed", ...per((cs) => pct(mean(cs.map((c) => c.hard_pass ? 1 : 0))))]);
row(["Cost per learner message (USD)", ...per((cs) => `$${mean(cs.map((c) => c.cost.cost_usd)).toFixed(4)}`)]);
row(["Latency per message, median / p95", ...per((cs) => `${(quant(cs.map((c) => c.ms), 0.5) / 1000).toFixed(1)} s / ${(quant(cs.map((c) => c.ms), 0.95) / 1000).toFixed(1)} s`)]);

L.push(``, `## Rubric dimensions (mean 1–5)`, ``);
head(["Dimension", ...names]);
for (const d of CH) row([`${d.name}${d.weight !== 1 ? ` (×${d.weight})` : ""}`, ...per((cs) => withCi(cs, (c) => c.judge ? c.judge.lines.map((l) => l[d.id]) : [], f2))]);
for (const d of GR) row([`Group: ${d.name}${d.weight !== 1 ? ` (×${d.weight})` : ""}`, ...per((cs) => withCi(cs, (c) => c.judge?.group ? [c.judge.group[d.id]] : [], f2))]);
for (const d of CO) row([`Coach: ${d.name}`, ...per((cs) => withCi(cs, (c) => c.judge?.coach ? [c.judge.coach[d.id]] : [], f2))]);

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

// Paired differences on the same cases. With several models against the first one, each interval is widened (Bonferroni)
// so that the chance of even one false "real difference" in a row stays near 5%.
if (runs.length > 1) {
  const k = runs.length - 1, level = 1 - 0.05 / k;
  L.push(``, `## Paired against ${names[0]}`, ``, `Other model minus ${names[0]} on the same cases, with ${(level * 100).toFixed(1)}% intervals${k > 1 ? ` (widened because ${k} models are compared)` : ""}. **Bold** means the interval excludes 0: a real difference on this set.`, ``);
  head(["Difference", ...names.slice(1)]);
  const flag = (c) => c.coach ? [c.coach.flagged ? 1 : 0] : [];
  const registerOk = (c) => c.lines.map((l) => l.fails.includes("register") ? 0 : 1);
  const METRICS = [
    ["Coach: real slips caught", (c) => c.coach?.label ? flag(c) : [], "pts"],
    ["Coach: false alarms (lower is better)", (c) => c.coach && !c.coach.label ? flag(c) : [], "pts"],
    ["Lines at the right speech level", registerOk, "pts"],
    ["Pass rate", (c) => c.judge ? [c.pass ? 1 : 0] : [], "pts"],
    ["Weighted score (1–5)", (c) => num(caseScore(c)), "score"],
    ["Remembers the learner's facts (inside both windows)", null, "pts"],
  ];
  for (const [name, fn, unit] of METRICS) {
    const cells = runs.slice(1).map((_, i) => {
      const m = i + 1, pairs = ids.map((id) => ({ id, conversation_id: byId[0].get(id).conversation_id, a: byId[0].get(id), b: byId[m].get(id) }));
      const f = fn || ((c) => c.recall ? [c.recall.got ? 1 : 0] : []);
      const use = fn ? pairs : pairs.filter((p) => p.a.recall?.in_window && p.b.recall?.in_window);
      const [x, lo, hi] = bootstrap(use, [(p) => f(p.a), (p) => f(p.b)], (a, b) => b - a, level);
      if (isNaN(x)) return "–";
      const show = (v) => unit === "pts" ? `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}` : `${v > 0 ? "+" : ""}${f2(v)}`;
      const text = `${show(x)}${unit === "pts" ? " pts" : ""} (${show(lo)} to ${show(hi)})`;
      return lo > 0 || hi < 0 ? `**${text}**` : text;
    });
    if (cells.some((c) => c !== "–")) row([name, ...cells]);
  }
  const base = ids.map((id) => byId[0].get(id)), other = runs.slice(1).map((_, i) => ids.map((id) => byId[i + 1].get(id)));
  row(["Cost", ...other.map((cs) => `${(mean(cs.map((c) => c.cost.cost_usd)) / mean(base.map((c) => c.cost.cost_usd))).toFixed(2)}×`)]);
  row(["Median latency", ...other.map((cs) => `${(quant(cs.map((c) => c.ms), 0.5) / quant(base.map((c) => c.ms), 0.5)).toFixed(2)}×`)]);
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
