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

const usedThisMonth = async (userId, db = pool) => (await db.query(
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

// Before a message or hint: takes one place in the month's allowance, or throws LimitReached.
// → { paidWith, release }. paidWith ('owner' or 'free') is saved in roleplay_turns.paid_with. Call release() once the
// message is saved or has failed. Messages still being answered hold their place (message_holds), and the lock makes
// requests from one account queue here, so sending many at once can't pass the limit.
export async function charge(user) {
  if (isOwner(user)) return { paidWith: "owner", release: async () => {} };
  const db = await pool.connect();
  let hold;
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('messages:' || $1::text, 0))", [user.id]);
    const { rows: [{ n }] } = await db.query("SELECT count(*)::int AS n FROM message_holds WHERE user_id = $1 AND created_at > now() - interval '15 minutes'", [user.id]);
    if (n + (await usedThisMonth(user.id, db)) >= MONTHLY_MESSAGES) throw new LimitReached(limitMessage());
    ({ rows: [hold] } = await db.query("INSERT INTO message_holds (user_id) VALUES ($1) RETURNING id", [user.id]));
    await db.query("COMMIT");
  } catch (e) { await db.query("ROLLBACK").catch(() => {}); throw e; }
  finally { db.release(); }
  return { paidWith: "free", release: () => pool.query("DELETE FROM message_holds WHERE id = $1", [hold.id]).catch((e) => console.error("message hold:", e.message)) };
}

export async function canUse(user) {
  if (isOwner(user)) return true;
  return (await usedThisMonth(user.id)) < MONTHLY_MESSAGES;
}
