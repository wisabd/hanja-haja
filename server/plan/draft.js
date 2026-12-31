// A plan being written. The agent (or the rule planner) can only change a plan through these methods, and every one
// checks its input against the database and the week's time budget. A refused call throws a Refused error whose message
// goes back to the model, so it can fix the call. Nothing touches the learner's account until save() runs, in one
// transaction, so a run that fails halfway leaves no trace.
import { pool } from "../../db/pool.js";
import { scenarioById } from "../roleplay/agent.js";
import { METRICS, freshQuestions, lowerIsBetter, measureGoal, roleplayOn, skillNames } from "./data.js";

export class Refused extends Error {}
const refuse = (msg) => { throw new Refused(msg); };
const q = (sql, params) => pool.query(sql, params).then((r) => r.rows);

export const MINUTES = { new_words: 1.5, review_words: 0.5, questions: 1.5, grammar: 5, roleplay: 12, root: 6 };   // per item
export const ROLEPLAY_MESSAGES = 8;       // a conversation needs about this many messages
const MAX_TASKS = 7;
export const ISSUES = ["grammar", "particle", "conjugation", "speech_level", "honorific", "humble_form", "address_term", "directness", "set_phrase", "word_choice", "spelling_spacing", "naturalness"];

const text = (v, max, what) => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (!s) refuse(`${what} is required.`);
  return s.slice(0, max);
};
const keyList = (v, max) => {
  const keys = [...new Set((Array.isArray(v) ? v : []).filter((k) => typeof k === "string"))];
  if (!keys.length) refuse("Give at least one key.");
  if (keys.length > max) refuse(`At most ${max} at a time.`);
  return keys;
};

export class Draft {
  // existing = tasks already in the plan (mid-week check); goal is then fixed
  constructor({ learner, budget, messagesLeft, tasks = [], goal = null, check = false }) {
    Object.assign(this, { learner, budget, messagesLeft, tasks: tasks.map((t) => ({ ...t })), goal, check, added: [], done: false });
    // At the mid-week check the learner may already have skipped every task behind the goal. Then the check
    // must not insist on one: the goal is fixed, and a learner who is behind gets no new work.
    this.needsGoalTask = !check || this.live.some((t) => this.serves(t));
  }
  get live() { return [...this.tasks.filter((t) => t.status === "active"), ...this.added]; }
  get minutes() { return this.live.reduce((n, t) => n + t.minutes, 0); }
  get room() { return this.budget - this.minutes; }
  state() { return `Planned ${this.minutes} of ${this.budget} minutes, ${this.live.length} tasks.`; }

  add(kind, { title, why, items, detail = {} }) {
    if (this.live.length >= MAX_TASKS) refuse(`The plan already has ${MAX_TASKS} tasks. Remove one first.`);
    const minutes = Math.max(1, Math.round(items.length * MINUTES[kind]));
    if (minutes > this.room) refuse(`That takes about ${minutes} minutes and only ${this.room} are left of ${this.budget}. Use fewer items or remove a task.`);
    const used = new Set(this.live.filter((t) => t.kind === kind || (kind.endsWith("_words") && t.kind.endsWith("_words"))).flatMap((t) => t.items.map((i) => i.key)));
    const twice = items.find((i) => used.has(i.key));
    if (twice) refuse(`${twice.key} is already in the plan.`);
    this.added.push({ kind, title, why: text(why, 240, "why"), items, detail, target: items.length, minutes, status: "active" });
    return `Added "${title}" (${minutes} min). ${this.state()}`;
  }

  // ---------------------------------------------------------------- goal
  async setGoal({ headline, why, metric, skill, issue, target }) {
    if (this.check) refuse("The goal stays the same until the week ends.");
    if (!METRICS[metric]) refuse(`metric must be one of ${Object.keys(METRICS).join(", ")}.`);
    if (metric === "accuracy" && !(await skillNames()).has(skill)) refuse("accuracy needs a skill id such as R5.");
    if (metric === "slips" && !ISSUES.includes(issue)) refuse(`slips needs an issue: ${ISSUES.join(", ")}.`);
    const t = Number(target);
    if (!Number.isFinite(t) || t < 0) refuse("target must be a number.");
    const goal = { headline: text(headline, 120, "headline"), why: text(why, 300, "why"), metric, target: metric === "slips" ? Math.round(t * 10) / 10 : Math.round(t),
      ...(metric === "accuracy" ? { skill } : {}), ...(metric === "slips" ? { issue } : {}) };
    // baseline: accuracy = every earlier answer of that type, slips = the last 60 days, study days = the last 7
    const ago = (d) => new Date(Date.now() - d * 86400e3);
    goal.baseline = (await measureGoal(goal, this.learner, metric === "slips" ? ago(60) : metric === "study_days" ? ago(7) : null)).value;
    if (metric === "accuracy" && goal.target > 100) refuse("accuracy target is a percentage, at most 100.");
    if (metric === "study_days" && (goal.target < 1 || goal.target > 7)) refuse("study_days target must be 1 to 7.");
    if (metric === "slips" && goal.baseline == null) refuse("There are no role-play messages to compare with, so choose another metric.");
    if (metric === "words_known" && goal.target - goal.baseline > this.budget) refuse(`The learner knows ${goal.baseline} words now. ${goal.target} is out of reach in one week.`);
    if (goal.baseline != null && metric !== "study_days" && (lowerIsBetter(metric) ? goal.target >= goal.baseline : goal.target <= goal.baseline))
      refuse(`The learner is at ${goal.baseline} now, so a target of ${goal.target} is no improvement.`);
    this.goal = goal;
    return `Goal set. Baseline ${goal.baseline ?? "none yet"}, target ${goal.target}.`;
  }

  // --------------------------------------------------------------- tasks
  async addNewWords({ keys, title, why }) {
    const want = keyList(keys, 30);
    const rows = await q(`SELECT w.key, w.hangul, w.meaning, c.word_key IS NOT NULL AS studied FROM words w
      LEFT JOIN card_reviews c ON c.word_key = w.key AND c.learner_id = $1 WHERE w.key = ANY($2)`, [this.learner.id, want]);
    const known = new Map(rows.map((r) => [r.key, r]));
    const bad = want.filter((k) => !known.has(k)), old = want.filter((k) => known.get(k)?.studied);
    if (bad.length) refuse(`Not word keys: ${bad.slice(0, 5).join(", ")}. Use keys exactly as find_new_words returns them.`);
    if (old.length) refuse(`Already studied: ${old.slice(0, 5).join(", ")}. Use add_review_words for those.`);
    return this.add("new_words", { title: text(title, 80, "title"), why, items: want.map((k) => ({ key: k, label: known.get(k).hangul, meaning: known.get(k).meaning })) });
  }
  async addReviewWords({ keys, title, why }) {
    const want = keyList(keys, 40);
    const rows = await q("SELECT w.key, w.hangul, w.meaning FROM card_reviews c JOIN words w ON w.key = c.word_key WHERE c.learner_id = $1 AND w.key = ANY($2)", [this.learner.id, want]);
    const known = new Map(rows.map((r) => [r.key, r]));
    const bad = want.filter((k) => !known.has(k));
    if (bad.length) refuse(`The learner has never studied: ${bad.slice(0, 5).join(", ")}. Review words come from weak_words.`);
    return this.add("review_words", { title: text(title, 80, "title"), why, items: want.map((k) => ({ key: k, label: known.get(k).hangul, meaning: known.get(k).meaning })) });
  }
  async addQuestions({ skill, count, why }) {
    const name = (await skillNames()).get(skill);
    if (!name) refuse("skill must be an id from topik_questions, such as R5.");
    const n = Math.round(Number(count));
    if (!(n >= 3 && n <= 25)) refuse("count must be 3 to 25.");
    const taken = new Set(this.live.filter((t) => t.kind === "questions").flatMap((t) => t.items.map((i) => i.key)));
    const rows = (await freshQuestions(this.learner.id, skill, n + taken.size)).filter((r) => !taken.has(r.id)).slice(0, n);
    if (rows.length < 3) refuse(`Only ${rows.length} unanswered questions are left in ${skill}. Choose another type.`);
    return this.add("questions", { title: name, why, detail: { skill },
      items: rows.map((r) => ({ key: r.id, label: `${r.source === "practice" ? `Set ${r.exam_no - 900}` : `${r.exam_no}`} Q${r.number}` })) });
  }
  async addGrammar({ patterns, why }) {
    const want = (Array.isArray(patterns) ? patterns : []).slice(0, 5).map((p) => String(p));
    if (!want.length) refuse("Give at least one pattern, as find_grammar returns it (for example 'II|-는 바람에').");
    const rows = await q(`SELECT g.level || '|' || g.pattern AS key, g.pattern AS label, g.meaning, l.pattern IS NOT NULL AS learned FROM grammar_patterns g
      LEFT JOIN grammar_learned l ON l.learner_id = $1 AND l.level = g.level AND l.pattern = g.pattern WHERE g.level || '|' || g.pattern = ANY($2)`, [this.learner.id, want]);
    const bad = want.filter((k) => !rows.some((r) => r.key === k)), old = rows.filter((r) => r.learned);
    if (bad.length) refuse(`Not in the grammar list: ${bad.join(", ")}. Use ids exactly as find_grammar returns them.`);
    if (old.length) refuse(`Already marked as learned: ${old.map((r) => r.label).join(", ")}.`);
    return this.add("grammar", { title: rows.length === 1 ? `Grammar: ${rows[0].label}` : `Grammar: ${rows.length} patterns`, why, items: rows.map(({ key, label, meaning }) => ({ key, label, meaning })) });
  }
  async addRoleplay({ scenario_id, focus, why }) {
    const s = scenarioById.get(scenario_id);
    if (!roleplayOn()) refuse("Role-play is switched off on this server.");
    if (!s) refuse("Unknown scenario_id. Use an id from list_scenarios.");
    const talks = this.live.filter((t) => t.kind === "roleplay").length;
    if ((talks + 1) * ROLEPLAY_MESSAGES > this.messagesLeft) refuse(`The learner has ${this.messagesLeft} role-play messages left this month, not enough for ${talks ? "another" : "a"} conversation.`);
    return this.add("roleplay", { title: `Role-play: ${s.title}`, why, detail: { focus: text(focus, 200, "focus") }, items: [{ key: s.id, label: s.title_ko, meaning: s.title }] });
  }
  async addRoot({ root, why }) {
    const [r] = await q(`SELECT key, hangul, hanja, gloss, (SELECT count(*)::int FROM root_words w WHERE w.root_key = r.key) AS n FROM roots r
      WHERE see_root IS NULL AND (key = $1 OR hanja = $1) ORDER BY (key = $1) DESC, 5 DESC LIMIT 1`, [String(root || "")]);
    if (!r) refuse("Unknown root. Give the Hanja character, for example 學.");
    if (r.n < 3) refuse(`${r.hanja} has only ${r.n} words, too few to recall.`);
    return this.add("root", { title: `Recall the ${r.hanja} (${r.hangul}) family`, why, items: [{ key: r.key, label: r.hanja, meaning: r.gloss }] });
  }

  // ------------------------------------------------------ changing the plan
  find(id) {
    const t = this.live.find((x) => x.id === id || x.title === id);
    return t || refuse(`No active task called "${id}". Tasks: ${this.live.map((x) => x.id || x.title).join("; ")}`);
  }
  removeTask({ task, why }) {
    const t = this.find(String(task));
    if (t.id) Object.assign(t, { status: "dropped", changed: text(why, 240, "why") });
    else this.added.splice(this.added.indexOf(t), 1);
    return `Removed "${t.title}". ${this.state()}`;
  }
  shrinkTask({ task, target, why }) {
    const t = this.find(String(task)), n = Math.round(Number(target));
    const min = Math.max(1, t.done || 0);
    if (!(n >= min && n < t.target)) refuse(`target must be from ${min} to ${t.target - 1}.`);
    Object.assign(t, { minutes: Math.max(1, Math.round((t.minutes * n) / t.target)), target: n });
    if (t.id) t.changed = text(why, 240, "why");
    return `"${t.title}" now needs ${n}. ${this.state()}`;
  }

  // Is the goal measured by this kind of task?
  serves(t) {
    return { accuracy: t.kind === "questions" && t.detail.skill === this.goal?.skill, slips: t.kind === "roleplay", words_known: t.kind.endsWith("_words") }[this.goal?.metric] || false;
  }

  finish({ review, changes, note }) {
    if (!this.goal) refuse("Call set_goal first.");
    if (!this.live.length) refuse("The plan has no tasks yet.");
    const missing = this.needsGoalTask && !this.live.some((t) => this.serves(t));
    if (missing && this.goal.metric === "accuracy")
      refuse(`The goal is accuracy on ${this.goal.skill}, but no task practises it. Add questions of that type.`);
    if (missing && this.goal.metric === "slips") refuse("The goal is measured in role-play, but the plan has no role-play.");
    if (missing && this.goal.metric === "words_known") refuse("The goal is about words, but the plan has no word task.");
    this.review = typeof review === "string" && review.trim() ? review.trim().slice(0, 500) : null;
    this.changes = (Array.isArray(changes) ? changes : []).filter((c) => typeof c === "string" && c.trim()).map((c) => c.trim().slice(0, 200)).slice(0, 4);
    this.note = text(note, 400, "note");
    this.done = true;
    return "Saved.";
  }

  // ------------------------------------------------- the actions in the app
  // Runs inside the caller's transaction, after the plan row exists.
  async save(db, planId, by) {
    let pos = this.tasks.length;
    // the task the goal is measured by comes first
    const serves = (t) => ({ accuracy: t.kind === "questions" && t.detail.skill === this.goal.skill, slips: t.kind === "roleplay", words_known: t.kind === "new_words" })[this.goal.metric] || false;
    for (const t of [...this.added].sort((a, b) => serves(b) - serves(a))) {
      await db.query(`INSERT INTO plan_tasks (plan_id, position, kind, title, why, items, detail, target, minutes, added_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [planId, pos++, t.kind, t.title, t.why, JSON.stringify(t.items), JSON.stringify(t.detail), t.target, t.minutes, by]);
      const keys = t.items.map((i) => i.key);
      // new words go into the learner's own "My words" deck
      if (t.kind === "new_words") await db.query("INSERT INTO saved_words (learner_id, word_key, source) SELECT $1, unnest($2::text[]), 'plan' ON CONFLICT DO NOTHING", [this.learner.id, keys]);
      // words to review become due today, whatever date the review schedule had given them
      if (t.kind === "review_words") await db.query("UPDATE card_reviews SET due = current_date WHERE learner_id = $1 AND word_key = ANY($2) AND due > current_date", [this.learner.id, keys]);
    }
    for (const t of this.tasks.filter((x) => x.changed))
      await db.query("UPDATE plan_tasks SET status = $2, target = $3, minutes = $4 WHERE id = $1 AND status = 'active'", [t.id, t.status, t.target, t.minutes]);
  }
}
