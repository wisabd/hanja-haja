// /api/lessons: the Beginner path. Mounted after gateApi, so req.user is signed in.
import express from "express";
import { pool } from "../../db/pool.js";
import { getVocab } from "../roleplay/korean.js";
import { LESSON_SCENARIOS, PASS, UNITS, markQuiz, unitById } from "./lessons.js";

export const lessonsRouter = express.Router();
const chatOf = new Map(LESSON_SCENARIOS.map((s) => [s.unit, s]));

// Units with each word's Hanja from the dictionary
let content = null;
async function units() {
  if (content) return content;
  const vocab = await getVocab();
  return (content = UNITS.map((u) => {
    const s = chatOf.get(u.id);
    return {
      ...u,
      words: u.words.map((w) => (w.card === false ? w : { ...w, key: w.ko, hanja: vocab.map.get(w.ko)?.hanja || null })),
      chat: { id: s.id, title: s.title, title_ko: s.title_ko, setting: s.setting, task: s.task, them: s.agent.role_en, targets: s.targets },
    };
  }));
}

lessonsRouter.get("/", async (req, res, next) => {
  try {
    const [list, p, c, mine] = await Promise.all([
      units(),
      pool.query("SELECT unit_id, best, total, tries, passed_at IS NOT NULL AS passed FROM lesson_progress WHERE learner_id = $1", [req.user.learner_id]),
      pool.query(`SELECT scenario_id, bool_or(status = 'finished') AS done, (array_agg(id ORDER BY updated_at DESC) FILTER (WHERE status = 'active'))[1] AS active_id
        FROM roleplay_sessions WHERE user_id = $1 AND scenario_id = ANY($2) GROUP BY scenario_id`, [req.user.id, LESSON_SCENARIOS.map((s) => s.id)]),
      pool.query("SELECT word_key FROM saved_words WHERE learner_id = $1", [req.user.learner_id]),
    ]);
    const quiz = new Map(p.rows.map((r) => [r.unit_id, r])), chat = new Map(c.rows.map((r) => [r.scenario_id, r])), saved = new Set(mine.rows.map((r) => r.word_key));
    res.json({
      pass: PASS, chatOn: !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
      units: list.map((u) => {
        const q = quiz.get(u.id), t = chat.get(u.chat.id);
        return { ...u, progress: { best: q?.best ?? null, total: q?.total ?? u.quiz.length, passed: !!q?.passed, chatDone: !!t?.done, chatId: t?.active_id || null,
          saved: u.words.filter((w) => w.key).every((w) => saved.has(w.key)) } };
      }),
    });
  } catch (e) { next(e); }
});

// body: { picks: [0, ["저는", "학생이에요"], …] } → { score, total, passed, best }
lessonsRouter.post("/:id/quiz", async (req, res, next) => {
  const unit = unitById.get(req.params.id), picks = req.body?.picks;
  if (!unit) return res.status(404).json({ error: "unknown unit" });
  if (!Array.isArray(picks) || picks.length !== unit.quiz.length) return res.status(400).json({ error: "picks: one answer per question required" });
  try {
    const { right, score } = markQuiz(unit, picks), total = right.length, passed = score / total >= PASS;
    const { rows: [r] } = await pool.query(`INSERT INTO lesson_progress AS p (learner_id, unit_id, best, total, passed_at) VALUES ($1, $2, $3, $4, CASE WHEN $5 THEN now() END)
      ON CONFLICT (learner_id, unit_id) DO UPDATE SET best = greatest(p.best, EXCLUDED.best), total = EXCLUDED.total, tries = p.tries + 1,
        passed_at = coalesce(p.passed_at, EXCLUDED.passed_at), updated_at = now() RETURNING best, passed_at IS NOT NULL AS passed`, [req.user.learner_id, unit.id, score, total, passed]);
    res.locals.logExtra = { score, total };
    res.json({ score, total, passed, best: r.best, unitPassed: r.passed });
  } catch (e) { next(e); }
});
