// The weekly cycle: close last week (measure it), plan the next one, check once in the middle, repeat.
import { pool } from "../../db/pool.js";
import { isOwner } from "../auth.js";
import { runAs } from "../research.js";
import { completion, goalMet, measureGoal, measureTasks, overview } from "./data.js";
import { makeDraft } from "./agent.js";

const q = (sql, params) => pool.query(sql, params).then((r) => r.rows);
const WEEK_DAYS = 7, CHECK_AFTER_DAYS = 3;
const STUDY_DAYS = 6;                                              // one day off a week
const AI_RUNS = Number(process.env.PLAN_AI_RUNS_PER_WEEK) || 4;    // per learner in 7 days; after that the rules plan
const ACTIVE_DAYS = 14;                                            // learners away longer get their next plan when they return

export const learnerOf = (user) => ({ id: user.learner_id, user_id: user.id, owner: isOwner(user) });
export const activePlan = async (learnerId) => (await q("SELECT * FROM learning_plans WHERE learner_id = $1 AND status = 'active'", [learnerId]))[0] || null;
const tasksOf = (planId) => q("SELECT * FROM plan_tasks WHERE plan_id = $1 ORDER BY position", [planId]);
export const measuredTasks = async (planId, learner) => measureTasks(await tasksOf(planId), learner);

const goalFrom = (plan) => (plan.goal.metric === "words_known" ? null : plan.starts_at);
export const goalNow = async (plan, learner) => { const m = await measureGoal(plan.goal, learner, goalFrom(plan)); return { ...m, met: goalMet(plan.goal, m) }; };

// This week's minutes: what the learner asked for, moved by how much of last week they did
export function budgetFor(settings, lastDone) {
  const full = settings.minutes_per_day * STUDY_DAYS;
  const factor = lastDone == null ? 1 : lastDone < 0.25 ? 0.5 : lastDone < 0.6 ? 0.75 : lastDone >= 0.95 ? 1.15 : 1;
  return Math.round(full * factor);
}

async function transaction(fn) {
  const db = await pool.connect();
  try { await db.query("BEGIN"); const out = await fn(db); await db.query("COMMIT"); return out; }
  catch (e) { await db.query("ROLLBACK").catch(() => {}); throw e; }
  finally { db.release(); }
}

const logRun = (db, learner, planId, kind, run) => db.query(`INSERT INTO plan_runs (learner_id, plan_id, kind, planner, used_ai, model, steps, error, input_tokens, output_tokens, cost_usd, latency_ms)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [learner.id, planId, kind, run.planner, run.usedAi, run.model, JSON.stringify(run.steps), run.error,
  run.input_tokens + run.cache_read_tokens + run.cache_write_tokens, run.output_tokens, run.cost_usd, run.latencyMs]);

const aiAllowed = async (learner) => learner.owner
  || (await q("SELECT count(*)::int AS n FROM plan_runs WHERE learner_id = $1 AND used_ai AND created_at > now() - interval '7 days'", [learner.id]))[0].n < AI_RUNS;

// Results of a plan, as they stand now
async function resultsOf(plan, learner) {
  const tasks = await measuredTasks(plan.id, learner);
  return { tasks, result: { completion: Math.round(completion(tasks) * 1000) / 1000, goal: await goalNow(plan, learner) } };
}
async function closePlan(db, plan, { tasks, result }, status) {
  await db.query("UPDATE learning_plans SET status = $2, result = $3, finished_at = now() WHERE id = $1 AND status = 'active'", [plan.id, status, JSON.stringify(result)]);
  for (const t of tasks) await db.query("UPDATE plan_tasks SET result = $2 WHERE id = $1", [t.id, JSON.stringify({ done: t.done, correct: t.correct })]);
}

async function planWeek(learner, settings) {
  const old = await activePlan(learner.id);
  const closing = old && await resultsOf(old, learner);
  // the planner must see the week that is ending, which is still marked active until everything is saved together
  const data = await overview(learner, settings);
  // a plan replaced before its last day says nothing about how much the learner can do: same week, planned again
  const early = !!old && old.ends_at - Date.now() > 86400e3;
  if (old && !early) {
    data.past_weeks.unshift({
      week: old.week_no, status: "finished", goal: old.goal.headline, metric: old.goal.metric, baseline: old.goal.baseline, target: old.goal.target,
      result: closing.result.goal.value, goal_met: closing.result.goal.met, percent_of_plan_done: Math.round(closing.result.completion * 100), budget_minutes: old.budget_min,
      tasks: closing.tasks.map((t) => ({ kind: t.kind, title: t.title, done: `${t.done}/${t.target}`, correct: t.correct, ...(t.status !== "active" ? { status: t.status } : {}) })),
    });
    data.past_weeks.length = Math.min(4, data.past_weeks.length);
  }
  const lastPlan = data.past_weeks[0];
  const budget = budgetFor(settings, lastPlan ? (lastPlan.percent_of_plan_done ?? 0) / 100 : null);
  const [{ n }] = await q("SELECT coalesce(max(week_no), 0)::int AS n FROM learning_plans WHERE learner_id = $1", [learner.id]);
  const week = early ? old.week_no : n + 1;
  const { draft, run } = await makeDraft({ kind: "plan", learner, settings, data, budget, plan: { week }, useAi: await aiAllowed(learner) });
  await transaction(async (db) => {
    const { rows: [s] } = await db.query("SELECT auto FROM plan_settings WHERE learner_id = $1 FOR UPDATE", [learner.id]);
    if (!s?.auto) return;                                          // switched off while the plan was being made
    if (old) await closePlan(db, old, closing, early ? "stopped" : "finished");
    const { rows: [p] } = await db.query(`INSERT INTO learning_plans (learner_id, week_no, planner, budget_min, goal, review, changes, note, ends_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(days => $9)) RETURNING id`,
      [learner.id, week, run.planner, budget, JSON.stringify(draft.goal), draft.review, JSON.stringify(draft.changes), draft.note, WEEK_DAYS]);
    await draft.save(db, p.id, "plan");
    await logRun(db, learner, p.id, "plan", run);
  });
}

// behind: under half of what the days gone by ask for; ahead: nothing left to do
export function paceOf(tasks, plan, now = Date.now()) {
  const gone = Math.min(1, (now - plan.starts_at) / (plan.ends_at - plan.starts_at));
  const done = completion(tasks);
  const open = tasks.filter((t) => t.status === "active" && !t.finished);
  return !open.length ? "ahead" : done < gone * 0.5 ? "behind" : "on track";
}

async function checkWeek(learner, settings, plan) {
  const tasks = await measuredTasks(plan.id, learner);
  const pace = paceOf(tasks, plan);
  if (pace === "on track" || !tasks.some((t) => t.status === "active")) {         // nothing to change, so no Claude call
    await pool.query("UPDATE learning_plans SET checked_at = now(), checks = checks || $2::jsonb WHERE id = $1",
      [plan.id, JSON.stringify([{ at: new Date(), pace, planner: "rules", note: "", changes: [] }])]);
    return;
  }
  const data = await overview(learner, settings);
  // a learner who finished early may be given a little more than the week's budget
  const budget = pace === "ahead" ? Math.max(plan.budget_min, tasks.reduce((n, t) => n + (t.status === "active" ? t.minutes : 0), 0)) + Math.max(10, Math.round(plan.budget_min * 0.2)) : plan.budget_min;
  const { draft, run } = await makeDraft({ kind: "check", learner, settings, data, budget, plan, tasks, pace, useAi: await aiAllowed(learner) });
  const changes = [
    ...draft.tasks.filter((t) => t.changed).map((t) => ({ what: t.status === "dropped" ? `Removed “${t.title}”` : `“${t.title}” now needs ${t.target}`, why: t.changed })),
    ...draft.added.map((t) => ({ what: `Added “${t.title}”`, why: t.why })),
  ];
  await transaction(async (db) => {
    const { rowCount } = await db.query("UPDATE learning_plans SET checked_at = now(), checks = checks || $2::jsonb WHERE id = $1 AND status = 'active'",
      [plan.id, JSON.stringify([{ at: new Date(), pace, planner: run.planner, note: draft.note, changes }])]);
    if (!rowCount) return;                                         // the learner stopped the plan meanwhile
    await draft.save(db, plan.id, "check");
    await logRun(db, learner, plan.id, "check", run);
  });
}

// What this learner's plan needs now: 'plan', 'check' or null
export function needs(settings, plan, now = Date.now()) {
  if (!settings?.auto) return null;
  if (!plan || plan.ends_at <= now) return "plan";
  if (!plan.checked_at && now - plan.starts_at >= CHECK_AFTER_DAYS * 86400e3) return "check";
  return null;
}

// Runs whatever is due (or a new plan, with force). The claim on plan_settings keeps it to one run at a time per
// learner, across tabs and server instances; a claim older than 10 minutes belongs to a run that died.
export async function runDue(learner, { force = false } = {}) {
  const [settings] = await q(`UPDATE plan_settings SET running_since = now() WHERE learner_id = $1
    AND (running_since IS NULL OR running_since < now() - interval '10 minutes') RETURNING *`, [learner.id]);
  if (!settings) return false;
  try {
    const plan = await activePlan(learner.id);
    const what = force ? "plan" : needs(settings, plan);
    if (what === "plan") await runAs(learner.user_id, () => planWeek(learner, settings));
    else if (what === "check") await runAs(learner.user_id, () => checkWeek(learner, settings, plan));
    return !!what;
  } finally {
    await pool.query("UPDATE plan_settings SET running_since = NULL WHERE learner_id = $1", [learner.id]);
  }
}

// Every 15 minutes: plans that ended and weeks that are due their check, for learners seen in the last two weeks.
export async function tick() {
  const rows = await q(`SELECT u.*, l.id AS learner_id FROM plan_settings s JOIN learners l ON l.id = s.learner_id JOIN users u ON u.id = l.user_id
      LEFT JOIN learning_plans p ON p.learner_id = l.id AND p.status = 'active'
    WHERE s.auto AND l.last_seen > now() - make_interval(days => $1)
      AND (p.id IS NULL OR p.ends_at <= now() OR (p.checked_at IS NULL AND p.starts_at <= now() - make_interval(days => $2)))
    ORDER BY p.ends_at NULLS FIRST LIMIT 50`, [ACTIVE_DAYS, CHECK_AFTER_DAYS]);
  for (const user of rows) await runDue(learnerOf(user)).catch((e) => console.error("weekly plan failed:", e));     // one at a time
  return rows.length;
}
let busy = false;
export function startScheduler() {
  if (/^(off|false|0|no)$/i.test(process.env.PLAN_SCHEDULER || "on")) return;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await tick(); } catch (e) { console.error("weekly plan scheduler:", e.message); } finally { busy = false; }
  }, 15 * 60_000).unref();
}
