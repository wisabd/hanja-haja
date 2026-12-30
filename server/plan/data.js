// Weekly plan: everything read from the learner's own data. No AI in this file.
//   overview()       what the planner is given: cards, TOPIK answers by question type, role-play slips, past weeks
//   measureTasks()   how far each task is, counted from the tables the app already fills
//   measureGoal()    the goal's number, e.g. accuracy on one question type since the plan began
import { pool } from "../../db/pool.js";
import { SCENARIOS } from "../roleplay/agent.js";
import { MONTHLY_MESSAGES } from "../roleplay/billing.js";

const q = (sql, params) => pool.query(sql, params).then((r) => r.rows);
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);

// ------------------------------------------------------------- question types
// A skill is a section plus the number its block starts with: 'R5' = Reading "5. Context questions".
const SKILL = "section || split_part(block, '.', 1)";
// Official listening papers come without their audio, so listening practice is taken from the app's own sets.
const PLAYABLE = "answer IS NOT NULL AND section <> 'W' AND (section = 'R' OR source = 'practice')";
const SECTION = { L: "Listening", R: "Reading" };
let skills = null;
export async function skillNames() {
  if (!skills) {
    const rows = await q(`SELECT ${SKILL} AS id, section, min(block) AS block FROM exam_questions WHERE section <> 'W' AND block ~ '^[0-9]+\\.' GROUP BY 1, 2 ORDER BY 1`);
    skills = new Map(rows.map((r) => [r.id, `${SECTION[r.section]}: ${r.block.replace(/^\d+\.\s*/, "")}`]));
  }
  return skills;
}

// Questions of one type the learner has not answered yet. Easier papers' order is kept: set by set, by number.
export const freshQuestions = (learnerId, skill, limit) => q(
  `SELECT id, exam_no, number, source FROM exam_questions WHERE ${SKILL} = $2 AND ${PLAYABLE}
     AND NOT EXISTS (SELECT 1 FROM question_attempts a WHERE a.learner_id = $1 AND a.question_id = exam_questions.id)
   ORDER BY source DESC, exam_no, number LIMIT $3`, [learnerId, skill, limit]);

// ------------------------------------------------------------- goal metrics
export const METRICS = {
  words_known: "words graded Good or Easy on flashcards (a running total)",
  accuracy: "percent right on one question type this week",
  slips: "slips of one type per 10 role-play messages this week (lower is better)",
  study_days: "days studied this week",
};
export const lowerIsBetter = (metric) => metric === "slips";

// { value, n }: n = how many answers or messages the number rests on (null when that doesn't apply)
export async function measureGoal(goal, learner, from, to = null) {
  const span = [from, to];
  if (goal.metric === "words_known") {
    const [r] = await q("SELECT count(*)::int AS v FROM card_reviews WHERE learner_id = $1 AND grade >= 3", [learner.id]);
    return { value: r.v, n: null };
  }
  if (goal.metric === "accuracy") {
    const [r] = await q(`SELECT count(*)::int AS n, count(*) FILTER (WHERE a.correct)::int AS ok
      FROM question_attempts a JOIN exam_questions e ON e.id = a.question_id
      WHERE a.learner_id = $1 AND a.correct IS NOT NULL AND ${SKILL} = $2
        AND ($3::timestamptz IS NULL OR a.updated_at >= $3) AND ($4::timestamptz IS NULL OR a.updated_at < $4)`, [learner.id, goal.skill, ...span]);
    return { value: pct(r.ok, r.n), n: r.n };
  }
  if (goal.metric === "slips") {
    const [r] = await q(`SELECT count(*)::int AS n, count(*) FILTER (WHERE $2 = ANY(issue_types))::int AS bad FROM roleplay_turns
      WHERE user_id = $1 AND kind = 'turn' AND ($3::timestamptz IS NULL OR created_at >= $3) AND ($4::timestamptz IS NULL OR created_at < $4)`, [learner.user_id, goal.issue, ...span]);
    return { value: r.n ? Math.round((r.bad / r.n) * 100) / 10 : null, n: r.n };
  }
  const [r] = await q(`SELECT count(*)::int AS v FROM study_days WHERE learner_id = $1 AND ($2::timestamptz IS NULL OR day >= $2::timestamptz::date) AND ($3::timestamptz IS NULL OR day < $3::timestamptz::date)`, [learner.id, ...span]);
  return { value: r.v, n: null };
}

// A percentage or a rate needs a few answers behind it before it says anything
export const MIN_EVIDENCE = 5;
export function goalMet(goal, m) {
  if (m.value == null || (m.n != null && m.n < MIN_EVIDENCE)) return null;     // not enough evidence either way
  return lowerIsBetter(goal.metric) ? m.value <= goal.target : m.value >= goal.target;
}

// ------------------------------------------------------------- task progress
// Adds progress to each task: { done, correct, finished } and marks its items done.
export async function measureTasks(tasks, learner) {
  const keysOf = (kinds) => [...new Set(tasks.filter((t) => kinds.includes(t.kind)).flatMap((t) => t.items.map((i) => i.key)))];
  const rowsFor = (kinds, sql, id = learner.id) => { const k = keysOf(kinds); return k.length ? q(sql, [id, k]) : []; };
  const [cards, answers, grammar, talks, roots] = await Promise.all([
    rowsFor(["new_words", "review_words"], "SELECT word_key AS key, updated_at AS at, grade >= 3 AS ok FROM card_reviews WHERE learner_id = $1 AND word_key = ANY($2)"),
    rowsFor(["questions"], "SELECT question_id AS key, updated_at AS at, correct AS ok FROM question_attempts WHERE learner_id = $1 AND question_id = ANY($2) AND correct IS NOT NULL"),
    rowsFor(["grammar"], "SELECT level || '|' || pattern AS key, learned_at AS at, true AS ok FROM grammar_learned WHERE learner_id = $1 AND level || '|' || pattern = ANY($2)"),
    // the latest finished conversation per scenario
    rowsFor(["roleplay"], `SELECT DISTINCT ON (scenario_id) scenario_id AS key, finished_at AS at, true AS ok, (summary->>'etiquette_score')::int AS score
      FROM roleplay_sessions WHERE user_id = $1 AND scenario_id = ANY($2) AND status = 'finished' ORDER BY scenario_id, finished_at DESC`, learner.user_id),
    rowsFor(["root"], "SELECT item_key AS key, updated_at AS at, grade >= 3 AS ok FROM recall_reviews WHERE learner_id = $1 AND mode = 'root' AND item_key = ANY($2)"),
  ]);
  const map = (rows) => new Map(rows.map((r) => [r.key, r]));
  const by = { new_words: map(cards), review_words: map(cards), questions: map(answers), grammar: map(grammar), roleplay: map(talks), root: map(roots) };
  return tasks.map((t) => {
    const items = t.items.map((i) => {
      const r = by[t.kind].get(i.key);
      if (!r || !(r.at >= t.created_at)) return { ...i, done: false };         // only work done since the task was set counts
      return { ...i, done: true, ok: r.ok, ...(r.score ? { score: r.score } : {}) };
    });
    const done = items.filter((i) => i.done).length;
    return { ...t, items, done, correct: items.filter((i) => i.done && i.ok).length, finished: done >= t.target };
  });
}

// Share of the week's planned minutes that were done, 0–1. Skipped tasks count as not done; dropped ones don't count.
export function completion(tasks) {
  const live = tasks.filter((t) => t.status !== "dropped");
  const all = live.reduce((n, t) => n + t.minutes, 0);
  return all ? live.reduce((n, t) => n + t.minutes * Math.min(1, t.done / t.target), 0) / all : 0;
}

// ------------------------------------------------------------- what the planner sees
export const roleplayOn = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

export async function overview(learner, settings) {
  const names = await skillNames();
  const [[cards], weak, answered, fresh, grammar, [talk], slips, examples, scenes, [{ days }], past] = await Promise.all([
    q(`SELECT count(*)::int AS studied, count(*) FILTER (WHERE grade >= 3)::int AS known, count(*) FILTER (WHERE due <= current_date)::int AS due_now,
        count(*) FILTER (WHERE updated_at > now() - interval '7 days')::int AS graded_last_7_days FROM card_reviews WHERE learner_id = $1`, [learner.id]),
    q(`SELECT w.key, w.meaning, c.grade, c.reviews, c.due <= current_date AS due_now FROM card_reviews c JOIN words w ON w.key = c.word_key
       WHERE c.learner_id = $1 AND c.grade <= 2 ORDER BY c.grade, c.reviews DESC, w.key LIMIT 25`, [learner.id]),
    q(`SELECT ${SKILL} AS skill, count(*)::int AS answered, count(*) FILTER (WHERE a.correct)::int AS correct,
        count(*) FILTER (WHERE a.updated_at > now() - interval '14 days')::int AS recent
       FROM question_attempts a JOIN exam_questions e ON e.id = a.question_id WHERE a.learner_id = $1 AND a.correct IS NOT NULL AND e.section <> 'W' GROUP BY 1`, [learner.id]),
    q(`SELECT ${SKILL} AS skill, count(*)::int AS n FROM exam_questions WHERE ${PLAYABLE} AND block ~ '^[0-9]+\\.'
        AND NOT EXISTS (SELECT 1 FROM question_attempts a WHERE a.learner_id = $1 AND a.question_id = exam_questions.id) GROUP BY 1`, [learner.id]),
    q(`SELECT g.level, count(*)::int AS total, count(l.pattern)::int AS learned FROM grammar_patterns g
        LEFT JOIN grammar_learned l ON l.learner_id = $1 AND l.level = g.level AND l.pattern = g.pattern GROUP BY 1 ORDER BY 1`, [learner.id]),
    q(`SELECT count(*) FILTER (WHERE kind = 'turn' AND created_at > now() - interval '60 days')::int AS messages,
        count(*) FILTER (WHERE kind IN ('turn','hint') AND created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::int AS used
       FROM roleplay_turns WHERE user_id = $1`, [learner.user_id]),
    q(`SELECT t AS type, count(*)::int AS n FROM roleplay_turns, unnest(issue_types) t
       WHERE user_id = $1 AND created_at > now() - interval '60 days' GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 8`, [learner.user_id]),
    q(`SELECT i->>'type' AS type, left(i->>'quote', 80) AS wrote, left(t.note->>'natural_alternative', 120) AS better
       FROM roleplay_turns t, jsonb_array_elements(t.note->'issues') i
       WHERE t.user_id = $1 AND t.kind = 'turn' AND t.created_at > now() - interval '60 days' AND jsonb_typeof(t.note->'issues') = 'array' ORDER BY t.id DESC LIMIT 8`, [learner.user_id]),
    q(`SELECT scenario_id AS id, max((summary->>'etiquette_score')::int) AS best FROM roleplay_sessions WHERE user_id = $1 AND status = 'finished' GROUP BY 1`, [learner.user_id]),
    q("SELECT count(*)::int AS days FROM study_days WHERE learner_id = $1 AND day > current_date - 14", [learner.id]),
    q(`SELECT id, week_no, goal, result, budget_min, status FROM learning_plans WHERE learner_id = $1 AND status = 'finished' ORDER BY starts_at DESC LIMIT 4`, [learner.id]),
  ]);
  const old = past.length ? await q("SELECT plan_id, kind, title, status, target, result FROM plan_tasks WHERE plan_id = ANY($1) ORDER BY position", [past.map((p) => p.id)]) : [];
  const ans = new Map(answered.map((r) => [r.skill, r])), left = new Map(fresh.map((r) => [r.skill, r.n]));
  return {
    learner: { level: `TOPIK ${settings.level}`, minutes_per_day: settings.minutes_per_day, aim: settings.aim || null, days_studied_in_last_14: days },
    flashcards: { ...cards, weak_words: weak },
    topik_questions: [...names].map(([skill, name]) => {
      const a = ans.get(skill);
      return { skill, name, answered: a?.answered || 0, percent_right: a ? pct(a.correct, a.answered) : null, answered_last_14_days: a?.recent || 0, unanswered_left: left.get(skill) || 0 };
    }),
    grammar: grammar.map((g) => ({ list: `TOPIK ${g.level}`, learned: g.learned, total: g.total })),
    roleplay: {
      available: roleplayOn(), messages_left_this_month: learner.owner ? 999 : Math.max(0, MONTHLY_MESSAGES - talk.used),
      messages_last_60_days: talk.messages, slips_last_60_days: slips, recent_slips: examples, finished_scenarios: scenes,
    },
    past_weeks: past.map((p) => ({
      week: p.week_no, status: p.status, goal: p.goal.headline, metric: p.goal.metric, baseline: p.goal.baseline, target: p.goal.target,
      result: p.result?.goal?.value ?? null, goal_met: p.result?.goal?.met ?? null, percent_of_plan_done: p.result ? Math.round(p.result.completion * 100) : null, budget_minutes: p.budget_min,
      tasks: old.filter((t) => t.plan_id === p.id).map((t) => ({ kind: t.kind, title: t.title, done: `${t.result?.done ?? 0}/${t.target}`, correct: t.result?.correct ?? null, ...(t.status !== "active" ? { status: t.status } : {}) })),
    })),
  };
}

export const scenarioList = () => SCENARIOS.map((s) => ({ id: s.id, title: s.title, level: s.level, with: s.agent.role_en, etiquette: s.etiquette }));
