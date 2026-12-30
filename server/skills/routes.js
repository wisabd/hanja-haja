// GET /api/skills: the signed-in learner's scores, faded to today. Mounted after gateApi.
import express from "express";
import { pool } from "../../db/pool.js";
import { speechLabel } from "../roleplay/agent.js";
import { read, status } from "./model.js";

export const skillsRouter = express.Router();
const LIST = 12;               // how many to show per list
const EXAMPLE = { banmal: "반말", haeyo: "해요체", haeyo_hon: "해요체 + -(으)시-", hapsyo: "하십시오체" };

skillsRouter.get("/", async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT s.skill_type AS type, s.skill_key AS key, s.good, s.bad, s.last_seen,
        coalesce(w.hangul, r.hangul, g.pattern) AS label, coalesce(w.meaning, r.gloss, g.meaning) AS meaning, r.hanja
      FROM learner_skills s
        LEFT JOIN words w ON s.skill_type = 'word' AND w.key = s.skill_key
        LEFT JOIN roots r ON s.skill_type = 'root' AND r.key = s.skill_key
        LEFT JOIN grammar_patterns g ON s.skill_type = 'grammar' AND g.level || '|' || g.pattern = s.skill_key
      WHERE s.learner_id = $1 AND (s.skill_type = 'politeness' OR coalesce(w.key, r.key, g.pattern) IS NOT NULL)`, [req.user.learner_id]);
    const now = Date.now(), out = {};
    for (const type of ["word", "root", "grammar", "politeness"]) {
      const all = rows.filter((r) => r.type === type).map((r) => {
        const s = read({ good: r.good, bad: r.bad, at: r.last_seen.getTime() }, now);
        return { key: r.key, ...(type === "politeness" ? { label: EXAMPLE[r.key] || r.key, meaning: speechLabel(r.key) } : { label: r.label, meaning: r.meaning }), ...(r.hanja ? { hanja: r.hanja } : {}),
          mastery: Math.round(s.mastery * 100) / 100, evidence: Math.round(s.evidence * 100) / 100, status: status(s), last_seen: r.last_seen };
      });
      const count = { strong: 0, learning: 0, weak: 0, unsure: 0 };
      all.forEach((x) => count[x.status]++);
      const known = all.filter((x) => x.status !== "unsure").sort((a, b) => a.mastery - b.mastery || b.evidence - a.evidence);
      out[type] = type === "politeness" ? { count, all }
        : { count, weakest: known.filter((x) => x.status !== "strong").slice(0, LIST), strongest: known.filter((x) => x.status === "strong").reverse().slice(0, LIST) };
    }
    res.json(out);
  } catch (e) { next(e); }
});
