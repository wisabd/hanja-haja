// Weekly plan, end to end against a real Postgres and a stand-in Claude (tools/mock-claude.js).
//   TEST_DATABASE_URL=postgres://… npm test      (a throwaway database that already holds the content: npm run db:setup)
// Weeks pass by moving timestamps back, so three weeks run in seconds.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

if (!process.env.TEST_DATABASE_URL) { console.log("Set TEST_DATABASE_URL to run the weekly plan tests."); process.exit(0); }
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.AI_DAILY_BUDGET_USD = "off";          // the day's spending is one shared counter; safety.test.js tests the cap
process.env.ANTHROPIC_BASE_URL = "http://localhost:4019";
process.env.ANTHROPIC_API_KEY = "mock";
delete process.env.ANTHROPIC_AUTH_TOKEN;

const { pool } = await import("../db/pool.js");
const { runDue, activePlan, measuredTasks, budgetFor, needs, tick } = await import("../server/plan/service.js");
const { Draft } = await import("../server/plan/draft.js");
const q = (sql, p) => pool.query(sql, p).then((r) => r.rows);

let mock, n = 0;
const users = [];
before(async () => {
  mock = spawn(process.execPath, [fileURLToPath(new URL("../tools/mock-claude.js", import.meta.url))], { env: { ...process.env, MOCK_PORT: "4019", MOCK_DELAY: "60" } });
  await new Promise((ok) => mock.stdout.once("data", ok));
});
after(async () => {
  mock.kill();
  await q("DELETE FROM users WHERE id = ANY($1)", [users]);
  await pool.end();
});

async function newLearner({ level = 3, minutes = 20 } = {}) {
  const tag = `plan-test-${process.pid}-${n++}`;
  const [u] = await q("INSERT INTO users (email, password_hash, pay_code) VALUES ($1, 'x', $1) RETURNING id", [tag]);
  users.push(u.id);
  const [l] = await q("INSERT INTO learners (user_id) VALUES ($1) RETURNING id", [u.id]);
  await q("INSERT INTO plan_settings (learner_id, minutes_per_day, level) VALUES ($1,$2,$3)", [l.id, minutes, level]);
  return { id: l.id, user_id: u.id, owner: false };
}
const answer = (l, ids, right) => q(`INSERT INTO question_attempts (learner_id, question_id, choice, correct) SELECT $1, x, 1, ord <= $3 FROM unnest($2::text[]) WITH ORDINALITY AS t(x, ord)
  ON CONFLICT (learner_id, question_id) DO UPDATE SET correct = EXCLUDED.correct, updated_at = now()`, [l.id, ids, right]);
const grade = (l, keys, g) => q(`INSERT INTO card_reviews (learner_id, word_key, grade, due) SELECT $1, unnest($2::text[]), $3::int, current_date + 5
  ON CONFLICT (learner_id, word_key) DO UPDATE SET grade = EXCLUDED.grade, reviews = card_reviews.reviews + 1, updated_at = now()`, [l.id, keys, g]);
// moves everything this learner has done `days` into the past
async function daysPass(l, days) {
  const back = (table, cols, where) => q(`UPDATE ${table} SET ${cols.map((c) => `${c} = ${c} - make_interval(days => $2)`).join(", ")} WHERE ${where}`, [l.id, days]);
  await back("learning_plans", ["starts_at", "ends_at"], "learner_id = $1");
  await back("plan_tasks", ["created_at"], "plan_id IN (SELECT id FROM learning_plans WHERE learner_id = $1)");
  await back("question_attempts", ["updated_at"], "learner_id = $1");
  await back("card_reviews", ["updated_at"], "learner_id = $1");
  await back("plan_runs", ["created_at"], "learner_id = $1");
}
const task = (tasks, kind) => tasks.find((t) => t.kind === kind);
const ids = (t) => t.items.map((i) => i.key);

test("three weeks: plan, act, measure, change", async () => {
  const l = await newLearner();
  const r5 = (await q("SELECT id FROM exam_questions WHERE section = 'R' AND block LIKE '5.%' ORDER BY id LIMIT 10")).map((r) => r.id);
  await answer(l, r5, 4);                                                    // 40% right on R5
  await grade(l, ["가게", "가격"], 1);
  await daysPass(l, 1);

  // week 1
  assert.equal(await runDue(l), true);
  let p = await activePlan(l.id);
  assert.equal(p.planner, "claude");
  assert.deepEqual([p.week_no, p.goal.metric, p.goal.skill, p.goal.baseline, p.goal.target], [1, "accuracy", "R5", 40, 50]);
  let tasks = await measuredTasks(p.id, l);
  assert.ok(tasks.reduce((s, t) => s + t.minutes, 0) <= p.budget_min, "fits the budget");
  assert.ok(ids(task(tasks, "questions")).every((id) => !r5.includes(id)), "only unanswered questions");
  // it acted in the app: words in My words, hard words due now
  const saved = (await q("SELECT word_key FROM saved_words WHERE learner_id = $1 AND source = 'plan'", [l.id])).map((r) => r.word_key);
  assert.deepEqual(saved.sort(), ids(task(tasks, "new_words")).sort());
  assert.equal((await q("SELECT count(*)::int AS n FROM card_reviews WHERE learner_id = $1 AND due <= current_date", [l.id]))[0].n, 2);
  // the refused call (60 questions) went back to the model and was corrected
  const [run] = await q("SELECT * FROM plan_runs WHERE plan_id = $1", [p.id]);
  assert.ok(run.steps.some((s) => s.tool === "add_questions" && !s.ok) && run.steps.some((s) => s.tool === "add_questions" && s.ok));
  assert.ok(Number(run.cost_usd) > 0);
  assert.equal(await runDue(l), false, "nothing is due straight after planning");

  // nothing done by day 3: the check makes the week smaller
  await daysPass(l, 3);
  assert.equal(await runDue(l), true);
  p = await activePlan(l.id);
  assert.equal(p.checks[0].pace, "behind");
  assert.equal(p.checks[0].changes.length, 1);
  assert.equal(await runDue(l), false, "one check a week");

  // the learner does the questions, 8 of 10 right, and the words
  tasks = await measuredTasks(p.id, l);
  await answer(l, ids(task(tasks, "questions")), 8);
  await grade(l, ids(task(tasks, "new_words")), 3);
  tasks = await measuredTasks(p.id, l);
  assert.equal(task(tasks, "questions").correct, 8);
  assert.ok(task(tasks, "new_words").finished);

  // week 2 is built on week 1's result
  await daysPass(l, 5);
  assert.equal(needs({ auto: true }, await activePlan(l.id)), "plan");
  await runDue(l);
  const [w1] = await q("SELECT * FROM learning_plans WHERE learner_id = $1 AND week_no = 1", [l.id]);
  assert.equal(w1.status, "finished");
  assert.deepEqual(w1.result.goal, { value: 80, n: 10, met: true });
  p = await activePlan(l.id);
  assert.equal(p.week_no, 2);
  assert.equal(p.goal.baseline, 60, "12 of 20 right so far");
  assert.match(p.review, new RegExp(`${Math.round(w1.result.completion * 100)}%`));

  // week 3 after a week with nothing done: half the minutes
  await daysPass(l, 8);
  await runDue(l);
  p = await activePlan(l.id);
  assert.equal(p.week_no, 3);
  assert.equal(p.budget_min, 60);
});

test("a finished week gets a little more at the check", async () => {
  const l = await newLearner({ level: 2, minutes: 10 });
  await runDue(l);
  const p = await activePlan(l.id);
  for (const t of await measuredTasks(p.id, l)) {
    if (t.kind === "questions") await answer(l, ids(t), 9);
    else if (t.kind.endsWith("_words")) await grade(l, ids(t), 3);
    else await q("UPDATE plan_tasks SET status = 'skipped' WHERE id = $1", [t.id]);
  }
  await q("UPDATE learning_plans SET starts_at = starts_at - interval '3 days', ends_at = ends_at - interval '3 days' WHERE id = $1", [p.id]);
  await runDue(l);
  const after = await activePlan(l.id);
  assert.equal(after.checks[0].pace, "ahead");
  assert.ok((await measuredTasks(p.id, l)).some((t) => t.added_by === "check" && t.kind === "root"));
});

test("when Claude stops halfway, the rules make the plan and nothing of the half-made one is kept", async () => {
  const l = await newLearner();
  await q("UPDATE plan_settings SET aim = 'mock: cut off' WHERE learner_id = $1", [l.id]);
  await runDue(l);
  const p = await activePlan(l.id), tasks = await measuredTasks(p.id, l);
  assert.equal(p.planner, "rules");
  assert.ok(tasks.length >= 3 && tasks.reduce((s, t) => s + t.minutes, 0) <= p.budget_min);
  const [run] = await q("SELECT * FROM plan_runs WHERE plan_id = $1", [p.id]);
  assert.match(run.error, /max_tokens/);
  assert.ok(run.used_ai && Number(run.cost_usd) > 0, "the failed attempt is still in the cost log");
  const saved = (await q("SELECT word_key FROM saved_words WHERE learner_id = $1", [l.id])).map((r) => r.word_key);
  assert.deepEqual(saved.sort(), ids(task(tasks, "new_words")).sort());
});

test("after the weekly AI allowance the rules plan", async () => {
  const l = await newLearner();
  await q("INSERT INTO plan_runs (learner_id, kind, planner, used_ai) SELECT $1, 'plan', 'claude', true FROM generate_series(1, 4)", [l.id]);
  await runDue(l);
  assert.equal((await activePlan(l.id)).planner, "rules");
});

test("two requests at once make one plan, and stopping mid-run keeps it stopped", async () => {
  const l = await newLearner();
  await Promise.all([runDue(l), runDue(l), runDue(l)]);
  assert.equal((await q("SELECT count(*)::int AS n FROM learning_plans WHERE learner_id = $1", [l.id]))[0].n, 1);
  const m = await newLearner();
  const running = runDue(m);
  await new Promise((ok) => setTimeout(ok, 30));
  await q("UPDATE plan_settings SET auto = false WHERE learner_id = $1", [m.id]);
  await running;
  assert.equal(await activePlan(m.id), null);
});

test("the scheduler plans for recent learners only", async () => {
  const here = await newLearner(), away = await newLearner();
  await q("UPDATE learners SET last_seen = now() - interval '20 days' WHERE id = $1", [away.id]);
  await tick();
  assert.ok(await activePlan(here.id));
  assert.equal(await activePlan(away.id), null);
});

test("the draft refuses what the learner can't use", async () => {
  const l = await newLearner();
  await grade(l, ["가게"], 3);
  const d = new Draft({ learner: l, budget: 30, messagesLeft: 5 });
  const no = (fn, re) => assert.rejects(fn, re);
  await no(() => d.addNewWords({ keys: ["가게"], title: "x", why: "y" }), /Already studied/);
  await no(() => d.addNewWords({ keys: ["없는말"], title: "x", why: "y" }), /Not word keys/);
  await no(() => d.addReviewWords({ keys: ["가격"], title: "x", why: "y" }), /never studied/);
  await no(() => d.addQuestions({ skill: "R5", count: 25, why: "y" }), /only 30 are left/);
  await no(() => d.addRoleplay({ scenario_id: "cafe-order", focus: "x", why: "y" }), /5 role-play messages left/);
  await no(() => d.setGoal({ headline: "x", why: "y", metric: "words_known", target: 1 }), /no improvement/);
  await no(() => d.setGoal({ headline: "x", why: "y", metric: "words_known", target: 900 }), /out of reach/);
  assert.throws(() => d.finish({ note: "x" }), /set_goal/);
  await d.setGoal({ headline: "x", why: "y", metric: "accuracy", skill: "R5", target: 60 });
  await d.addQuestions({ skill: "R1", count: 5, why: "y" });
  assert.throws(() => d.finish({ note: "x" }), /no task practises it/);
});

test("the week's minutes follow what was done", () => {
  const s = { minutes_per_day: 20 };
  assert.deepEqual([null, 0.1, 0.5, 0.8, 1].map((x) => budgetFor(s, x)), [120, 60, 90, 120, 138]);
});
