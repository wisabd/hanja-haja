import "dotenv/config";
import express from "express";
import { fileURLToPath } from "node:url";
import { pool } from "../db/pool.js";
import { buildDictionary, buildGrammar, buildQuestions, buildStats } from "./content.js";
import { explain, NotConfiguredError } from "./explain.js";
import { roleplayRouter, myWordsRouter } from "./roleplay/routes.js";
import { scenesRouter } from "./scenes/routes.js";
import { planRouter } from "./plan/routes.js";
import { startScheduler } from "./plan/service.js";
import { cardEvent, recallEvent, sawAnswer, sawCards } from "./skills/evidence.js";
import { catchUp } from "./skills/history.js";
import { skillsRouter } from "./skills/routes.js";
import { readRouter } from "./read/routes.js";
import { lessonsRouter } from "./lessons/routes.js";
import { analyticsPages } from "./analytics.js";
import { mailEnabled, learnerMailEnabled, appUrl } from "./mail.js";
import { requestContext, activityLogger, logEnabled } from "./research.js";
import { dashboardRouter } from "./dashboard.js";
import { loadUser, authRouter, gateApi, gatePages, requireJson } from "./auth.js";
import { MONTHLY_MESSAGES } from "./roleplay/billing.js";
import { DAILY_BUDGET } from "./budget.js";

const app = express();
if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
app.disable("x-powered-by");
// The staging copy (render.staging.yaml) asks search engines to leave every page out, and browsers to check for a newer
// page on every visit, so a change shows at once. Never set NOINDEX on the live site.
const STAGING = /^(on|true|1|yes)$/i.test(process.env.NOINDEX || "");
const PAGE_CACHE = STAGING ? "private, no-cache" : "private, max-age=3600";
if (STAGING) app.use((req, res, next) => { res.set("X-Robots-Tag", "noindex, nofollow"); next(); });
// Browser protections, on every answer: no guessing of file types, no other site may show the app in a frame (where a
// visitor could be tricked into pressing its buttons), other sites see only the domain in links, and https only once live.
app.use((req, res, next) => {
  res.set({ "X-Content-Type-Options": "nosniff", "X-Frame-Options": "SAMEORIGIN", "Referrer-Policy": "strict-origin-when-cross-origin",
    "Content-Security-Policy": "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; form-action 'self'" });
  if (req.secure) res.set("Strict-Transport-Security", "max-age=15552000");
  next();
});
app.use(express.json({ limit: "200kb" }));
app.use(loadUser);   // req.user when a session cookie is valid
app.use(requestContext);   // lets every Claude call be logged against the account that asked
app.use(activityLogger);   // research log: pages opened and actions taken by signed-in learners (docs/GUIDE.md 9h)

// ------------------------------------------------------------ open API
// Accounts, the home page numbers and the health check work without signing in.
app.use("/api/auth", authRouter);
app.use("/admin/usage", dashboardRouter);   // owner-only: view and download usage, chat and activity logs
app.get("/api/health", async (req, res) => {
  try { await pool.query("SELECT 1"); res.json({ ok: true }); }
  catch (e) { res.status(503).json({ ok: false, error: e.message }); }
});

// ------------------------------------------------------------- content API
// Content only changes when you reseed, so build each payload once and keep it.
// POST /api/admin/reload (or a restart) picks up a fresh seed.
const cache = new Map();
const cached = (name, build) => async (req, res, next) => {
  try {
    if (!cache.has(name)) cache.set(name, build().catch((e) => { cache.delete(name); throw e; }));
    const data = await cache.get(name);
    res.set("Cache-Control", "no-cache");
    res.json(typeof data === "function" ? data(req) : data);
  } catch (err) { next(err); }
};
const dict = () => { if (!cache.has("dict")) cache.set("dict", buildDictionary().catch((e) => { cache.delete("dict"); throw e; })); return cache.get("dict"); };

app.get("/api/stats", cached("stats", buildStats));
app.get("/api/grammar-summary", cached("grammarSummary", async () => {   // counts for the home page
  const G = await buildGrammar();
  return ["I", "II"].map((lv) => {
    const L = G.filter((e) => e.lv === lv), cats = {};
    L.forEach((e) => { cats[e.cat] = (cats[e.cat] || 0) + 1; });
    return { lv, n: L.length, ex: L.reduce((s, e) => s + e.ex.length, 0), top: Object.entries(cats).sort((a, b) => b[1] - a[1]).slice(0, 5) };
  });
}));
app.post("/api/admin/reload", (req, res) => {
  if (req.ip !== "::1" && req.ip !== "127.0.0.1" && req.ip !== "::ffff:127.0.0.1") return res.status(403).end();
  cache.clear(); res.json({ ok: true });
});

// Everything below needs a signed-in account (free).
app.use("/api", requireJson, gateApi);

app.get("/api/roots", async (req, res, next) => { try { res.json((await dict()).roots); } catch (e) { next(e); } });
app.get("/api/cards", async (req, res, next) => { try { res.json((await dict()).cards); } catch (e) { next(e); } });
app.get("/api/hanja-index", async (req, res, next) => { try { res.json((await dict()).hanjaIndex); } catch (e) { next(e); } });
app.get("/api/grammar", cached("grammar", buildGrammar));
app.get("/api/questions", cached("questions", buildQuestions));

// ------------------------------------------------------------ learner API
// Each account has one learner row (GET /api/auth/me gives its id). Only its owner can use it.
async function learner(req, res, next) {
  if (req.params.id !== req.user?.learner_id) return res.status(403).json({ error: "not your learner id" });
  try {
    const { rowCount } = await pool.query("UPDATE learners SET last_seen = now() WHERE id = $1", [req.params.id]);
    if (!rowCount) return res.status(404).json({ error: "unknown learner" });
    next();
  } catch (e) { next(e); }
}

app.get("/api/learners/:id/progress", learner, async (req, res, next) => {
  try {
    const [g, a, t] = await Promise.all([
      pool.query("SELECT level, pattern FROM grammar_learned WHERE learner_id = $1", [req.params.id]),
      pool.query("SELECT question_id, state FROM question_attempts WHERE learner_id = $1", [req.params.id]),
      // for the Today dashboard: how many answers were marked, and how many of those were right
      pool.query(`SELECT count(*) FILTER (WHERE correct IS NOT NULL)::int AS marked, count(*) FILTER (WHERE correct)::int AS correct
        FROM question_attempts WHERE learner_id = $1`, [req.params.id]),
    ]);
    res.json({
      grammar: Object.fromEntries(g.rows.map((r) => [`${r.level}|${r.pattern}`, 1])),
      practice: Object.fromEntries(a.rows.map((r) => [r.question_id, r.state])),
      practiceStats: t.rows[0],
    });
  } catch (e) { next(e); }
});

// ---- flashcard reviews and study days (the Today dashboard's streak and heatmap)
const DAY = { test: (s) => {      // a real date: 2027-02-31 has the right shape but the database refuses it
  if (typeof s !== "string" || !/^(19|20|21)\d{2}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !isNaN(d) && d.toISOString().startsWith(s);
} };
const reviewRow = (k, v) => (typeof k === "string" && k.length <= 100 && v && Number.isInteger(v.g) && v.g >= 1 && v.g <= 4
  && Number.isInteger(v.ivl) && v.ivl >= 0 && v.ivl <= 3650 && DAY.test(v.due) && Number.isInteger(v.n) && v.n >= 1 && v.n <= 1e6 ? [k, v.g, v.ivl, v.due, v.n] : null);
// reviews sent later carry no time of their own: the due date minus the interval is the day the card was graded
const reviewedOn = (due, days) => new Date(Date.parse(`${due}T12:00:00Z`) - days * 86400e3);
const UPSERT_REVIEW = `INSERT INTO card_reviews (learner_id, word_key, grade, interval_days, due, reviews) VALUES ($1,$2,$3,$4,$5,$6)
  ON CONFLICT (learner_id, word_key) DO UPDATE SET grade = EXCLUDED.grade, interval_days = EXCLUDED.interval_days,
    due = EXCLUDED.due, reviews = EXCLUDED.reviews, updated_at = now()
  WHERE EXCLUDED.reviews >= card_reviews.reviews`;   // a stale tab or an old local copy never overwrites newer reviews

// ---- active recall: same grades, own schedule. Items are named "produce|<word key>" or "root|<root key>".
const RECALL_KEY = /^(produce|root)\|(.{1,100})$/s;
const recallRow = (name, v) => {
  const k = RECALL_KEY.exec(name), r = k && reviewRow(k[2], v);
  return r && DAY.test(v.first) && DAY.test(v.last) ? [k[1], ...r, v.first, v.last] : null;
};
const UPSERT_RECALL = `INSERT INTO recall_reviews (learner_id, mode, item_key, grade, interval_days, due, reviews, first_day, last_day)
  SELECT $1, * FROM unnest($2::text[], $3::text[], $4::smallint[], $5::int[], $6::date[], $7::int[], $8::date[], $9::date[])
  ON CONFLICT (learner_id, mode, item_key) DO UPDATE SET grade = EXCLUDED.grade, interval_days = EXCLUDED.interval_days,
    due = EXCLUDED.due, reviews = EXCLUDED.reviews, last_day = EXCLUDED.last_day, updated_at = now()
  WHERE EXCLUDED.reviews >= recall_reviews.reviews`;

// → { cards: { wordKey: { g, ivl, due, n } }, recall: { "produce|wordKey": { g, ivl, due, n, first, last } }, days: ["2026-12-12", ...] } (days: the last 400)
app.get("/api/learners/:id/reviews", learner, async (req, res, next) => {
  try {
    const [c, d, a] = await Promise.all([
      pool.query("SELECT word_key, grade, interval_days, to_char(due, 'YYYY-MM-DD') AS due, reviews FROM card_reviews WHERE learner_id = $1", [req.params.id]),
      pool.query("SELECT to_char(day, 'YYYY-MM-DD') AS day FROM study_days WHERE learner_id = $1 ORDER BY day DESC LIMIT 400", [req.params.id]),
      pool.query(`SELECT mode, item_key, grade, interval_days, to_char(due, 'YYYY-MM-DD') AS due, reviews,
        to_char(first_day, 'YYYY-MM-DD') AS first, to_char(last_day, 'YYYY-MM-DD') AS last FROM recall_reviews WHERE learner_id = $1`, [req.params.id]),
    ]);
    res.json({
      cards: Object.fromEntries(c.rows.map((r) => [r.word_key, { g: r.grade, ivl: r.interval_days, due: r.due, n: r.reviews }])),
      recall: Object.fromEntries(a.rows.map((r) => [`${r.mode}|${r.item_key}`, { g: r.grade, ivl: r.interval_days, due: r.due, n: r.reviews, first: r.first, last: r.last }])),
      days: d.rows.map((r) => r.day).reverse(),
    });
  } catch (e) { next(e); }
});

// body: { g, ivl, due, n } — one graded card
app.put("/api/learners/:id/reviews/:word", learner, async (req, res, next) => {
  const row = reviewRow(req.params.word, req.body);
  if (!row) return res.status(400).json({ error: "g (1-4), ivl, due (YYYY-MM-DD) and n required" });
  try {
    const { rowCount } = await pool.query(UPSERT_REVIEW, [req.params.id, ...row]);
    if (rowCount) await sawCards(req.params.id, [cardEvent(row[0], row[1], row[4])]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// body: { items: { "produce|wordKey": { g, ivl, due, n, first, last } }, detail? } — one graded item, or everything a browser saved offline.
// detail, with one item: how the answer went before the learner graded it (server/skills/evidence.js, recallEvent)
app.post("/api/learners/:id/recall", learner, async (req, res, next) => {
  const items = Object.entries((req.body && req.body.items) || {}).slice(0, 5000);
  const rows = items.map(([k, v]) => recallRow(k, v)).filter(Boolean);
  if (!rows.length) return res.status(400).json({ error: "items: { \"produce|word\" or \"root|root\": { g (1-4), ivl, due, n, first, last } } required" });
  try {
    const { rows: kept } = await pool.query(`${UPSERT_RECALL} RETURNING mode, item_key`, [req.params.id, ...rows[0].map((_, i) => rows.map((r) => r[i]))]);
    const saved = new Set(kept.map((k) => `${k.mode}|${k.item_key}`)), alone = rows.length === 1;
    await sawCards(req.params.id, rows.filter((r) => saved.has(`${r[0]}|${r[1]}`)).map((r) => recallEvent(r[0], r[1], r[2], r[5], alone ? undefined : reviewedOn(r[4], r[3]), alone ? req.body.detail : null)));
    res.json({ ok: true, items: rows.length });
  } catch (e) { next(e); }
});

// body: { cards: { wordKey: { g, ivl, due, n } }, days: [...] } — uploads what this browser saved before it was signed in
app.post("/api/learners/:id/reviews/import", learner, async (req, res, next) => {
  const rows = Object.entries((req.body && req.body.cards) || {}).slice(0, 10000).map(([k, v]) => reviewRow(k, v)).filter(Boolean);
  const sent = req.body && req.body.days;
  const days = [...new Set((Array.isArray(sent) ? sent : []).filter((d) => DAY.test(d)))].slice(-400);
  try {
    if (rows.length) {
      const cols = rows[0].length;
      const { rows: kept } = await pool.query(`${UPSERT_REVIEW} RETURNING word_key`.replace("VALUES ($1,$2,$3,$4,$5,$6)", "SELECT $1, * FROM unnest($2::text[], $3::smallint[], $4::int[], $5::date[], $6::int[])"),
        [req.params.id, ...Array.from({ length: cols }, (_, i) => rows.map((r) => r[i]))]);
      const saved = new Set(kept.map((k) => k.word_key));
      await sawCards(req.params.id, rows.filter((r) => saved.has(r[0])).map((r) => cardEvent(r[0], r[1], r[4], reviewedOn(r[3], r[2]))));
    }
    if (days.length) await pool.query("INSERT INTO study_days (learner_id, day) SELECT $1, unnest($2::date[]) ON CONFLICT DO NOTHING", [req.params.id, days]);
    res.json({ ok: true, cards: rows.length, days: days.length });
  } catch (e) { next(e); }
});

// body: { day: "YYYY-MM-DD" } — the learner's local date
app.post("/api/learners/:id/days", learner, async (req, res, next) => {
  const day = req.body && req.body.day;
  if (!DAY.test(day)) return res.status(400).json({ error: "day (YYYY-MM-DD) required" });
  try { await pool.query("INSERT INTO study_days (learner_id, day) VALUES ($1, $2) ON CONFLICT DO NOTHING", [req.params.id, day]); res.json({ ok: true }); } catch (e) { next(e); }
});

// body: { level, pattern, learned: true|false }
app.put("/api/learners/:id/grammar", learner, async (req, res, next) => {
  const { level, pattern, learned } = req.body || {};
  if (!["I", "II"].includes(level) || typeof pattern !== "string") return res.status(400).json({ error: "level and pattern required" });
  try {
    if (learned) await pool.query("INSERT INTO grammar_learned (learner_id, level, pattern) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [req.params.id, level, pattern]);
    else await pool.query("DELETE FROM grammar_learned WHERE learner_id = $1 AND level = $2 AND pattern = $3", [req.params.id, level, pattern]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// body: the page's answer state for one question, e.g. { c: 2, t: 1733... } or { shown: true, g1: "...", self: "ok" }
app.put("/api/learners/:id/practice/:qid", learner, async (req, res, next) => {
  const state = req.body;
  if (!state || typeof state !== "object" || Array.isArray(state)) return res.status(400).json({ error: "state object required" });
  try {
    const { rows: [q] } = await pool.query("SELECT answer, section FROM exam_questions WHERE id = $1", [req.params.qid]);
    if (!q) return res.status(404).json({ error: "unknown question" });
    const choice = [1, 2, 3, 4].includes(state.c) ? state.c : null;
    const correct = q.section === "W" ? (state.auto || state.self === "ok" ? true : state.self === "bad" ? false : null)
      : choice && q.answer ? choice === q.answer : null;
    await pool.query(`INSERT INTO question_attempts (learner_id, question_id, choice, correct, state) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (learner_id, question_id) DO UPDATE SET choice = $3, correct = $4, state = $5, updated_at = now()`,
      [req.params.id, req.params.qid, choice, correct, state]);
    if (q.section !== "W" && correct !== null) await sawAnswer(req.params.id, { id: req.params.qid, correct, t: state.t });
    res.json({ ok: true, correct });
  } catch (e) { next(e); }
});

// body: { ids: ["35R5", ...] } — "Clear my answers for this selection", or a single "Try again"
app.post("/api/learners/:id/practice/clear", learner, async (req, res, next) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids)) return res.status(400).json({ error: "ids array required" });
  try {
    await pool.query("DELETE FROM question_attempts WHERE learner_id = $1 AND question_id = ANY($2)", [req.params.id, ids]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ------------------------------------------------------ explain my mistake
// body: { questionId: "96R3", chosen: 2 } → { explanation, grammar: [...], words: [...], cached }
const pending = new Map();   // one Claude call per question+choice, even if two learners ask at once
app.post("/api/explain", async (req, res, next) => {
  const { questionId, chosen } = req.body || {};
  if (typeof questionId !== "string" || ![1, 2, 3, 4].includes(chosen)) return res.status(400).json({ error: "questionId and chosen (1–4) required" });
  const key = `${questionId}|${chosen}`;
  try {
    if (!pending.has(key)) pending.set(key, explain(questionId, chosen).finally(() => pending.delete(key)));
    const out = await pending.get(key);
    res.locals.logExtra = { cached: !!out.cached, model: out.model };
    res.json(out);
  } catch (err) {
    if (err instanceof NotConfiguredError) return res.status(503).json({ error: "not_configured", message: err.message });
    if (err.expose) return res.status(err.status).json({ error: err.status >= 500 ? "explain_failed" : err.message, message: err.message });
    console.error("explain failed:", err);
    res.status(502).json({ error: "explain_failed", message: "The explanation could not be generated right now. Try again in a moment." });
  }
});

// In-page views the server can't see (roots.html#/r/…), sent by js/nav.js. activityLogger saves the body.
app.post("/api/events", (req, res) => res.status(204).end());

// ------------------------------------------------------ role-play conversations
app.use("/api/roleplay", roleplayRouter);
app.use("/api/scenes", scenesRouter);       // Real-life scenarios: group conversations with several AI characters
app.use("/api/plan", planRouter);          // weekly plan (teaching agent)
app.use("/api/skills", skillsRouter);      // what the learner knows, from the learner model
app.use("/api/read", readRouter);          // Read anything: pasted text → words you know, can guess, or should learn
app.use("/api/lessons", lessonsRouter);    // Beginner path: units, quiz results
app.use("/api/my-words", myWordsRouter);   // "My words" flashcard deck

// ----------------------------------------------------------------- pages
const publicDir = fileURLToPath(new URL("../public", import.meta.url));
// Google Search Console checks this file while signed out, and its contents must stay exactly as issued,
// so it is sent before the sign-in gate and the analytics script. Keep it: Google re-checks it from time to time.
const GOOGLE_VERIFICATION = "googleac34c745bd047a31.html";
app.get(`/${GOOGLE_VERIFICATION}`, (req, res) => res.sendFile(GOOGLE_VERIFICATION, { root: publicDir }));
app.use(gatePages);                   // sends signed-out visitors to account.html
app.use(analyticsPages(publicDir));   // adds the Umami script to pages when UMAMI_* is set in .env
// "private": pages and pictures are for signed-in members, so shared caches must not keep them
app.use(express.static(publicDir, { extensions: ["html"], maxAge: "1h", setHeaders: (res) => res.set("Cache-Control", PAGE_CACHE) }));

app.use("/api", (req, res) => res.status(404).json({ error: "not found" }));
// Values the database can't hold (a number too large, an impossible date, a zero byte) are the sender's mistake, not ours
const BAD_VALUE = new Set(["22003", "22007", "22008", "22021", "22P02", "22P05"]);
app.use((err, req, res, next) => {
  const status = err.status >= 400 && err.status < 500 ? err.status : BAD_VALUE.has(err.code) ? 400 : 500;
  if (status === 500) console.error(err);
  if (res.headersSent) return next(err);      // the answer has already gone out, so it can't be replaced
  if (status !== 500) return res.status(status).json({ error: status === 413 ? "That is too large." : "That request couldn't be read." });
  res.status(500).json({ error: "server error", detail: process.env.NODE_ENV === "production" ? undefined : err.message });
});

// Last safety net: a promise nobody caught is logged instead of stopping the server for everyone.
process.on("unhandledRejection", (e) => console.error("unhandled rejection:", e));

const port = Number(process.env.PORT) || 3000;
startScheduler();
app.listen(port, () => {
  catchUp().catch((e) => console.error("learner model, earlier activity:", e.message));   // in the background; safe to repeat
  console.log(`Let's Learn Hanja is running at http://localhost:${port}`);
  console.log(`Access: free with an account. Role-play: ${MONTHLY_MESSAGES} messages per account per month (owner accounts unlimited)`);
  console.log(DAILY_BUDGET === null ? "AI spending cap: off" : `AI spending cap: $${DAILY_BUDGET} a day for the whole app (AI_DAILY_BUDGET_USD)`);
  console.log(mailEnabled() ? `Owner emails: on (to ${process.env.ADMIN_EMAIL}, links point to ${appUrl()})` : "Owner emails: off (set RESEND_API_KEY and ADMIN_EMAIL to get an email for each sign-up)");
  console.log(learnerMailEnabled() ? `Password reset by email: on (from ${process.env.MAIL_FROM})` : "Password reset by email: off (set RESEND_API_KEY and MAIL_FROM, an address on a domain verified in Resend)");
  console.log(logEnabled() ? `Logs: on (every Claude call, role-play chat and learner action is saved; view and download at ${appUrl()}/admin/usage for the accounts in FREE_EMAILS or ADMIN_EMAIL)` : "Logs: off (RESEARCH_LOG=off)");
  console.log(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN
    ? `AI features (Explain my mistake, Role-play): on, model ${process.env.ROLEPLAY_MODEL || process.env.CLAUDE_MODEL || "claude-sonnet-5-5"}`
    : "AI features (Explain my mistake, Role-play): off (set ANTHROPIC_API_KEY to turn on)");
  console.log(process.env.UMAMI_WEBSITE_ID && process.env.UMAMI_SCRIPT_URL ? "Visitor analytics: on (Umami)" : "Visitor analytics: off (set UMAMI_WEBSITE_ID and UMAMI_SCRIPT_URL in .env to turn on)");
});
