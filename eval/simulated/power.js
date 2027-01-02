// How small a difference between two models can this dataset detect? No API calls.
//   npm run sim:power
// Both models answer the same messages, so only the messages where they disagree carry information. For each metric the
// script simulates many comparisons on the dataset's real conversations, in which answers inside one conversation are
// alike (intra-cluster correlation ICC), and searches for the smallest true difference found in 80% of them. The test is
// the report's: three models against the first one, so p < 0.05 / 3, with whole conversations as the unit.
// The disagreement rates and the ICC are assumptions until a real run replaces them.
import { allCases, factInWindow } from "./cases.js";

const ICC = Number(process.env.ICC) || 0.05, COMPARISONS = 3, POWER = 0.8, SIMS = 4000, Z = 2.394;   // two-sided 0.05 / 3
const cases = allCases();
const METRICS = [
  ["Coach: real slips caught (recall)", (c) => c.critic?.has_issue, 0.25],
  ["Coach: false alarms on fine messages", (c) => c.critic && !c.critic.has_issue, 0.12],
  ["Rounds at the right speech level", () => true, 0.15],
  ["Pass rate (every quality score 4+)", () => true, 0.30],
  ["Memory (fact still visible)", (c) => c.recall && factInWindow(c.history, c.recall.said), 0.30],
];
let seed = 7;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };   // mulberry32

function power(sizes, d, disagree) {
  const draw = () => { const u = rnd(); return u < (disagree + d) / 2 ? 1 : u < disagree ? -1 : 0; };
  const share = Math.sqrt(ICC), n = sizes.reduce((a, b) => a + b, 0);
  let hits = 0;
  for (let s = 0; s < SIMS; s++) {
    const sums = sizes.map((m) => { const common = draw(); let t = 0; for (let i = 0; i < m; i++) t += rnd() < share ? common : draw(); return t; });
    const mean = sums.reduce((a, b) => a + b, 0) / n;
    const se = Math.sqrt(sums.reduce((a, t, i) => a + (t - mean * sizes[i]) ** 2, 0)) / n;
    if (se > 0 && mean / se > Z) hits++;
  }
  return hits / SIMS;
}
function smallest(sizes, disagree) {
  let lo = 0, hi = disagree;
  if (power(sizes, hi, disagree) < POWER) return NaN;
  for (let i = 0; i < 9; i++) { const mid = (lo + hi) / 2; if (power(sizes, mid, disagree) >= POWER) hi = mid; else lo = mid; }
  return hi;
}
console.log(`Smallest true difference found ${POWER * 100}% of the time, ${COMPARISONS} models against the first, ICC ${ICC}\n`);
for (const [name, pick, disagree] of METRICS) {
  const groups = new Map();
  for (const c of cases.filter(pick)) groups.set(c.conversation_id, (groups.get(c.conversation_id) || 0) + 1);
  const sizes = [...groups.values()], n = sizes.reduce((a, b) => a + b, 0), d = [disagree, disagree * 1.5].map((x) => smallest(sizes, x));
  console.log(`${name.padEnd(40)} ${String(n).padStart(5)} messages in ${String(sizes.length).padStart(3)} conversations: ${d.map((x) => (x * 100).toFixed(1)).join(" to ")} points (models disagree on ${Math.round(disagree * 100)}% to ${Math.round(disagree * 150)}%)`);
}
