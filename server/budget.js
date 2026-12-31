// The app-wide daily cap on Claude spending. Every Claude call goes through callClaude (claude.js), which asks here first.
// Costs are estimates from list prices (roleplay/telemetry.js), so also set a spend limit in the Claude Console.
// AI_DAILY_BUDGET_USD: dollars per day (UTC), default 5; "off" removes the cap. When it is reached, AI features say so and
// come back the next day, the weekly plan uses its rules, and the owner gets one email.
import { pool } from "../db/pool.js";
import { notifyOwner, mailEnabled } from "./mail.js";
import { costOf } from "./roleplay/telemetry.js";

const DEFAULT = 5;
export function readBudget(v) {
  const s = String(v ?? "").trim();
  if (/^(off|none|no|false)$/i.test(s)) return null;
  const n = Number(s.replace(/^\$/, ""));
  if (s && !(n >= 0)) console.warn(`AI_DAILY_BUDGET_USD "${s}" is not a number; using $${DEFAULT}.`);
  return s && n >= 0 ? n : DEFAULT;
}
export const DAILY_BUDGET = readBudget(process.env.AI_DAILY_BUDGET_USD);

const TODAY = "(now() AT TIME ZONE 'UTC')::date";
const PER_CALL = 0.03;      // held for each call still running, so many at once can't run far past the cap
let running = 0;

export class BudgetReached extends Error {
  constructor() { super("The AI features have reached today's limit for the whole app. They come back tomorrow."); this.expose = true; this.status = 503; }
}

// Before a call: throws BudgetReached, or returns the function to call when it ends, with { model, usage } or null if it failed.
export async function startCall() {
  if (DAILY_BUDGET !== null) {
    const held = running++ * PER_CALL;                       // counted before the query, so calls that start together see each other
    try {
      const { rows: [r] } = await pool.query(`SELECT cost_usd::float AS cost FROM ai_spend WHERE day = ${TODAY}`);
      const cost = r?.cost || 0;
      if (cost >= DAILY_BUDGET) { tellOwner(cost); throw new BudgetReached(); }
      if (cost + held >= DAILY_BUDGET) throw new BudgetReached();
    } catch (e) { running--; throw e; }
  } else running++;
  return async (spent) => {
    try {
      if (spent) await pool.query(`INSERT INTO ai_spend AS s (day, cost_usd, calls) VALUES (${TODAY}, $1, 1)
        ON CONFLICT (day) DO UPDATE SET cost_usd = s.cost_usd + EXCLUDED.cost_usd, calls = s.calls + 1`, [costOf([spent]).cost_usd]);
    } catch (e) { console.error("AI spend not recorded:", e.message); }
    finally { running--; }
  };
}

async function tellOwner(cost) {
  try {
    const { rowCount } = await pool.query(`UPDATE ai_spend SET told = true WHERE day = ${TODAY} AND NOT told`);
    if (!rowCount) return;
    const text = `The app has spent about $${cost.toFixed(2)} on Claude today, which reaches the cap of $${DAILY_BUDGET}. AI features are paused until midnight UTC. To change the cap, set AI_DAILY_BUDGET_USD on Render. See /admin/usage for what used it.`;
    console.warn(text);
    if (mailEnabled()) notifyOwner("AI spending cap reached for today", `<p>${text}</p>`, text);
  } catch (e) { console.error("AI cap notice:", e.message); }
}
