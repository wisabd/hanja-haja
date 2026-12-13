// Role-play allowance. The whole app is free with an account; role-play is the one feature with a per-use
// cost (2–3 Claude calls per message), so each account gets ROLEPLAY_MONTHLY_MESSAGES messages (default 30)
// per calendar month (UTC), in any scenario. "Help me say it" counts as a message; starting a conversation
// and the wrap-up are free. The owner (accounts in FREE_EMAILS or ADMIN_EMAIL) has no limit.
import { pool } from "../../db/pool.js";
import { isOwner } from "../auth.js";

const configured = Number(process.env.ROLEPLAY_MONTHLY_MESSAGES);
export const MONTHLY_MESSAGES = configured > 0 ? Math.floor(configured) : 30;

// First moment of next calendar month, UTC: when the allowance resets
const nextMonth = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)); };

const usedThisMonth = async (userId) => (await pool.query(
  `SELECT count(*)::int AS n FROM roleplay_turns
   WHERE user_id = $1 AND kind IN ('turn','hint') AND created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
  [userId])).rows[0].n;

// What the role-play page shows: { owner, limit, used, left, resetsAt }
export async function planFor(user) {
  if (isOwner(user)) return { owner: true, limit: null, used: null, left: null, resetsAt: null };
  const used = await usedThisMonth(user.id);
  return { owner: false, limit: MONTHLY_MESSAGES, used, left: Math.max(0, MONTHLY_MESSAGES - used), resetsAt: nextMonth().toISOString() };
}

export class LimitReached extends Error {}

export const limitMessage = () => {
  const d = nextMonth().toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  return `You've used this month's ${MONTHLY_MESSAGES} role-play messages. They come back on ${d}.`;
};

// Before a message or hint: throws LimitReached when the month's allowance is used up.
// Returns how the message is counted ('owner' or 'free'), saved in roleplay_turns.paid_with.
export async function charge(user) {
  if (isOwner(user)) return "owner";
  if ((await usedThisMonth(user.id)) >= MONTHLY_MESSAGES) throw new LimitReached(limitMessage());
  return "free";
}

export async function canUse(user) {
  if (isOwner(user)) return true;
  return (await usedThisMonth(user.id)) < MONTHLY_MESSAGES;
}
