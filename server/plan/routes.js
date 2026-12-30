// /api/plan: the learner's weekly plan. Mounted after gateApi, so req.user is signed in; every query is by their learner id.
import express from "express";
import { pool } from "../../db/pool.js";
import { completion, skillNames } from "./data.js";
import { activePlan, goalNow, learnerOf, measuredTasks, needs, runDue } from "./service.js";

export const planRouter = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
const failed = new Map();       // learner id → when their last run failed, so the page can say so

// Starts a run without making the request wait; the page polls GET /api/plan until running is false
function kick(learner, opts) {
  failed.delete(learner.id);
  runDue(learner, opts).catch((e) => { failed.set(learner.id, Date.now()); console.error("weekly plan failed:", e); });
}

planRouter.get("/", async (req, res, next) => {
  try {
    const learner = learnerOf(req.user);
    const { rows: [settings] } = await pool.query("SELECT * FROM plan_settings WHERE learner_id = $1", [learner.id]);
    const plan = await activePlan(learner.id);
    const due = needs(settings, plan);
    let running = !!settings?.running_since && Date.now() - settings.running_since < 10 * 60_000;
    const broke = failed.has(learner.id) && Date.now() - failed.get(learner.id) < 60_000;
    if (due && !running && !broke) { kick(learner); running = true; }
    const [tasks, history, skills] = await Promise.all([
      plan ? measuredTasks(plan.id, learner) : [],
      pool.query("SELECT week_no, goal, result, planner, starts_at, finished_at FROM learning_plans WHERE learner_id = $1 AND status = 'finished' ORDER BY starts_at DESC LIMIT 12", [learner.id]).then((r) => r.rows),
      skillNames(),
    ]);
    const { rows: [run] } = plan ? await pool.query("SELECT steps FROM plan_runs WHERE plan_id = $1 AND kind = 'plan' ORDER BY id DESC LIMIT 1", [plan.id]) : { rows: [] };
    res.json({
      settings: settings && { minutes: settings.minutes_per_day, level: settings.level, aim: settings.aim, auto: settings.auto },
      running, failed: broke, history,
      plan: plan && {
        id: plan.id, week: plan.week_no, planner: plan.planner, budget: plan.budget_min, starts_at: plan.starts_at, ends_at: plan.ends_at,
        goal: { ...plan.goal, ...(plan.goal.skill ? { skill_name: skills.get(plan.goal.skill) } : {}), now: await goalNow(plan, learner) },
        review: plan.review, changes: plan.changes, note: plan.note, checks: plan.checks, completion: completion(tasks),
        tasks: tasks.filter((t) => t.status !== "dropped").map(({ id, kind, title, why, items, target, minutes, status, added_by, done, correct, finished }) => ({ id, kind, title, why, items, target, minutes, status, added_by, done, correct, finished })),
        lookups: (run?.steps || []).filter((s) => s.ok).map((s) => s.tool),
      },
    });
  } catch (e) { next(e); }
});

const settingsFrom = (body) => {
  const minutes = Number(body?.minutes), level = Number(body?.level);
  if (![10, 20, 40, 60].includes(minutes) || ![2, 3, 4].includes(level)) return null;
  const aim = typeof body.aim === "string" ? body.aim.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  return [minutes, level, aim || null];
};

// body: { minutes: 10|20|40|60, level: 2|3|4, aim? } → switches weekly plans on and makes the first one.
// With a plan already running it only saves the settings; they apply from the next plan.
planRouter.post("/start", async (req, res, next) => {
  const s = settingsFrom(req.body);
  if (!s) return res.status(400).json({ error: "minutes (10, 20, 40 or 60) and level (2, 3 or 4) required" });
  try {
    const learner = learnerOf(req.user);
    await pool.query(`INSERT INTO plan_settings (learner_id, minutes_per_day, level, aim) VALUES ($1,$2,$3,$4)
      ON CONFLICT (learner_id) DO UPDATE SET minutes_per_day = $2, level = $3, aim = $4, auto = true, updated_at = now()`, [learner.id, ...s]);
    const plan = await activePlan(learner.id);
    if (!plan) kick(learner);
    res.status(202).json({ ok: true, running: !plan });
  } catch (e) { next(e); }
});

// Make this week's plan again (new settings, or it didn't suit). The old one is closed.
planRouter.post("/again", async (req, res, next) => {
  try {
    const learner = learnerOf(req.user);
    const { rowCount } = await pool.query("SELECT 1 FROM plan_settings WHERE learner_id = $1 AND auto", [learner.id]);
    if (!rowCount) return res.status(409).json({ error: "Weekly plans are off." });
    kick(learner, { force: true });
    res.status(202).json({ ok: true, running: true });
  } catch (e) { next(e); }
});

// Weekly plans off. Words already added and past weeks stay.
planRouter.post("/stop", async (req, res, next) => {
  try {
    const id = req.user.learner_id;
    await pool.query("UPDATE plan_settings SET auto = false, updated_at = now() WHERE learner_id = $1", [id]);
    await pool.query("UPDATE learning_plans SET status = 'stopped', finished_at = now() WHERE learner_id = $1 AND status = 'active'", [id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// body: { skipped: true|false } — the planner sees skipped tasks when it plans the next week
planRouter.post("/tasks/:id/skip", async (req, res, next) => {
  if (!UUID.test(req.params.id) || typeof req.body?.skipped !== "boolean") return res.status(400).json({ error: "skipped (true or false) required" });
  try {
    const { rowCount } = await pool.query(`UPDATE plan_tasks t SET status = $3 FROM learning_plans p
      WHERE t.id = $1 AND p.id = t.plan_id AND p.learner_id = $2 AND p.status = 'active' AND t.status <> 'dropped'`,
      [req.params.id, req.user.learner_id, req.body.skipped ? "skipped" : "active"]);
    if (!rowCount) return res.status(404).json({ error: "task not found" });
    res.json({ ok: true });
  } catch (e) { next(e); }
});
