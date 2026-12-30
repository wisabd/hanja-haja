// Saving evidence and keeping learner_skills up to date, in one SQL statement: add the new evidence rows, pass word
// answers on to their Hanja roots, note what the model predicted beforehand, and fold the rows into the current scores.
import { pool } from "../../db/pool.js";
import { HALF_LIFE_DAYS, REPEAT_FACTOR, REPEAT_HOURS, ROOT_SHARE } from "./model.js";

const FADE = (from, to) => `power(0.5::float8, greatest(0, extract(epoch FROM (${to} - ${from}))::float8) / 86400 / ${HALF_LIFE_DAYS})`;

const RECORD = `
WITH raw AS (
  SELECT * FROM unnest($2::text[], $3::text[], $4::text[], $5::timestamptz[], $6::text[], $7::text[], $8::float8[], $9::float8[], $10::boolean[])
    AS t(event_key, source, item, at, skill_type, skill_key, outcome, weight, to_roots)
  WHERE (skill_type <> 'word' OR EXISTS (SELECT 1 FROM words w WHERE w.key = skill_key))
    AND (skill_type <> 'root' OR EXISTS (SELECT 1 FROM roots r WHERE r.key = skill_key))
), events AS (SELECT DISTINCT event_key, source, item, at FROM raw),
again AS (                                                    -- the same item answered shortly before, in the table or in this batch
  SELECT e.event_key, e.source <> 'roleplay' AND (
      EXISTS (SELECT 1 FROM learner_evidence x WHERE x.learner_id = $1 AND x.source = e.source AND x.item = e.item AND x.event_key <> e.event_key
        AND x.created_at < e.at AND x.created_at > e.at - make_interval(hours => ${REPEAT_HOURS}))
      OR EXISTS (SELECT 1 FROM events y WHERE y.source = e.source AND y.item = e.item AND y.event_key <> e.event_key
        AND y.at < e.at AND y.at > e.at - make_interval(hours => ${REPEAT_HOURS}))) AS repeat
  FROM events e
), own AS (
  SELECT r.*, a.repeat, r.weight * CASE WHEN a.repeat THEN ${REPEAT_FACTOR} ELSE 1 END AS w FROM raw r JOIN again a USING (event_key)
), every AS (
  SELECT event_key, source, item, at, skill_type, skill_key, outcome, w, true AS direct, repeat FROM own
  UNION ALL
  SELECT DISTINCT o.event_key, o.source, o.item, o.at, 'root', coalesce(r.see_root, r.key), o.outcome, o.w * ${ROOT_SHARE}, false, o.repeat
  FROM (SELECT * FROM own WHERE skill_type = 'word' AND to_roots) o JOIN word_parts p ON p.word_key = o.skill_key JOIN roots r ON r.key = p.root_key
), rows AS (                                                  -- one row per answer and skill, even if two of its words share a root
  SELECT event_key, source, item, at, skill_type, skill_key, sum(outcome * w) / sum(w) AS outcome, sum(w) AS weight, bool_or(direct) AS direct, bool_or(repeat) AS repeat
  FROM every GROUP BY 1, 2, 3, 4, 5, 6
), added AS (
  INSERT INTO learner_evidence (learner_id, event_key, source, item, skill_type, skill_key, outcome, weight, direct, repeat, predicted, prior_evidence, created_at)
  SELECT $1, n.event_key, n.source, n.item, n.skill_type, n.skill_key, least(1, greatest(0, n.outcome)), n.weight, n.direct, n.repeat,
    CASE WHEN $11 AND (s.last_seen IS NULL OR s.last_seen <= n.at) THEN (coalesce(s.good, 0) * f.v + 1) / (coalesce(s.good + s.bad, 0) * f.v + 2) END,
    CASE WHEN $11 AND (s.last_seen IS NULL OR s.last_seen <= n.at) THEN coalesce(s.good + s.bad, 0) * f.v END, n.at
  FROM rows n LEFT JOIN learner_skills s ON s.learner_id = $1 AND s.skill_type = n.skill_type AND s.skill_key = n.skill_key
    CROSS JOIN LATERAL (SELECT coalesce(${FADE("s.last_seen", "n.at")}, 1) AS v) f
  ON CONFLICT DO NOTHING RETURNING skill_type, skill_key, outcome, weight, created_at
), latest AS (SELECT *, max(created_at) OVER (PARTITION BY skill_type, skill_key) AS last FROM added
), folded AS (
  INSERT INTO learner_skills AS s (learner_id, skill_type, skill_key, good, bad, last_seen)
  SELECT $1, skill_type, skill_key, sum(weight * outcome * ${FADE("created_at", "last")}), sum(weight * (1 - outcome) * ${FADE("created_at", "last")}), last
  FROM latest GROUP BY skill_type, skill_key, last ORDER BY skill_type, skill_key
  ON CONFLICT (learner_id, skill_type, skill_key) DO UPDATE SET
    good = s.good * ${FADE("s.last_seen", "excluded.last_seen")} + excluded.good * ${FADE("excluded.last_seen", "s.last_seen")},
    bad  = s.bad  * ${FADE("s.last_seen", "excluded.last_seen")} + excluded.bad  * ${FADE("excluded.last_seen", "s.last_seen")},
    last_seen = greatest(s.last_seen, excluded.last_seen)
)
SELECT count(*)::int AS n FROM added`;

// events: [{ key, source, item, at?, skills: [{ type, key, outcome, weight, toRoots? }] }] → how many evidence rows were new.
// live = false for answers brought in from the logs: their "prediction" would not have been made beforehand.
export async function record(learnerId, events, { live = true } = {}) {
  const now = new Date(), once = new Map();
  for (const e of events) if (!once.has(e.key)) once.set(e.key, e);              // the logs can hold the same answer twice
  const rows = [...once.values()].flatMap((e) => e.skills.map((s) => [e.key, e.source, e.item, e.at && e.at < now ? e.at : now, s.type, s.key, s.outcome, s.weight, !!s.toRoots]));
  let n = 0;
  for (let i = 0; i < rows.length;) {
    let end = Math.min(rows.length, i + 2000);
    while (end < rows.length && rows[end][0] === rows[end - 1][0]) end++;       // never split one answer over two statements
    const part = rows.slice(i, end);
    n += (await pool.query(RECORD, [learnerId, ...part[0].map((_, c) => part.map((r) => r[c])), live])).rows[0].n;
    i = end;
  }
  return n;
}

// The scores again from every piece of evidence: after a change to the half-life, or to check that nothing has drifted
export async function rebuild() {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("LOCK TABLE learner_skills IN SHARE ROW EXCLUSIVE MODE");      // new answers wait until this is done
    await db.query("DELETE FROM learner_skills");
    const { rowCount } = await db.query(`INSERT INTO learner_skills (learner_id, skill_type, skill_key, good, bad, last_seen)
      SELECT learner_id, skill_type, skill_key, sum(weight * outcome * ${FADE("created_at", "last")}), sum(weight * (1 - outcome) * ${FADE("created_at", "last")}), last
      FROM (SELECT *, max(created_at) OVER (PARTITION BY learner_id, skill_type, skill_key) AS last FROM learner_evidence) e GROUP BY 1, 2, 3, last`);
    await db.query(`INSERT INTO app_meta (key, value) VALUES ('skills_half_life', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [String(HALF_LIFE_DAYS)]);
    await db.query("COMMIT");
    return rowCount;
  } catch (e) { await db.query("ROLLBACK").catch(() => {}); throw e; }
  finally { db.release(); }
}
