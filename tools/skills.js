// The learner model from the terminal:
//   npm run skills -- eval       do the scores predict what learners do? (also at /admin/usage/skills)
//   npm run skills -- rebuild    the scores again from all evidence, after changing HALF_LIFE_DAYS
//   npm run skills -- catch-up   go through all earlier activity again (safe to repeat)
import { pool } from "../db/pool.js";
import { ENOUGH, evaluate } from "../server/skills/evaluate.js";
import { rebuild } from "../server/skills/store.js";

const what = process.argv[2];
const pct = (v) => (v == null ? "–" : `${Math.round(v * 100)}%`), num = (v) => (v == null ? "–" : v.toFixed(3));
try {
  if (what === "eval") {
    const e = await evaluate();
    console.log(`${e.evidence} pieces of evidence from ${e.learners} learners. ${e.all.judged} answers could be predicted.`);
    if (e.all.judged < ENOUGH) console.log(`Fewer than ${ENOUGH}: too few to judge the model by.`);
    console.log("\nMean squared error, lower is better");
    console.table([{ source: "all", ...e.all }, ...e.sources].map((s) => ({ source: s.source, answers: s.judged, right: pct(s.right), model: num(s.brier), "learner's average": num(s.baseline) })));
    console.log("When the model says …, how often were they right?");
    console.table(e.all.bins.map((b) => ({ "model says": pct(b.predicted), "were right": pct(b.right), answers: b.n })));
    console.log("Other half-lives");
    console.table(e.halfLives.map((h) => ({ days: h.days === Infinity ? "no fading" : h.days, model: num(h.brier), "": h.current ? "in use" : "" })));
  } else if (what === "rebuild") console.log(`Rebuilt ${await rebuild()} scores.`);
  else if (what === "catch-up") { const { catchUp } = await import("../server/skills/history.js"); console.log(`Added ${await catchUp({ all: true })} pieces of evidence.`); }
  else { console.log("Use: npm run skills -- eval | rebuild | catch-up"); process.exitCode = 1; }
} finally { await pool.end(); }
