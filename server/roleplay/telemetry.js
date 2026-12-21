// Role-play beta log: what each Claude call cost and how long each message took, so the owner can
// see real usage (npm run admin -- rp-stats / rp-export) and build an evaluation set from learners' 👍/👎.
//
// Prices are US dollars per million tokens (Claude API list prices, December 2026). Override with
// ROLEPLAY_PRICES='{"claude-sonnet-5-5":{"in":2,"out":10,"cacheRead":0.1,"cacheWrite":2.5}}' when they change.
import crypto from "node:crypto";
import { pool } from "../../db/pool.js";

const DEFAULT_PRICES = {
  "claude-opus-5-6":   { in: 4,   out: 20,  cacheRead: 0.20, cacheWrite: 5 },
  "claude-opus-5-5":   { in: 4,   out: 20,  cacheRead: 0.20, cacheWrite: 5 },
  "claude-sonnet-5-6": { in: 2,   out: 10,  cacheRead: 0.10, cacheWrite: 2.5 },
  "claude-sonnet-5-5": { in: 2,   out: 10,  cacheRead: 0.10, cacheWrite: 2.5 },
  "claude-haiku-5-5":  { in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },   // prompts up to 100K tokens
  // Google Gemini list prices (USD per million tokens, price lists of mid-December 2026; cached input estimated at 10%)
  "gemini-4-carbon": { in: 4, out: 20, cacheRead: 0.4, cacheWrite: 0 },
  "gemini-4-neon": { in: 3, out: 15, cacheRead: 0.3, cacheWrite: 0 },
  "gemini-4-hydrogen": { in: 1.5, out: 7.5, cacheRead: 0.15, cacheWrite: 0 },
  "gemini-3.8-flash": { in: 0.75, out: 3.75, cacheRead: 0.075, cacheWrite: 0 },
  "gemini-3.5-flash-lite": { in: 0.3, out: 2.5, cacheRead: 0.03, cacheWrite: 0 },
  "gemini-3.1-pro-preview": { in: 2, out: 12, cacheRead: 0.2, cacheWrite: 0 },
  "gemini-2.5-flash": { in: 0.3, out: 2.5, cacheRead: 0.03, cacheWrite: 0 },
  "gemini-2.5-flash-lite": { in: 0.1, out: 0.4, cacheRead: 0.01, cacheWrite: 0 },
};
let prices = DEFAULT_PRICES;
try { if (process.env.ROLEPLAY_PRICES) prices = { ...DEFAULT_PRICES, ...JSON.parse(process.env.ROLEPLAY_PRICES) }; }
catch { console.warn("ROLEPLAY_PRICES is not valid JSON; using the built-in prices."); }

// The longest known model id that the (possibly dated or prefixed) model name contains; Sonnet for an unknown
// Claude model. Another provider's model with no price is logged at $0 (with a warning once), not at Claude's price:
// add it to ROLEPLAY_PRICES to get its real cost.
const FREE = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
const warned = new Set();
function priceFor(model) {
  const m = String(model || "");
  const key = Object.keys(prices).filter((k) => m.includes(k)).sort((a, b) => b.length - a.length)[0];
  if (key) return prices[key];
  if (!m || /claude/i.test(m)) return prices["claude-sonnet-5-5"];
  if (!warned.has(m)) { warned.add(m); console.warn(`No price for model "${m}": its cost is logged as $0. Add it to ROLEPLAY_PRICES.`); }
  return FREE;
}

// calls: [{ model, usage }] → token totals and the estimated cost in US dollars
export function costOf(calls) {
  const t = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0 };
  for (const c of calls || []) {
    const u = c.usage || {}, p = priceFor(c.model);
    const inp = u.input_tokens || 0, out = u.output_tokens || 0, cr = u.cache_read_input_tokens || 0, cw = u.cache_creation_input_tokens || 0;
    t.input_tokens += inp; t.output_tokens += out; t.cache_read_tokens += cr; t.cache_write_tokens += cw;
    t.cost_usd += (inp * p.in + out * p.out + cr * p.cacheRead + cw * p.cacheWrite) / 1e6;
  }
  t.cost_usd = Math.round(t.cost_usd * 1e6) / 1e6;
  return t;
}

// Columns for INSERT INTO roleplay_turns (...) from one logged step
export function logColumns({ calls, latencyMs, agentText = null, model = null, criticModel = null }) {
  const c = costOf(calls);
  return {
    agent_text: agentText, model: model || calls?.[0]?.model || null, critic_model: criticModel,
    input_tokens: c.input_tokens, output_tokens: c.output_tokens, cache_read_tokens: c.cache_read_tokens, cache_write_tokens: c.cache_write_tokens,
    cost_usd: c.cost_usd, latency_ms: Math.round(latencyMs ?? 0),
  };
}

// ------------------------------------------------------------- export for the owner
// One row per logged step. Learners appear only as a short pseudonymous id (no email or name).

const learnerRef = (userId) => crypto.createHash("sha256").update(String(userId)).digest("hex").slice(0, 10);
export const EXPORT_COLUMNS = ["id", "created_at", "learner", "session_id", "scenario_id", "learner_level", "kind", "learner_text", "agent_text",
  "grammatical", "socially_appropriate", "severity", "nunchi", "issue_types", "natural_alternative", "note", "flags",
  "model", "critic_model", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "cost_usd", "latency_ms",
  "feedback", "feedback_comment", "paid_with", "round"];

export async function exportRows({ days = null } = {}) {
  const { rows } = await pool.query(`SELECT t.*, s.scenario_id, s.learner_level FROM roleplay_turns t JOIN roleplay_sessions s ON s.id = t.session_id
    WHERE ($1::int IS NULL OR t.created_at > now() - make_interval(days => $1::int)) ORDER BY t.id`, [days]);
  return rows.map((t) => ({
    id: Number(t.id), created_at: t.created_at.toISOString(), learner: learnerRef(t.user_id), session_id: t.session_id, scenario_id: t.scenario_id,
    learner_level: t.learner_level, kind: t.kind, learner_text: t.learner_text, agent_text: t.agent_text,
    grammatical: t.note?.grammatical ?? null, socially_appropriate: t.note?.socially_appropriate ?? null, severity: t.note?.severity ?? null,
    nunchi: t.note?.nunchi ?? null, issue_types: t.issue_types, natural_alternative: t.note?.natural_alternative || null, note: t.note, flags: t.flags,
    model: t.model, critic_model: t.critic_model, input_tokens: t.input_tokens, output_tokens: t.output_tokens,
    cache_read_tokens: t.cache_read_tokens, cache_write_tokens: t.cache_write_tokens, cost_usd: Number(t.cost_usd), latency_ms: t.latency_ms,
    feedback: t.feedback, feedback_comment: t.feedback_comment, paid_with: t.paid_with, round: t.round,
  }));
}

const csvCell = (v) => {
  if (v === null || v === undefined) return "";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows) => "﻿" + [EXPORT_COLUMNS.join(","), ...rows.map((r) => EXPORT_COLUMNS.map((c) => csvCell(r[c])).join(","))].join("\r\n") + "\r\n";

// Headline numbers for the beta: learners, messages, cost, speed, 👍/👎
export async function betaStats({ days = null } = {}) {
  const { rows: [s] } = await pool.query(`SELECT count(DISTINCT user_id)::int AS learners, count(DISTINCT session_id)::int AS conversations,
      count(*) FILTER (WHERE kind = 'turn')::int AS messages, count(*) FILTER (WHERE kind = 'hint')::int AS hints, count(*) FILTER (WHERE kind = 'finish')::int AS wrapups,
      coalesce(sum(cost_usd), 0)::float AS cost_usd, coalesce(sum(input_tokens + cache_read_tokens + cache_write_tokens), 0)::bigint AS input_tokens,
      coalesce(sum(output_tokens), 0)::bigint AS output_tokens,
      (avg(cost_usd) FILTER (WHERE kind = 'turn' AND model IS NOT NULL))::float AS cost_per_message,
      (percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE kind = 'turn'))::int AS latency_p50,
      (percentile_cont(0.9) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE kind = 'turn'))::int AS latency_p90,
      count(*) FILTER (WHERE feedback = 1)::int AS thumbs_up, count(*) FILTER (WHERE feedback = -1)::int AS thumbs_down,
      count(*) FILTER (WHERE kind = 'turn' AND critic_model IS NULL AND model IS NOT NULL)::int AS coach_failures
    FROM roleplay_turns WHERE ($1::int IS NULL OR created_at > now() - make_interval(days => $1::int))`, [days]);
  return s;
}
