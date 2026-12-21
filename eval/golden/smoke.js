// A quick check that the configured model answers the real Role-play and Real-life-scenario turns: it plays a few
// golden cases through the production code (takeTurn, takeGroupTurn) and runs checks.js on every character line.
// Not the comparison itself (no judge, a handful of cases), but it proves a provider is wired up before you
// spend money on a full run.
//
//   npm run golden:smoke                         2 role-play + 1 group case on whatever LLM_PROVIDER / LLM_MODEL say
//   npm run golden:smoke -- rp003 sc-h03 sc-c07   these cases
// Needs the database (word lists for the level guard) and the provider's key; costs a few cents.
// Try it for free against the mock: node tools/mock-claude.js, then LLM_BASE_URL=http://localhost:4010/v1 LLM_API_KEY=mock
import { readFileSync } from "node:fs";
import { takeTurn } from "../../server/roleplay/agent.js";
import { takeGroupTurn } from "../../server/scenes/swarm.js";
import { describe as describeRoute } from "../../server/llm/index.js";
import { costOf } from "../../server/roleplay/telemetry.js";
import { pool } from "../../db/pool.js";
import { checkLine } from "./checks.js";

const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8")).cases;
const rp = load("./roleplay.json"), sc = load("./scenes.json");
const ids = process.argv.slice(2);
const picked = ids.length ? [...rp, ...sc].filter((c) => ids.includes(c.id)) : [rp.find((c) => c.id === "rp001"), rp.find((c) => c.id === "rp003"), sc.find((c) => c.id === "sc-h03")];

const r = describeRoute();
console.log(r ? `Provider: ${r.provider}, characters ${r.model}, coach ${r.coachModel} (steps: ${r.steps.join(", ")})` : "Provider: Anthropic (Claude), as configured by ROLEPLAY_MODEL / SCENES_*_MODEL");

const show = (label, text, expect) => {
  const out = checkLine(text, expect);
  const fails = [...out.hard, ...out.soft].filter((x) => !x.ok).map((x) => `${x.id}${x.detail ? " (" + x.detail + ")" : ""}`);
  console.log(`  ${label}: ${text}\n    ${out.pass ? "hard checks pass" : "HARD CHECK FAILED"}${fails.length ? "; misses: " + fails.join(", ") : ""}`);
  return out.pass;
};

let ok = 0, total = 0;
for (const c of picked) {
  const t0 = performance.now();
  const isScene = !!c.scene_id;
  const session = { scenario_id: c.scenario_id || c.scene_id, learner_level: c.learner_level, messages: c.history };
  console.log(`\n${c.id} [${c.tags.join(", ")}] learner: ${c.learner_text}`);
  try {
    if (isScene) {
      const out = await takeGroupTurn(session, c.learner_text, [], c.to);
      console.log(`  addressee ${out.addressee} (label ${c.round.addressee}); speakers ${out.lines.map((l) => l.speaker).join(" → ")} (label: first ${c.round.first_speaker_any_of.join("/")})`);
      for (const l of out.lines) { total++; if (show(l.speaker, l.text, c.lines[l.speaker] || {})) ok++; }
      console.log(`  coach: has issue ${out.note.severity !== "none"} (label ${c.critic?.has_issue ?? "not scored"}), ${costOf(out.calls).cost_usd.toFixed(4)} USD, ${Math.round(performance.now() - t0)} ms`);
    } else {
      const out = await takeTurn(session, c.learner_text);
      total++; if (show("reply", out.reply, c.reply)) ok++;
      console.log(`  scene_done ${out.scene_done} (label ${c.reply.scene_done}); coach: has issue ${out.note.severity !== "none"} (label ${c.critic?.has_issue ?? "not scored"}); ${costOf(out.calls).cost_usd.toFixed(4)} USD, ${Math.round(performance.now() - t0)} ms`);
    }
  } catch (e) {
    console.log(`  ERROR: ${e.message}`);
  }
}
console.log(`\n${ok}/${total} character lines passed the hard checks.`);
await pool.end();
process.exit(total && ok === total ? 0 : 1);
