// /admin/usage: the owner's dashboard. Tokens, cost and latency of every Claude call (Explain my mistake and each
// step of a role-play message), per day and per feature, plus sign-ups and learner activity. CSV downloads for
// research. Only the owner can open it: accounts in FREE_EMAILS or ADMIN_EMAIL.
import express from "express";
import { pool } from "../db/pool.js";
import { isOwner, ownerEmails } from "./auth.js";
import { learnerRef } from "./roleplay/telemetry.js";
import { ENOUGH, evaluate } from "./skills/evaluate.js";

export const dashboardRouter = express.Router();
dashboardRouter.use((req, res, next) => {
  res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" });
  if (!req.user) return res.redirect(302, `/account.html?next=${encodeURIComponent(req.originalUrl)}`);
  if (!isOwner(req.user)) {
    // Say which account is signed in, so the owner can see why (wrong account, or the email isn't in Render's settings).
    const n = ownerEmails().length;
    return res.status(403).type("html").send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Owner only</title><body style="font-family:system-ui,sans-serif;background:#F6F0E6;color:#2B2118;padding:24px"><main style="max-width:560px;margin:auto;background:#FFFAF2;border:1px solid #E3D6C3;border-radius:12px;padding:24px">
<h1 style="font-size:22px;margin-top:0">This page is for the app's owner</h1>
<p>You're signed in as <b>${esc(req.user.email)}</b>, which isn't an owner account.</p>
<p style="color:#6B5D4F;font-size:14px">${n ? `The server has ${n} owner email${n === 1 ? "" : "s"} set.` : "The server has no owner email set."}
If this is your app: on Render, open Environment and put exactly <b>${esc(req.user.email)}</b> in <code>FREE_EMAILS</code> (or <code>ADMIN_EMAIL</code>), save, wait for the restart, then reload this page.
Or <a href="/account.html">sign in</a> with the account you registered with that email.</p></main></body>`);
  }
  next();
});

const TZ = () => process.env.ADMIN_TIMEZONE || "Asia/Karachi";
const daysOf = (q) => { const d = Number(q.days); return [1, 7, 30, 90, 365].includes(d) ? d : 30; };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const n = (v) => Number(v || 0).toLocaleString("en-US");
const usd = (v) => { const x = Number(v || 0); return x === 0 ? "$0" : x < 0.01 ? `$${x.toFixed(4)}` : `$${x.toFixed(2)}`; };
const ms = (v) => (v == null ? "–" : Number(v) >= 1000 ? `${(Number(v) / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
const when = (d) => (d ? new Date(d).toLocaleString("en-GB", { timeZone: TZ(), dateStyle: "medium", timeStyle: "short" }) : "–");

async function load(days) {
  const tz = TZ();
  const q = (sql, params = []) => pool.query(sql, params).then((r) => r.rows);
  const [[tot], perDay, byFeature, [rp], [ex], recent, signups, [acct]] = await Promise.all([
    q(`SELECT count(*)::int AS calls, count(*) FILTER (WHERE NOT ok)::int AS errors, count(DISTINCT user_id)::int AS users,
        coalesce(sum(input_tokens + cache_read_tokens + cache_write_tokens), 0)::bigint AS tin, coalesce(sum(output_tokens), 0)::bigint AS tout,
        coalesce(sum(cost_usd), 0)::float AS cost, (percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms))::int AS p50,
        (percentile_cont(0.9) WITHIN GROUP (ORDER BY latency_ms))::int AS p90
      FROM ai_calls WHERE created_at > now() - make_interval(days => $1)`, [days]),
    q(`WITH d AS (SELECT generate_series(date_trunc('day', now() AT TIME ZONE $2) - make_interval(days => $1 - 1), date_trunc('day', now() AT TIME ZONE $2), interval '1 day')::date AS day),
        a AS (SELECT (created_at AT TIME ZONE $2)::date AS day, count(*)::int AS calls, count(*) FILTER (WHERE NOT ok)::int AS errors,
                sum(input_tokens + cache_read_tokens + cache_write_tokens)::bigint AS tin, sum(output_tokens)::bigint AS tout, sum(cost_usd)::float AS cost,
                avg(latency_ms)::int AS avg_ms, (percentile_cont(0.9) WITHIN GROUP (ORDER BY latency_ms))::int AS p90
              FROM ai_calls WHERE created_at > now() - make_interval(days => $1 + 1) GROUP BY 1),
        s AS (SELECT (created_at AT TIME ZONE $2)::date AS day, count(*)::int AS signups FROM users GROUP BY 1),
        l AS (SELECT (created_at AT TIME ZONE $2)::date AS day, count(DISTINCT user_id)::int AS active FROM activity_log
              WHERE created_at > now() - make_interval(days => $1 + 1) GROUP BY 1)
      SELECT d.day, coalesce(s.signups, 0) AS signups, coalesce(l.active, 0) AS active, coalesce(a.calls, 0) AS calls, coalesce(a.errors, 0) AS errors,
        coalesce(a.tin, 0) AS tin, coalesce(a.tout, 0) AS tout, coalesce(a.cost, 0) AS cost, a.avg_ms, a.p90
      FROM d LEFT JOIN a USING (day) LEFT JOIN s USING (day) LEFT JOIN l USING (day) ORDER BY d.day DESC`, [days, tz]),
    q(`SELECT feature, coalesce(model, '?') AS model, count(*)::int AS calls, count(*) FILTER (WHERE NOT ok)::int AS errors,
        avg(input_tokens + cache_read_tokens + cache_write_tokens)::int AS avg_in, avg(output_tokens)::int AS avg_out,
        sum(cost_usd)::float AS cost, avg(cost_usd)::float AS avg_cost,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms))::int AS p50, (percentile_cont(0.9) WITHIN GROUP (ORDER BY latency_ms))::int AS p90
      FROM ai_calls WHERE created_at > now() - make_interval(days => $1) GROUP BY 1, 2 ORDER BY cost DESC NULLS LAST`, [days]),
    // a learner message is 2-3 Claude calls: what one message costs and how long the learner waits for it
    q(`SELECT count(*) FILTER (WHERE kind = 'turn')::int AS messages, count(DISTINCT session_id)::int AS conversations, count(DISTINCT user_id)::int AS learners,
        (avg(cost_usd) FILTER (WHERE kind = 'turn' AND model IS NOT NULL))::float AS cost_per_msg,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE kind = 'turn'))::int AS p50,
        (percentile_cont(0.9) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE kind = 'turn'))::int AS p90,
        count(*) FILTER (WHERE feedback = 1)::int AS up, count(*) FILTER (WHERE feedback = -1)::int AS down
      FROM roleplay_turns WHERE created_at > now() - make_interval(days => $1)`, [days]),
    q(`SELECT count(*)::int AS requests, count(*) FILTER (WHERE detail->>'cached' = 'true')::int AS cached,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms))::int AS p50, (percentile_cont(0.9) WITHIN GROUP (ORDER BY latency_ms))::int AS p90
      FROM activity_log WHERE path = '/api/explain' AND status = 200 AND created_at > now() - make_interval(days => $1)`, [days]),
    q(`SELECT c.*, u.email FROM ai_calls c LEFT JOIN users u ON u.id = c.user_id ORDER BY c.id DESC LIMIT 50`),
    q(`SELECT u.email, u.name, u.created_at, u.signup_country,
        (SELECT max(created_at) FROM activity_log a WHERE a.user_id = u.id) AS last_active,
        (SELECT count(*) FROM activity_log a WHERE a.user_id = u.id)::int AS actions,
        (SELECT count(*) FROM roleplay_turns t WHERE t.user_id = u.id AND t.kind = 'turn')::int AS rp_msgs,
        (SELECT count(*) FROM question_attempts qa JOIN learners l ON l.id = qa.learner_id WHERE l.user_id = u.id)::int AS answers,
        (SELECT coalesce(sum(cost_usd), 0) FROM ai_calls c WHERE c.user_id = u.id)::float AS cost
      FROM users u ORDER BY u.created_at DESC LIMIT 200`),
    q(`SELECT count(*)::int AS total, count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS new7,
        (SELECT count(DISTINCT user_id) FROM activity_log WHERE created_at > now() - interval '7 days')::int AS active7
      FROM users`),
  ]);
  return { tot, perDay, byFeature, rp, ex, recent, signups, acct };
}

const tile = (label, value, sub = "") => `<div class="tile"><div class="l">${esc(label)}</div><div class="v">${value}</div>${sub ? `<div class="s">${sub}</div>` : ""}</div>`;
const bar = (v, max) => `<span class="bar" style="width:${max > 0 ? Math.max(1, Math.round((v / max) * 100)) : 0}%"></span>`;

const head = (title) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${title} · 한자하자</title><link rel="icon" href="/favicon.svg">
<style>
:root{--paper:#F6F0E6;--card:#FFFAF2;--line:#E3D6C3;--ink:#2B2118;--soft:#6B5D4F;--red:#C8343B;--pine:#2F7D4F;--gold:#B0862B}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.45 "Noto Sans KR",system-ui,sans-serif}
main{max-width:1180px;margin:0 auto;padding:24px 18px 60px}h1{margin:0 0 4px;font-size:26px}h2{font-size:18px;margin:30px 0 10px}
.top{display:flex;flex-wrap:wrap;gap:12px;align-items:end;justify-content:space-between}.muted{color:var(--soft)}
.pick a{display:inline-block;padding:6px 12px;border:1px solid var(--line);border-radius:999px;margin:0 4px 4px 0;color:var(--ink);text-decoration:none;background:var(--card)}
.pick a[aria-current]{background:var(--ink);color:#fff;border-color:var(--ink)}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px;margin-top:16px}
.tile{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px}.tile .l{font-size:13px;color:var(--soft)}.tile .v{font-size:24px;font-weight:700;font-variant-numeric:tabular-nums}.tile .s{font-size:12.5px;color:var(--soft)}
.wrap{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:12px}
table{border-collapse:collapse;width:100%;font-size:13.5px}th,td{padding:7px 10px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
th{background:#F1E8DA;font-weight:600;position:sticky;top:0}th:first-child,td:first-child,td.t{text-align:left}tr:last-child td{border-bottom:0}
td.b{width:140px;text-align:left}.bar{display:inline-block;height:9px;border-radius:5px;background:var(--gold);vertical-align:middle}.bar.c{background:#7A93B8}
.bad{color:var(--red);font-weight:600}.ok{color:var(--pine)}.dl a{margin-right:14px;color:#7A4B1D}
</style></head><body><main>`;

function page(d, days) {
  const { tot, perDay, byFeature, rp, ex, recent, signups, acct } = d;
  const maxCost = Math.max(0, ...perDay.map((r) => Number(r.cost)));
  const maxCalls = Math.max(0, ...perDay.map((r) => r.calls));
  const pick = [1, 7, 30, 90, 365].map((x) => `<a href="?days=${x}" ${x === days ? 'aria-current="page"' : ""}>${x === 1 ? "24 h" : x === 365 ? "1 year" : `${x} days`}</a>`).join("");
  return `${head("Usage")}
<div class="top"><div><h1>Usage and cost</h1><div class="muted">Claude calls, sign-ups and learner activity. Times in ${esc(TZ())}. Costs are estimates from list prices. <a href="/admin/usage/skills">How well the learner model predicts</a></div></div>
<nav class="pick">${pick}</nav></div>

<div class="tiles">
${tile("Accounts", n(acct.total), `${n(acct.new7)} new and ${n(acct.active7)} active in 7 days`)}
${tile("Claude calls", n(tot.calls), tot.errors ? `<span class="bad">${n(tot.errors)} failed</span>` : "none failed")}
${tile("Cost", usd(tot.cost), tot.calls ? `${usd(tot.cost / tot.calls)} per call` : "")}
${tile("Tokens in / out", `${n(tot.tin)}<span class="muted" style="font-size:15px"> / ${n(tot.tout)}</span>`, `${n(tot.users)} learners used AI`)}
${tile("Latency per call", ms(tot.p50), `median · 90% under ${ms(tot.p90)}`)}
${tile("Role-play messages", n(rp.messages), `${rp.cost_per_msg != null ? `${usd(rp.cost_per_msg)} each · ` : ""}wait ${ms(rp.p50)} (p90 ${ms(rp.p90)})`)}
${tile("Explanations", n(ex.requests), ex.requests ? `${Math.round((ex.cached / ex.requests) * 100)}% from cache · wait ${ms(ex.p50)}` : "")}
${tile("Coach notes rated", `👍 ${n(rp.up)} · 👎 ${n(rp.down)}`, `${n(rp.conversations)} conversations by ${n(rp.learners)} learners`)}
</div>

<h2>Per day</h2>
<div class="wrap"><table><thead><tr><th>Day</th><th>Sign-ups</th><th>Active learners</th><th>Claude calls</th><th></th><th>Failed</th><th>Tokens in</th><th>Tokens out</th><th>Cost</th><th></th><th>Avg latency</th><th>p90</th></tr></thead><tbody>
${perDay.map((r) => `<tr><td>${esc(new Date(r.day).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }))}</td><td>${n(r.signups)}</td><td>${n(r.active)}</td><td>${n(r.calls)}</td><td class="b">${bar(r.calls, maxCalls).replace('class="bar"', 'class="bar c"')}</td>
<td class="${r.errors ? "bad" : ""}">${n(r.errors)}</td><td>${n(r.tin)}</td><td>${n(r.tout)}</td><td>${usd(r.cost)}</td><td class="b">${bar(Number(r.cost), maxCost)}</td><td>${ms(r.avg_ms)}</td><td>${ms(r.p90)}</td></tr>`).join("")}
</tbody></table></div>

<h2>Per feature and model</h2>
<div class="wrap"><table><thead><tr><th>Feature</th><th>Model</th><th>Calls</th><th>Failed</th><th>Avg tokens in</th><th>Avg tokens out</th><th>Avg cost</th><th>Total cost</th><th>Median latency</th><th>p90</th></tr></thead><tbody>
${byFeature.length ? byFeature.map((r) => `<tr><td>${esc(r.feature)}</td><td class="t">${esc(r.model)}</td><td>${n(r.calls)}</td><td class="${r.errors ? "bad" : ""}">${n(r.errors)}</td><td>${n(r.avg_in)}</td><td>${n(r.avg_out)}</td><td>${usd(r.avg_cost)}</td><td>${usd(r.cost)}</td><td>${ms(r.p50)}</td><td>${ms(r.p90)}</td></tr>`).join("")
  : '<tr><td colspan="10" class="t muted">No Claude calls in this period.</td></tr>'}
</tbody></table></div>

<h2>Latest 50 Claude calls</h2>
<div class="wrap"><table><thead><tr><th>Time</th><th>Learner</th><th>Feature</th><th>Model</th><th>Tokens in</th><th>Tokens out</th><th>Cost</th><th>Latency</th><th>Result</th></tr></thead><tbody>
${recent.length ? recent.map((r) => `<tr><td>${esc(when(r.created_at))}</td><td class="t">${esc(r.email || "–")}</td><td class="t">${esc(r.feature)}</td><td class="t">${esc(r.model || "–")}</td>
<td>${n(r.input_tokens + r.cache_read_tokens + r.cache_write_tokens)}</td><td>${n(r.output_tokens)}</td><td>${usd(r.cost_usd)}</td><td>${ms(r.latency_ms)}</td>
<td class="t ${r.ok ? "ok" : "bad"}" title="${esc(r.error || "")}">${r.ok ? "ok" : esc(String(r.error || "failed").slice(0, 60))}</td></tr>`).join("")
  : '<tr><td colspan="9" class="t muted">No Claude calls yet.</td></tr>'}
</tbody></table></div>

<h2>Accounts (newest 200)</h2>
<div class="wrap"><table><thead><tr><th>Signed up</th><th>Email</th><th>Name</th><th>Country</th><th>Last active</th><th>Actions</th><th>Answers</th><th>Role-play messages</th><th>AI cost</th></tr></thead><tbody>
${signups.length ? signups.map((u) => `<tr><td>${esc(when(u.created_at))}</td><td class="t">${esc(u.email)}</td><td class="t">${esc(u.name || "")}</td><td class="t">${esc(u.signup_country || "")}</td>
<td>${esc(when(u.last_active))}</td><td>${n(u.actions)}</td><td>${n(u.answers)}</td><td>${n(u.rp_msgs)}</td><td>${usd(u.cost)}</td></tr>`).join("")
  : '<tr><td colspan="9" class="t muted">No accounts yet.</td></tr>'}
</tbody></table></div>

<h2>Download (CSV, last ${days === 1 ? "24 hours" : `${days} days`})</h2>
<p class="dl"><a href="/admin/usage/export/ai_calls.csv?days=${days}">Claude calls</a><a href="/admin/usage/export/activity.csv?days=${days}">Learner activity</a><a href="/admin/usage/export/plans.csv?days=${days}">Weekly plans</a><a href="/admin/usage/export/evidence.csv?days=${days}">Learner model evidence</a><a href="/admin/usage/export/accounts.csv">Accounts</a><a href="/admin/usage/export/deleted_totals.csv">Totals from deleted accounts</a><a href="/admin/usage/export/chats.csv?days=${days}"><b>Role-play chats</b> (messages, replies and coach notes of learners who allowed research, without names)</a></p>
</main></body></html>`;
}

dashboardRouter.get("/", async (req, res, next) => {
  try { const days = daysOf(req.query); res.type("html").send(page(await load(days), days)); }
  catch (e) { next(e); }
});

// ------------------------------------------------------------------ learner model
const pc = (v) => (v == null ? "–" : `${Math.round(v * 100)}%`), er = (v) => (v == null ? "–" : v.toFixed(3));
function skillsPage(e) {
  const a = e.all, better = a.brier != null && a.brier < a.baseline;
  const verdict = a.judged < ENOUGH ? `Only ${n(a.judged)} answers so far could be predicted. From about ${ENOUGH} the numbers start to mean something.`
    : better ? "The model predicts answers better than each learner's own average does." : "Each learner's own average still predicts as well or better, so the weights or the half-life need tuning.";
  return `${head("Learner model")}
<div class="top"><div><h1>Learner model</h1><div class="muted"><a href="/admin/usage">Usage and cost</a> · Every answer is played back in order: the model gives its score first, then sees what happened.</div></div></div>
<p><b>${esc(verdict)}</b></p>
<div class="tiles">
${tile("Evidence", n(e.evidence), `from ${n(e.learners)} learner${e.learners === 1 ? "" : "s"}`)}
${tile("Answers predicted", n(a.judged), `${n(a.answers - a.judged)} more were the first on a skill`)}
${tile("Model's error", er(a.brier), "mean squared error, lower is better")}
${tile("Learner's average", er(a.baseline), "the error of the simplest rival")}
</div>
<h2>When the model says 80%, are they right 80% of the time?</h2>
<div class="wrap"><table><thead><tr><th>Model's score</th><th>Average score</th><th>Were right</th><th></th><th>Answers</th></tr></thead><tbody>
${a.bins.length ? a.bins.map((b) => `<tr><td>${b.from} to ${b.from + 10}%</td><td>${pc(b.predicted)}</td><td>${pc(b.right)}</td><td class="b">${bar(b.right, 1)}</td><td>${n(b.n)}</td></tr>`).join("") : '<tr><td colspan="5" class="t muted">Nothing to compare yet.</td></tr>'}
</tbody></table></div>
<h2>Per exercise</h2>
<div class="wrap"><table><thead><tr><th>Exercise</th><th>Answers predicted</th><th>Were right</th><th>Model's error</th><th>Learner's average</th></tr></thead><tbody>
${e.sources.map((s) => `<tr><td>${esc(s.source)}</td><td>${n(s.judged)}</td><td>${pc(s.right)}</td><td class="${s.brier != null && s.brier < s.baseline ? "ok" : ""}">${er(s.brier)}</td><td>${er(s.baseline)}</td></tr>`).join("")}
</tbody></table></div>
<h2>Other half-lives</h2>
<p class="muted">How fast old answers stop counting. If another one stays clearly better with more answers, change HALF_LIFE_DAYS in server/skills/model.js; the scores rebuild at the next start.</p>
<div class="wrap"><table><thead><tr><th>Half-life</th><th>Model's error</th><th></th></tr></thead><tbody>
${e.halfLives.map((h) => `<tr><td>${h.days === Infinity ? "no fading" : `${h.days} days`}</td><td>${er(h.brier)}</td><td class="t">${h.current ? "in use" : ""}</td></tr>`).join("")}
</tbody></table></div></main></body></html>`;
}
dashboardRouter.get("/skills", async (req, res, next) => {
  try { res.type("html").send(skillsPage(await evaluate())); } catch (e) { next(e); }
});

// ------------------------------------------------------------------ CSV
const cell = (v) => {
  if (v === null || v === undefined) return "";
  const s = v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows) => {
  if (!rows.length) return "﻿\r\n";
  const cols = Object.keys(rows[0]);
  return "﻿" + [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\r\n") + "\r\n";
};
// A short code in place of the account id, in every file that can hold what someone wrote in a conversation
const coded = ({ rows }) => ({ rows: rows.map((r) => ({ ...r, learner: r.learner && learnerRef(r.learner) })) });
const EXPORTS = {
  ai_calls: (days) => pool.query(`SELECT c.id, c.created_at, u.email, c.feature, c.model, c.ok, c.error, c.input_tokens, c.output_tokens,
      c.cache_read_tokens, c.cache_write_tokens, c.cost_usd, c.latency_ms FROM ai_calls c LEFT JOIN users u ON u.id = c.user_id
    WHERE c.created_at > now() - make_interval(days => $1) ORDER BY c.id`, [days]),
  activity: (days) => pool.query(`SELECT a.id, a.created_at, u.email, a.kind, a.method, a.path, a.status, a.latency_ms,
      -- rows from before 2027 also held what learners typed in conversations
      CASE WHEN a.path ~ '^/api/(roleplay|scenes)' THEN a.detail - '{text,wish,comment}'::text[] ELSE a.detail END AS detail
    FROM activity_log a LEFT JOIN users u ON u.id = a.user_id WHERE a.created_at > now() - make_interval(days => $1) ORDER BY a.id`, [days]),
  // every role-play message of the learners who ticked "use my conversations for research": their line, the character's
  // reply and the coach's note. A short code stands for the learner, never an email or name.
  chats: (days) => pool.query(`SELECT t.id, t.created_at, t.user_id AS learner, t.session_id, s.scenario_id, s.learner_level, t.kind, t.learner_text, t.agent_text,
      t.note->>'severity' AS severity, t.note->>'natural_alternative' AS natural_alternative, t.issue_types, t.note, t.feedback, t.feedback_comment, t.paid_with,
      t.model, t.cost_usd, t.latency_ms, t.round
    FROM roleplay_turns t JOIN roleplay_sessions s ON s.id = t.session_id JOIN users u ON u.id = t.user_id AND u.research_consent
    WHERE t.created_at > now() - make_interval(days => $1) ORDER BY t.session_id, t.id`, [days]).then(coded),
  // every run of the weekly planner: the tools it called, what it cost, and the week's goal and result. The steps can quote
  // a learner's role-play lines, so they too are only there for learners who ticked the research box, under the same code.
  plans: (days) => pool.query(`SELECT r.id, r.created_at, u.id AS learner, r.kind, p.week_no, r.planner, r.model, r.error, CASE WHEN u.research_consent THEN r.steps END AS steps, p.goal, p.result, p.budget_min,
      r.input_tokens, r.output_tokens, r.cost_usd, r.latency_ms FROM plan_runs r JOIN learners l ON l.id = r.learner_id LEFT JOIN users u ON u.id = l.user_id
      LEFT JOIN learning_plans p ON p.id = r.plan_id WHERE r.created_at > now() - make_interval(days => $1) ORDER BY r.id`, [days]).then(coded),
  // every piece of evidence in the learner model, with what it predicted beforehand
  evidence: (days) => pool.query(`SELECT e.id, e.created_at, u.email, e.source, e.item, e.skill_type, e.skill_key, e.outcome, e.weight, e.direct, e.repeat, e.predicted, e.prior_evidence
    FROM learner_evidence e JOIN learners l ON l.id = e.learner_id LEFT JOIN users u ON u.id = l.user_id WHERE e.created_at > now() - make_interval(days => $1) ORDER BY e.id`, [days]),
  deleted_totals: () => pool.query("SELECT kind, key, n FROM deleted_totals ORDER BY kind, n DESC, key"),
  accounts: () => pool.query(`SELECT email, name, created_at, signup_country, signup_lang, signup_agent, paid_at FROM users ORDER BY created_at`),
};
dashboardRouter.get("/export/:name.csv", async (req, res, next) => {
  const fn = EXPORTS[req.params.name];
  if (!fn) return res.status(404).end();
  try {
    const { rows } = await fn(daysOf(req.query));
    res.set("Content-Disposition", `attachment; filename="hanja-haja-${req.params.name}-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.type("text/csv; charset=utf-8").send(csv(rows));
  } catch (e) { next(e); }
});
