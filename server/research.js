// Research log: every Claude call (tokens, cost, latency) and every learner action, saved in Postgres for
// evaluation work later. Owner dashboard at /admin/usage (server/dashboard.js). README 9h.
// - requestContext: remembers which account a request belongs to, so callClaude can log the call against it
//   without passing the user through every function.
// - logAiCall: one ai_calls row per Claude API call, success or failure.
// - activityLogger: one activity_log row per page opened and per learner action (API write) by a signed-in account.
import { AsyncLocalStorage } from "node:async_hooks";
import { pool } from "../db/pool.js";
import { costOf } from "./roleplay/telemetry.js";

const ctx = new AsyncLocalStorage();
export const requestContext = (req, res, next) => ctx.run({ userId: req.user?.id || null }, next);
// The same for work with no request behind it, such as the weekly plan scheduler
export const runAs = (userId, fn) => ctx.run({ userId }, fn);
export const logEnabled = () => !/^(off|false|0|no)$/i.test(process.env.RESEARCH_LOG || "on");

// Never lets a logging problem break a request
const quietly = (p) => p.catch((e) => console.error("research log:", e.message));

export function logAiCall({ feature, model, usage, latencyMs, error = null }) {
  if (!logEnabled()) return;
  const c = costOf(usage ? [{ model, usage }] : []);
  quietly(pool.query(`INSERT INTO ai_calls (user_id, feature, model, ok, error, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, latency_ms)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [ctx.getStore()?.userId || null, String(feature).slice(0, 60), model || null, !error, error ? String(error).slice(0, 500) : null,
      c.input_tokens, c.output_tokens, c.cache_read_tokens, c.cache_write_tokens, c.cost_usd, Math.round(latencyMs)]));
}

export function logActivity(userId, kind, fields = {}) {
  if (!logEnabled() || !userId) return;
  quietly(pool.query("INSERT INTO activity_log (user_id, kind, method, path, status, latency_ms, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [userId, kind, fields.method || null, fields.path ? String(fields.path).slice(0, 300) : null, fields.status ?? null, fields.latencyMs ?? null,
      fields.detail === undefined ? null : JSON.stringify(fields.detail)]));
}

// Request bodies worth keeping for research. Auth bodies (passwords) are never stored, nor is /api/read: learners paste
// contracts and private messages there. Do not add it.
const KEEP_BODY = /^\/api\/(learners|explain|roleplay|scenes|my-words|plan|lessons|events)\b/;
// What learners type in a conversation stays out of this log: it is saved once, in roleplay_turns, and downloads of it
// follow the learner's research choice. The scenario, level and so on are still logged.
const CONVERSATION = /^\/api\/(roleplay|scenes)\b/;
function keptBody(path, body) {
  if (!CONVERSATION.test(path) || !body || typeof body !== "object") return trimBody(body);
  const { text, wish, comment, ...rest } = body;
  return trimBody(rest);
}
const ASSET = /\.(js|css|png|jpe?g|webp|svg|json|mp3|ico|woff2?)$/i;
function trimBody(body) {
  if (!body || typeof body !== "object") return null;
  const s = JSON.stringify(body);
  return s.length <= 4000 ? body : { truncated: true, text: s.slice(0, 4000) };
}

export function activityLogger(req, res, next) {
  if (!logEnabled()) return next();
  const t0 = performance.now();
  res.on("finish", () => {
    const userId = req.user?.id;
    if (!userId) return;
    const path = req.originalUrl.split("?")[0];
    if (path.startsWith("/api/auth") || path.startsWith("/admin")) return;   // sign-in is logged on its own, without the body
    const isApi = path.startsWith("/api/");
    const write = !["GET", "HEAD", "OPTIONS"].includes(req.method);
    const page = !isApi && req.method === "GET" && !ASSET.test(path) && res.statusCode < 400;
    if (!(isApi && write) && !page) return;
    logActivity(userId, page ? "page" : "api", {
      method: req.method, path: page ? req.originalUrl.slice(0, 300) : path, status: res.statusCode, latencyMs: Math.round(performance.now() - t0),
      // res.locals.logExtra: what a route adds about the outcome, e.g. { cached: true } for an explanation
      detail: isApi && KEEP_BODY.test(path) ? { ...keptBody(path, req.body), ...res.locals.logExtra } : undefined,
    });
  });
  next();
}
