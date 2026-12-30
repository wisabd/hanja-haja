// Brings in answers given before the learner model existed, or while it couldn't save. The activity log kept every
// flashcard grade, Recall result and TOPIK answer, and roleplay_turns every message, so most of the past is there. For the
// rest there is the latest state of each card and question. An answer that is already counted is skipped (event_key).
// Runs after each start of the server, from a little before the last run.
import { pool } from "../../db/pool.js";
import { cardEvent, messageEvent, recallEvent, topikEvents } from "./evidence.js";
import { DAY, HALF_LIFE_DAYS } from "./model.js";
import { rebuild, record } from "./store.js";

const q = (sql, params) => pool.query(sql, params).then((r) => r.rows);
const meta = async (key) => (await q("SELECT value FROM app_meta WHERE key = $1", [key]))[0]?.value;
const setMeta = (key, value) => pool.query("INSERT INTO app_meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [key, value]);
const RECALL_NAME = /^(produce|root)\|(.{1,100})$/s;
const decode = (s) => { try { return decodeURIComponent(s); } catch { return null; } };

async function save(byLearner) {
  let n = 0;
  for (const [id, events] of byLearner) n += await record(id, events, { live: false });
  return n;
}
const push = (map, id, ...events) => { if (!map.has(id)) map.set(id, []); map.get(id).push(...events); };

async function fromLogs(since) {
  let last = 0, n = 0;
  const answers = new Map((await q("SELECT id, answer FROM exam_questions WHERE section <> 'W' AND answer IS NOT NULL")).map((r) => [r.id, r.answer]));
  for (;;) {
    const rows = await q(`SELECT a.id, a.path, a.detail, a.created_at AS at, l.id AS learner_id FROM activity_log a JOIN learners l ON l.user_id = a.user_id
      WHERE a.id > $1 AND a.created_at >= $2 AND a.kind = 'api' AND a.status = 200 AND a.method IN ('PUT','POST')
        AND a.path ~ '^/api/learners/[^/]+/(reviews/|practice/|recall$)' AND a.path LIKE '/api/learners/' || l.id || '/%' ORDER BY a.id LIMIT 2000`, [last, since]);
    if (!rows.length) return n;
    last = rows[rows.length - 1].id;
    const events = new Map(), topik = new Map();
    for (const r of rows) {
      const [, , , , kind, ...rest] = r.path.split("/"), name = decode(rest.join("/")), d = r.detail || {};
      if (kind === "reviews" && Number.isInteger(d.g) && Number.isInteger(d.n) && name) push(events, r.learner_id, cardEvent(name, d.g, d.n, r.at));
      else if (kind === "practice" && answers.has(name) && Number.isInteger(d.c)) push(topik, r.learner_id, { id: name, correct: d.c === answers.get(name), t: d.t, at: r.at });
      else if (kind === "recall" && d.items && typeof d.items === "object") {
        const items = Object.entries(d.items);
        for (const [k, v] of items) { const m = RECALL_NAME.exec(k); if (m && Number.isInteger(v?.g) && Number.isInteger(v?.n)) push(events, r.learner_id, recallEvent(m[1], m[2], v.g, v.n, r.at, items.length === 1 ? d.detail : null)); }
      }
    }
    for (const [id, list] of topik) push(events, id, ...(await topikEvents(list)));
    n += await save(events);
  }
}

async function fromLatest(since) {
  const events = new Map();
  for (const r of await q("SELECT * FROM card_reviews WHERE updated_at >= $1", [since])) push(events, r.learner_id, cardEvent(r.word_key, r.grade, r.reviews, r.updated_at));
  for (const r of await q("SELECT * FROM recall_reviews WHERE updated_at >= $1", [since])) push(events, r.learner_id, recallEvent(r.mode, r.item_key, r.grade, r.reviews, r.updated_at));
  const answers = new Map();
  for (const r of await q(`SELECT a.* FROM question_attempts a JOIN exam_questions e ON e.id = a.question_id WHERE e.section <> 'W' AND a.correct IS NOT NULL AND a.updated_at >= $1`, [since]))
    push(answers, r.learner_id, { id: r.question_id, correct: r.correct, t: r.state?.t, at: r.updated_at });
  for (const [id, list] of answers) push(events, id, ...(await topikEvents(list)));
  return save(events);
}

async function fromMessages(since) {
  let n = 0;
  for (const { id } of await q(`SELECT t.id FROM roleplay_turns t WHERE t.kind = 'turn' AND t.created_at >= $1
      AND NOT EXISTS (SELECT 1 FROM learner_evidence e JOIN learners l ON l.id = e.learner_id WHERE l.user_id = t.user_id AND e.event_key = 'roleplay|' || t.id) ORDER BY t.id`, [since])) {
    const m = await messageEvent(id);
    if (m?.event.skills.length) n += await record(m.learnerId, [m.event], { live: false });
  }
  return n;
}

// all = go through everything again, not only what is new since the last run
export async function catchUp({ all = false } = {}) {
  const started = new Date();
  const half = await meta("skills_half_life");
  if (half && half !== String(HALF_LIFE_DAYS)) { console.log(`Learner model: half-life is now ${HALF_LIFE_DAYS} days, rebuilding the scores.`); await rebuild(); }
  else if (!half) await setMeta("skills_half_life", String(HALF_LIFE_DAYS));
  const done = all ? null : await meta("skills_caught_up");
  const since = done ? new Date(new Date(done) - DAY) : new Date(0);
  const n = (await fromLogs(since)) + (await fromLatest(since)) + (await fromMessages(since));
  await setMeta("skills_caught_up", started.toISOString());
  if (n) console.log(`Learner model: added ${n} pieces of evidence from earlier activity.`);
  return n;
}
