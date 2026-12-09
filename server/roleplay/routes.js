// /api/roleplay/* — role-play conversations. Mounted after gateApi, so req.user is a member with access.
import express from "express";
import { pool } from "../../db/pool.js";
import { NotConfiguredError } from "../claude.js";
import { _test as explainInternals } from "../explain.js";
import { SCENARIOS, scenarioById, speechLabel, takeTurn, hint, wrapUp, PERSONA_MODEL } from "./agent.js";
import { getVocab, levelCheck } from "./korean.js";
import { isFreeAccount } from "../auth.js";
import { planFor, canUse, charge, refund, PremiumRequired, purchaseRouter, isFreeScenario } from "./billing.js";
import { logColumns, exportRows, toCsv, betaStats } from "./telemetry.js";

export const roleplayRouter = express.Router();
roleplayRouter.use(purchaseRouter);   // POST /api/roleplay/purchase

// Cost guard: each learner message is 2–3 Claude calls. Limits count learner messages and "Help me say it".
// 0 = no limit. Generous by default now that the app is free; lower them if the Anthropic bill grows.
const cap = (v, d) => (v === undefined || v === "" ? d : Number(v) || Infinity);
const DAILY = cap(process.env.ROLEPLAY_DAILY_TURNS, 100);
const MONTHLY = cap(process.env.ROLEPLAY_MONTHLY_TURNS, 1500);
const MAX_TURNS = Number(process.env.ROLEPLAY_SESSION_TURNS) || 30;
const MAX_CHARS = 400;

async function usageLeft(userId, user) {
  if (isFreeAccount(user)) return { today: 9999, month: 9999, daily: null, monthly: null, unlimited: true };
  const { rows: [r] } = await pool.query(`SELECT
      count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS day,
      count(*) FILTER (WHERE created_at > now() - interval '30 days')::int AS month
    FROM roleplay_turns WHERE user_id = $1 AND kind IN ('turn','hint')`, [userId]);
  const fin = (n) => (Number.isFinite(n) ? n : null);
  return { today: Math.min(9999, Math.max(0, DAILY - r.day)), month: Math.min(9999, Math.max(0, MONTHLY - r.month)), daily: fin(DAILY), monthly: fin(MONTHLY) };
}

async function recurringSlips(userId) {
  const { rows } = await pool.query(`SELECT t AS type, count(*)::int AS n FROM roleplay_turns, unnest(issue_types) t
    WHERE user_id = $1 AND created_at > now() - interval '60 days' GROUP BY t HAVING count(*) >= 2 ORDER BY n DESC LIMIT 5`, [userId]);
  return rows;
}

const publicScenario = (s) => ({
  id: s.id, cat: s.cat, level: s.level, kiip: !!s.kiip, free: isFreeScenario(s.id), title: s.title, title_ko: s.title_ko, setting: s.setting, task: s.task,
  user_role: s.user_role, agent: { name: s.agent.name, role_ko: s.agent.role_ko, role_en: s.agent.role_en, age: s.agent.age, higher: !!s.agent.higher },
  relationship: s.relationship, speech_level: s.speech_level, speech_label: speechLabel(s.speech_level),
  forbidden: s.forbidden, targets: s.targets, etiquette: s.etiquette,
});

function sessionOut(row) {
  return {
    id: row.id, scenario: publicScenario(scenarioById.get(row.scenario_id)), level: row.learner_level, status: row.status,
    messages: row.messages, summary: row.summary, created_at: row.created_at,
  };
}

async function loadSession(req, res) {
  const { rows: [row] } = await pool.query("SELECT * FROM roleplay_sessions WHERE id = $1 AND user_id = $2", [req.params.id, req.user.id]).catch(() => ({ rows: [] }));
  if (!row || !scenarioById.has(row.scenario_id)) { res.status(404).json({ error: "conversation not found" }); return null; }
  return row;
}

function sendError(res, err, what) {
  if (err instanceof PremiumRequired) return res.status(402).json({ error: "premium_required", message: err.message });
  if (err instanceof NotConfiguredError) return res.status(503).json({ error: "not_configured", message: "Role-play is switched off on this server: it needs an Anthropic API key (ANTHROPIC_API_KEY)." });
  if (err.expose) return res.status(err.status || 502).json({ error: "ai_failed", message: err.message });
  console.error(`${what} failed:`, err);
  res.status(502).json({ error: "ai_failed", message: "The conversation partner couldn't answer right now. Try again in a moment." });
}

// ---- list scenarios + this learner's history, limits and recurring slips
roleplayRouter.get("/scenarios", async (req, res, next) => {
  try {
    const [{ rows: done }, left, slips, plan] = await Promise.all([
      pool.query(`SELECT scenario_id, count(*) FILTER (WHERE status = 'finished')::int AS finished,
          max((summary->>'etiquette_score')::int) AS best, max(updated_at) AS last,
          (array_agg(id ORDER BY updated_at DESC) FILTER (WHERE status = 'active'))[1] AS active_id
        FROM roleplay_sessions WHERE user_id = $1 GROUP BY scenario_id`, [req.user.id]),
      usageLeft(req.user.id, req.user),
      recurringSlips(req.user.id),
      planFor(req.user),
    ]);
    res.json({
      scenarios: SCENARIOS.map(publicScenario),
      history: Object.fromEntries(done.map((r) => [r.scenario_id, r])),
      left, slips, plan, enabled: !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
    });
  } catch (e) { next(e); }
});

// ---- start: the character's opening line comes from the scenario, so starting costs nothing
roleplayRouter.post("/sessions", async (req, res, next) => {
  const { scenarioId } = req.body || {};
  const level = Number(req.body?.level);
  const s = scenarioById.get(scenarioId);
  if (!s || ![2, 3, 4].includes(level)) return res.status(400).json({ error: "scenarioId and level (2, 3 or 4) required" });
  try {
    if (!(await canUse(req.user, s.id)))
      return res.status(402).json({ error: "premium_required", message: isFreeScenario(s.id) ? "You've used your free messages. Get a message pack to keep practising." : "This scenario is part of Role-play Premium. Get a message pack to start.", plan: await planFor(req.user) });
    const vocab = await getVocab();
    const words = levelCheck(vocab, s.opening, level, [s.agent.name]).glossary;
    const first = { role: "agent", text: s.opening, en: s.opening_en, words, at: new Date().toISOString() };
    const { rows: [row] } = await pool.query(
      "INSERT INTO roleplay_sessions (user_id, scenario_id, learner_level, messages, model) VALUES ($1,$2,$3,$4,$5) RETURNING *",
      [req.user.id, s.id, level, JSON.stringify([first]), PERSONA_MODEL]);
    res.json({ session: sessionOut(row), left: await usageLeft(req.user.id, req.user), plan: await planFor(req.user) });
  } catch (e) { next(e); }
});

roleplayRouter.get("/sessions/:id", async (req, res, next) => {
  try {
    const row = await loadSession(req, res);
    if (row) res.json({ session: sessionOut(row), left: await usageLeft(req.user.id, req.user), plan: await planFor(req.user) });
  } catch (e) { next(e); }
});

const busy = new Set();   // one Claude round per conversation at a time
async function guarded(req, res, fn) {
  if (busy.has(req.params.id)) return res.status(409).json({ error: "busy", message: "Still answering your last message." });
  busy.add(req.params.id);
  try { await fn(); } finally { busy.delete(req.params.id); }
}

// Logs one step (message, hint or wrap-up) with its cost and latency; returns the row id
async function insertTurn(sessionId, userId, kind, cols) {
  const keys = Object.keys(cols);
  const { rows: [t] } = await pool.query(
    `INSERT INTO roleplay_turns (session_id, user_id, kind, ${keys.join(", ")}) VALUES ($1, $2, $3, ${keys.map((_, i) => `$${i + 4}`).join(", ")}) RETURNING id`,
    [sessionId, userId, kind, ...keys.map((k) => cols[k])]);
  return Number(t.id);
}

// ---- the beta log, for the owner (FREE_EMAILS accounts) only: ?format=csv|json&days=30
roleplayRouter.get("/export", async (req, res, next) => {
  if (!isFreeAccount(req.user)) return res.status(403).json({ error: "owner only" });
  try {
    const days = Number(req.query.days) > 0 ? Math.floor(Number(req.query.days)) : null;
    if (req.query.format === "stats") return res.json(await betaStats({ days }));
    const rows = await exportRows({ days });
    const name = `roleplay-log-${new Date().toISOString().slice(0, 10)}`;
    if (req.query.format === "json") {
      res.setHeader("Content-Disposition", `attachment; filename="${name}.json"`);
      return res.json(rows);
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${name}.csv"`);
    res.send(toCsv(rows));
  } catch (e) { next(e); }
});

// ---- 👍/👎 on a Culture & Nuance Note: { rating: 1 | -1 | 0 (clear), comment? }
roleplayRouter.post("/turns/:id/feedback", async (req, res, next) => {
  const id = Number(req.params.id);
  const rating = Number(req.body?.rating);
  if (!Number.isInteger(id) || ![1, -1, 0].includes(rating)) return res.status(400).json({ error: "rating 1, -1 or 0 required" });
  const comment = typeof req.body?.comment === "string" ? req.body.comment.trim().slice(0, 500) || null : null;
  try {
    const { rows: [t] } = await pool.query(`UPDATE roleplay_turns SET feedback = $3::smallint,
        feedback_comment = CASE WHEN $3::smallint IS NULL THEN NULL ELSE COALESCE($4, feedback_comment) END, feedback_at = now()
      WHERE id = $1 AND user_id = $2 AND kind = 'turn' RETURNING id, session_id, feedback`, [id, req.user.id, rating || null, comment]);
    if (!t) return res.status(404).json({ error: "message not found" });
    // keep the saved conversation in step, so the thumbs show when it's reopened
    await pool.query(`UPDATE roleplay_sessions SET messages = (SELECT jsonb_agg(CASE WHEN (m->>'turn_id')::bigint = $2
        THEN m || jsonb_build_object('feedback', $3::int) ELSE m END ORDER BY i) FROM jsonb_array_elements(messages) WITH ORDINALITY AS x(m, i))
      WHERE id = $1`, [t.session_id, id, t.feedback]);
    res.json({ ok: true, feedback: t.feedback });
  } catch (e) { next(e); }
});

// ---- one learner message → character reply + Culture & Nuance Note
roleplayRouter.post("/sessions/:id/turn", (req, res) => guarded(req, res, async () => {
  const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  if (!text) return res.status(400).json({ error: "text required" });
  if (text.length > MAX_CHARS) return res.status(400).json({ error: "too_long", message: `Keep each message under ${MAX_CHARS} characters.` });
  try {
    const row = await loadSession(req, res);
    if (!row) return;
    if (row.status !== "active") return res.status(409).json({ error: "finished", message: "This conversation has ended. Start it again from the list." });
    if (row.messages.filter((m) => m.role === "learner").length >= MAX_TURNS)
      return res.status(409).json({ error: "session_full", message: "This conversation is long enough. Press “Finish & review” to see your wrap-up." });
    const left = await usageLeft(req.user.id, req.user);
    if (left.today <= 0 || left.month <= 0)
      return res.status(429).json({ error: "limit", message: left.today <= 0 ? `You've used today's ${DAILY} role-play messages. Come back tomorrow!` : `You've used this month's ${MONTHLY} role-play messages.`, left });

    const recurring = (await recurringSlips(req.user.id)).map((r) => r.type);
    const paidWith = await charge(req.user, row.scenario_id);
    let t;
    const started = Date.now();
    try { t = await takeTurn(row, text, recurring); }
    catch (e) { await refund(req.user, paidWith); throw e; }
    const log = logColumns({ calls: t.calls, latencyMs: Date.now() - started, agentText: t.reply, model: t.model, criticModel: t.criticModel });
    const turnId = await insertTurn(row.id, req.user.id, "turn", { learner_text: text, note: JSON.stringify(t.note), flags: JSON.stringify(t.flags), issue_types: t.issueTypes, paid_with: paidWith, ...log });
    const now = new Date().toISOString();
    const learnerMsg = { role: "learner", text, note: t.note, flags: t.flags, at: now, turn_id: turnId };
    const agentMsg = { role: "agent", text: t.reply, en: t.reply_en, words: t.words, hard_words: t.hard_words, level: t.level, at: now };
    const done = t.scene_done;
    await pool.query(`UPDATE roleplay_sessions SET messages = messages || $2::jsonb, input_tokens = input_tokens + $3,
        output_tokens = output_tokens + $4, model = $5, updated_at = now() WHERE id = $1`,
      [row.id, JSON.stringify([learnerMsg, agentMsg]), t.usage.input_tokens, t.usage.output_tokens, t.model]);
    res.json({ learner: learnerMsg, agent: agentMsg, scene_done: done, left: await usageLeft(req.user.id, req.user), plan: await planFor(req.user) });
  } catch (err) { sendError(res, err, "roleplay turn"); }
}));

// ---- "Help me say it": English (or half-Korean) wish → one suggested Korean line
roleplayRouter.post("/sessions/:id/hint", (req, res) => guarded(req, res, async () => {
  const wish = typeof req.body?.wish === "string" ? req.body.wish.trim().slice(0, MAX_CHARS) : "";
  try {
    const row = await loadSession(req, res);
    if (!row) return;
    const left = await usageLeft(req.user.id, req.user);
    if (left.today <= 0 || left.month <= 0) return res.status(429).json({ error: "limit", message: "You've used today's role-play messages. Come back tomorrow!", left });
    const paidWith = await charge(req.user, row.scenario_id);
    let h;
    const started = Date.now();
    try { h = await hint(row, wish); }
    catch (e) { await refund(req.user, paidWith); throw e; }
    await insertTurn(row.id, req.user.id, "hint", { learner_text: wish, paid_with: paidWith,
      ...logColumns({ calls: [{ model: h.model, usage: h.usage }], latencyMs: Date.now() - started, agentText: h.korean, model: h.model }) });
    await pool.query("UPDATE roleplay_sessions SET input_tokens = input_tokens + $2, output_tokens = output_tokens + $3 WHERE id = $1",
      [row.id, h.usage?.input_tokens || 0, h.usage?.output_tokens || 0]);
    res.json({ korean: h.korean, english: h.english, tip: h.tip, left: await usageLeft(req.user.id, req.user), plan: await planFor(req.user) });
  } catch (err) { sendError(res, err, "roleplay hint"); }
}));

// ---- wrap-up: goals met, strengths, what to practise (linked to grammar), intent quiz, words to save
const { patternKeys, getIndex } = explainInternals;
async function grammarLink(point) {
  if (!point) return null;
  const squash = (s) => s.replace(/\s+/g, "");
  const keys = patternKeys(point).map(squash);
  if (!keys.length) return { label: point, q: point.replace(/^[-~\s]+/, "") };
  const idx = await getIndex();
  let best = null, bestScore = 0;
  for (const g of idx.grammar) {
    const gk = g.keys.map(squash);
    const score = keys.filter((k) => gk.includes(k)).reduce((n, k) => n + k.length, 0);
    if (score > bestScore) { best = g; bestScore = score; }
  }
  return best ? { label: point, level: best.level, pattern: best.pattern, meaning: best.meaning } : { label: point, q: point.replace(/^[-~\s]+/, "") };
}

roleplayRouter.post("/sessions/:id/finish", (req, res) => guarded(req, res, async () => {
  try {
    const row = await loadSession(req, res);
    if (!row) return;
    if (row.status === "finished" && row.summary) return res.json({ session: sessionOut(row) });
    const learnerTurns = row.messages.filter((m) => m.role === "learner");
    if (!learnerTurns.length) {
      await pool.query("DELETE FROM roleplay_sessions WHERE id = $1", [row.id]);
      return res.json({ deleted: true });
    }
    const notes = learnerTurns.map((m) => ({ learner_text: m.text, note: m.note }));
    const started = Date.now();
    const w = await wrapUp(row, notes);
    const finishLog = logColumns({ calls: [{ model: w.model, usage: w.usage }], latencyMs: Date.now() - started, model: w.model });
    const summary = w.out;
    summary.focus = await Promise.all((summary.focus || []).slice(0, 3).map(async (f) => ({ ...f, grammar: await grammarLink(f.grammar_point).catch(() => null) })));
    // every TOPIK word the character used, for "save to My words"
    const seen = new Map();
    for (const m of row.messages) for (const wd of m.words || []) if (!seen.has(wd.key)) seen.set(wd.key, wd);
    summary.words = [...seen.values()].slice(0, 24);
    const targets = new Set(learnerTurns.flatMap((m) => m.note?.targets_used || []));
    summary.targets_used = [...targets];
    const { rows: [done] } = await pool.query(`UPDATE roleplay_sessions SET status = 'finished', summary = $2, finished_at = now(), updated_at = now(),
        input_tokens = input_tokens + $3, output_tokens = output_tokens + $4 WHERE id = $1 RETURNING *`,
      [row.id, JSON.stringify(summary), w.usage?.input_tokens || 0, w.usage?.output_tokens || 0]);
    await insertTurn(row.id, req.user.id, "finish", finishLog);
    res.json({ session: sessionOut(done) });
  } catch (err) { sendError(res, err, "roleplay wrap-up"); }
}));

// ---- past conversations
roleplayRouter.get("/sessions", async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT id, scenario_id, learner_level, status, created_at, updated_at,
        (summary->>'etiquette_score')::int AS etiquette, (summary->>'grammar_score')::int AS grammar,
        jsonb_array_length(messages) AS n FROM roleplay_sessions WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 30`, [req.user.id]);
    res.json(rows.filter((r) => scenarioById.has(r.scenario_id)).map((r) => ({ ...r, title: scenarioById.get(r.scenario_id).title, title_ko: scenarioById.get(r.scenario_id).title_ko })));
  } catch (e) { next(e); }
});

// ------------------------------------------------------------- My words
// Saved words become the "My words" flashcard deck on the Words page.
export const myWordsRouter = express.Router();
myWordsRouter.get("/", async (req, res, next) => {
  try {
    const { rows } = await pool.query("SELECT word_key, source, saved_at FROM saved_words WHERE learner_id = $1 ORDER BY saved_at DESC", [req.user.learner_id]);
    res.json(rows);
  } catch (e) { next(e); }
});
myWordsRouter.post("/", async (req, res, next) => {
  const keys = Array.isArray(req.body?.keys) ? req.body.keys.filter((k) => typeof k === "string").slice(0, 100) : [];
  const source = typeof req.body?.source === "string" ? req.body.source.slice(0, 80) : null;
  if (!keys.length) return res.status(400).json({ error: "keys array required" });
  try {
    const { rowCount } = await pool.query(`INSERT INTO saved_words (learner_id, word_key, source)
      SELECT $1, w.key, $3 FROM words w WHERE w.key = ANY($2) ON CONFLICT DO NOTHING`, [req.user.learner_id, keys, source]);
    res.json({ ok: true, added: rowCount });
  } catch (e) { next(e); }
});
myWordsRouter.delete("/:key", async (req, res, next) => {
  try {
    await pool.query("DELETE FROM saved_words WHERE learner_id = $1 AND word_key = $2", [req.user.learner_id, req.params.key]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});
