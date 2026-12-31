// /api/scenes/* — Real-life scenarios (group conversations with several AI characters).
// Mounted after gateApi, so req.user is a signed-in member. Conversations live in the same tables as 1:1
// role-play (roleplay_sessions / roleplay_turns, scenario ids start with "group-"), so they share the monthly
// allowance (one learner message = one message, "Help me say it" too), the 👍/👎 route, the owner's export and
// the usage dashboard.
import express from "express";
import { pool } from "../../db/pool.js";
import { NotConfiguredError } from "../claude.js";
import { getVocab, levelCheck } from "../roleplay/korean.js";
import { speechLabel } from "../roleplay/agent.js";
import { planFor, canUse, charge, LimitReached, limitMessage } from "../roleplay/billing.js";
import { logColumns } from "../roleplay/telemetry.js";
import { sawMessage } from "../skills/evidence.js";
import { SCENES, sceneById, takeGroupTurn, groupHint, groupWrapUp, CHARACTER_MODEL, DIRECTOR_MODEL, COACH_MODEL } from "./swarm.js";

export const scenesRouter = express.Router();

const MAX_TURNS = Number(process.env.ROLEPLAY_SESSION_TURNS) || 30;
const MAX_CHARS = 400;

const publicScene = (s) => ({
  id: s.id, cat: s.cat, level: s.level, title: s.title, title_ko: s.title_ko, setting: s.setting, task: s.task, user_role: s.user_role,
  cast: s.cast.map((c) => ({ id: c.id, name: c.name, short: c.short, role_ko: c.role_ko, role_en: c.role_en, age: c.age, higher: !!c.higher, color: c.color, voice: c.voice,
    speaks: c.speaks, learner_speech: c.learner_speech, speech_label: speechLabel(c.learner_speech), relationship: c.relationship })),
  forbidden: s.forbidden, targets: s.targets, etiquette: s.etiquette,
});

const sessionOut = (row) => ({
  id: row.id, scene: publicScene(sceneById.get(row.scenario_id)), level: row.learner_level, status: row.status,
  messages: row.messages.map(({ intent, ...m }) => m),   // the director's notes stay server-side (they are in the export)
  summary: row.summary, created_at: row.created_at,
});

async function loadSession(req, res) {
  const { rows: [row] } = await pool.query("SELECT * FROM roleplay_sessions WHERE id = $1 AND user_id = $2", [req.params.id, req.user.id]).catch(() => ({ rows: [] }));
  if (!row || !sceneById.has(row.scenario_id)) { res.status(404).json({ error: "conversation not found" }); return null; }
  return row;
}

function sendError(res, err, what) {
  if (err instanceof LimitReached) return res.status(429).json({ error: "limit", message: err.message });
  if (err instanceof NotConfiguredError) return res.status(503).json({ error: "not_configured", message: "Real-life scenarios are switched off on this server: they need an Anthropic API key (ANTHROPIC_API_KEY)." });
  if (err.expose) return res.status(err.status || 502).json({ error: "ai_failed", message: err.message });
  console.error(`${what} failed:`, err);
  res.status(502).json({ error: "ai_failed", message: "The group couldn't answer right now. Try again in a moment." });
}

async function recurringSlips(userId) {
  const { rows } = await pool.query(`SELECT t AS type, count(*)::int AS n FROM roleplay_turns, unnest(issue_types) t
    WHERE user_id = $1 AND created_at > now() - interval '60 days' GROUP BY t HAVING count(*) >= 2 ORDER BY n DESC LIMIT 5`, [userId]);
  return rows;
}

async function insertTurn(sessionId, userId, kind, cols) {
  const keys = Object.keys(cols);
  const { rows: [t] } = await pool.query(
    `INSERT INTO roleplay_turns (session_id, user_id, kind, ${keys.join(", ")}) VALUES ($1, $2, $3, ${keys.map((_, i) => `$${i + 4}`).join(", ")}) RETURNING id`,
    [sessionId, userId, kind, ...keys.map((k) => cols[k])]);
  return Number(t.id);
}

const busy = new Set();
async function guarded(req, res, fn) {
  if (busy.has(req.params.id)) return res.status(409).json({ error: "busy", message: "The group is still answering your last message." });
  busy.add(req.params.id);
  try { await fn(); } finally { busy.delete(req.params.id); }
}

// ---- scenes + this learner's history and allowance
scenesRouter.get("/scenarios", async (req, res, next) => {
  try {
    const ids = SCENES.map((s) => s.id);
    const [{ rows: done }, slips, plan] = await Promise.all([
      pool.query(`SELECT scenario_id, count(*) FILTER (WHERE status = 'finished')::int AS finished,
          max((summary->>'etiquette_score')::int) AS best,
          (array_agg(id ORDER BY updated_at DESC) FILTER (WHERE status = 'active'))[1] AS active_id
        FROM roleplay_sessions WHERE user_id = $1 AND scenario_id = ANY($2) GROUP BY scenario_id`, [req.user.id, ids]),
      recurringSlips(req.user.id),
      planFor(req.user),
    ]);
    res.json({
      scenes: SCENES.map(publicScene), history: Object.fromEntries(done.map((r) => [r.scenario_id, r])), slips, plan,
      models: { characters: CHARACTER_MODEL, director: DIRECTOR_MODEL, coach: COACH_MODEL },
      enabled: !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
    });
  } catch (e) { next(e); }
});

// ---- start: the opening lines come from the scene file, so starting costs nothing
scenesRouter.post("/sessions", async (req, res, next) => {
  const s = sceneById.get(req.body?.sceneId);
  const level = Number(req.body?.level);
  if (!s || ![2, 3, 4].includes(level)) return res.status(400).json({ error: "sceneId and level (2, 3 or 4) required" });
  try {
    if (!(await canUse(req.user))) return res.status(429).json({ error: "limit", message: limitMessage(), plan: await planFor(req.user) });
    const vocab = await getVocab();
    const names = s.cast.flatMap((c) => [c.name, c.short, ...(c.aliases || [])]);
    const at = new Date().toISOString();
    const opening = s.opening.map((o) => ({ role: "agent", speaker: o.speaker, text: o.text, en: o.en, words: levelCheck(vocab, o.text, level, names).glossary, at }));
    const { rows: [row] } = await pool.query(
      "INSERT INTO roleplay_sessions (user_id, scenario_id, learner_level, messages, model) VALUES ($1,$2,$3,$4,$5) RETURNING *",
      [req.user.id, s.id, level, JSON.stringify(opening), CHARACTER_MODEL]);
    res.json({ session: sessionOut(row), plan: await planFor(req.user) });
  } catch (e) { next(e); }
});

scenesRouter.get("/sessions/:id", async (req, res, next) => {
  try {
    const row = await loadSession(req, res);
    if (row) res.json({ session: sessionOut(row), plan: await planFor(req.user) });
  } catch (e) { next(e); }
});

// ---- one learner message → the coach's note + 1 to 3 characters' lines
scenesRouter.post("/sessions/:id/turn", (req, res) => guarded(req, res, async () => {
  const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  if (!text) return res.status(400).json({ error: "text required" });
  if (text.length > MAX_CHARS) return res.status(400).json({ error: "too_long", message: `Keep each message under ${MAX_CHARS} characters.` });
  let hold;
  try {
    const row = await loadSession(req, res);
    if (!row) return;
    if (row.status !== "active") return res.status(409).json({ error: "finished", message: "This scene has ended. Start it again from the list." });
    if (row.messages.filter((m) => m.role === "learner").length >= MAX_TURNS)
      return res.status(409).json({ error: "session_full", message: "This scene is long enough. Press “Finish & review” to see your wrap-up." });

    const recurring = (await recurringSlips(req.user.id)).map((r) => r.type);
    hold = await charge(req.user);
    const paidWith = hold.paidWith;
    const started = Date.now();
    const to = typeof req.body?.to === "string" ? req.body.to : null;
    const t = await takeGroupTurn(row, text, recurring, to);   // a failed round saves nothing, so it doesn't count
    const scene = sceneById.get(row.scenario_id);
    const agentText = t.lines.map((l) => `${scene.cast.find((c) => c.id === l.speaker).name}: ${l.text}`).join("\n");
    const log = logColumns({ calls: t.calls, latencyMs: Date.now() - started, agentText, model: t.model, criticModel: t.criticModel });
    const turnId = await insertTurn(row.id, req.user.id, "turn", {
      learner_text: text, note: JSON.stringify(t.note), issue_types: t.issueTypes, paid_with: paidWith,
      flags: JSON.stringify(t.flags), round: JSON.stringify({ addressee: t.addressee, plan: t.plan, steps: t.calls.map((c) => c.step) }), ...log,
    });
    const now = new Date().toISOString();
    const learnerMsg = { role: "learner", text, to: t.addressee, note: t.note, flags: t.flags, at: now, turn_id: turnId };
    const lines = t.lines.map((l) => ({ ...l, at: now }));
    await pool.query(`UPDATE roleplay_sessions SET messages = messages || $2::jsonb, input_tokens = input_tokens + $3,
        output_tokens = output_tokens + $4, updated_at = now() WHERE id = $1`,
      [row.id, JSON.stringify([learnerMsg, ...lines]), t.usage.input_tokens, t.usage.output_tokens]);
    res.json({ learner: learnerMsg, replies: lines.map(({ intent, ...m }) => m), scene_done: t.sceneDone, plan: await planFor(req.user) });
    sawMessage(turnId);      // the learner model, after the reply is on its way
  } catch (err) { sendError(res, err, "scene turn"); }
  finally { await hold?.release(); }
}));

// ---- "Help me say it"
scenesRouter.post("/sessions/:id/hint", (req, res) => guarded(req, res, async () => {
  const wish = typeof req.body?.wish === "string" ? req.body.wish.trim().slice(0, MAX_CHARS) : "";
  let hold;
  try {
    const row = await loadSession(req, res);
    if (!row) return;
    hold = await charge(req.user);
    const paidWith = hold.paidWith;
    const started = Date.now();
    const h = await groupHint(row, wish, typeof req.body?.to === "string" ? req.body.to : null);
    await insertTurn(row.id, req.user.id, "hint", { learner_text: wish, paid_with: paidWith,
      ...logColumns({ calls: [{ model: h.model, usage: h.usage }], latencyMs: Date.now() - started, agentText: h.korean, model: h.model }) });
    await pool.query("UPDATE roleplay_sessions SET input_tokens = input_tokens + $2, output_tokens = output_tokens + $3 WHERE id = $1",
      [row.id, h.usage?.input_tokens || 0, h.usage?.output_tokens || 0]);
    res.json({ korean: h.korean, english: h.english, tip: h.tip, to: h.to, plan: await planFor(req.user) });
  } catch (err) { sendError(res, err, "scene hint"); }
  finally { await hold?.release(); }
}));

// ---- wrap-up (free)
scenesRouter.post("/sessions/:id/finish", (req, res) => guarded(req, res, async () => {
  try {
    const row = await loadSession(req, res);
    if (!row) return;
    if (row.status === "finished" && row.summary) return res.json({ session: sessionOut(row) });
    const learnerTurns = row.messages.filter((m) => m.role === "learner");
    if (!learnerTurns.length) {
      await pool.query("DELETE FROM roleplay_sessions WHERE id = $1", [row.id]);
      return res.json({ deleted: true });
    }
    const started = Date.now();
    const w = await groupWrapUp(row, learnerTurns.map((m) => ({ learner_text: m.text, note: m.note })));
    const summary = w.out;
    const seen = new Map();
    for (const m of row.messages) for (const wd of m.words || []) if (!seen.has(wd.key)) seen.set(wd.key, wd);
    summary.words = [...seen.values()].slice(0, 24);
    summary.targets_used = [...new Set(learnerTurns.flatMap((m) => m.note?.targets_used || []))];
    // who the learner spoke to, and how many of those messages the coach found socially appropriate
    const scene = sceneById.get(row.scenario_id);
    summary.by_person = scene.cast.map((c) => {
      const mine = learnerTurns.filter((m) => m.to === c.id);
      return { id: c.id, name: c.name, messages: mine.length, appropriate: mine.filter((m) => m.note?.socially_appropriate !== false).length, speech_label: speechLabel(c.learner_speech) };
    });
    const { rows: [done] } = await pool.query(`UPDATE roleplay_sessions SET status = 'finished', summary = $2, finished_at = now(), updated_at = now(),
        input_tokens = input_tokens + $3, output_tokens = output_tokens + $4 WHERE id = $1 RETURNING *`,
      [row.id, JSON.stringify(summary), w.usage?.input_tokens || 0, w.usage?.output_tokens || 0]);
    await insertTurn(row.id, req.user.id, "finish", logColumns({ calls: [{ model: w.model, usage: w.usage }], latencyMs: Date.now() - started, model: w.model }));
    res.json({ session: sessionOut(done) });
  } catch (err) { sendError(res, err, "scene wrap-up"); }
}));
