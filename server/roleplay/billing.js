// Role-play is premium, pay as you use:
// - one free scenario (ROLEPLAY_FREE_SCENARIO, default "Opening a bank account") with ROLEPLAY_FREE_MESSAGES
//   messages per account (default 5);
// - every other message uses a prepaid credit. Learners buy packs of ROLEPLAY_PACK_MESSAGES (default 100) by
//   Ko-fi, Toss or Raast, press "I've sent it", and the owner approves from the email (or the admin command);
// - accounts in FREE_EMAILS (the owner) use everything for free, without limits.
// Beta (ROLEPLAY_BETA, on by default): every scenario is open and the free messages (default 30) count in any
// scenario. Messages after that still use prepaid credits. Set ROLEPLAY_BETA=off to go back to one free scenario.
//
// Free (ROLEPLAY_PAID unset or off, the default since the app went free): every scenario, no free-message count, no
// packs. Only the daily / monthly safety caps in routes.js apply. Set ROLEPLAY_PAID=on to bring back everything above.
import crypto from "node:crypto";
import express from "express";
import { pool } from "../../db/pool.js";
import { paymentInfo, isFreeAccount } from "../auth.js";
import { mailEnabled, notifyOwner, roleplayPurchaseMail, linkDays, confirmPage, messagePage } from "../mail.js";

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
export const FREE_SCENARIO = process.env.ROLEPLAY_FREE_SCENARIO || "kiip-bank-account";
export const BETA = !/^(off|false|0|no)$/i.test(process.env.ROLEPLAY_BETA || "on");
export const FREE_MESSAGES = Number(process.env.ROLEPLAY_FREE_MESSAGES || (BETA ? 30 : 5));
export const PAID = /^(on|true|1|yes)$/i.test(process.env.ROLEPLAY_PAID || "off");
export const isFreeScenario = (id) => !PAID || BETA || id === FREE_SCENARIO;
const METHOD_LABEL = { kofi: "Ko-fi", toss: "Toss", raast: "Raast" };

export function pack() {
  return {
    messages: Number(process.env.ROLEPLAY_PACK_MESSAGES) || 100,
    usd: process.env.ROLEPLAY_PACK_USD || "3.00",
    krw: Number(process.env.ROLEPLAY_PACK_KRW) || 4000,
    pkr: Number(process.env.ROLEPLAY_PACK_PKR) || 850,
  };
}
const amountFor = (method) => {
  const p = pack();
  return method === "toss" ? `${p.krw} KRW` : method === "raast" ? `${p.pkr} PKR` : `${p.usd} USD`;
};
function methods() {
  const pay = paymentInfo();
  return {
    kofi: pay.pageUrl ? { url: pay.pageUrl } : null,
    toss: pay.toss ? { url: pay.toss.url } : null,
    raast: pay.raast ? { id: pay.raast.id, name: pay.raast.name } : null,
  };
}

const freeUsed = async (userId) => (await pool.query(
  "SELECT count(*)::int AS n FROM roleplay_turns WHERE user_id = $1 AND kind IN ('turn','hint') AND paid_with = 'free'", [userId])).rows[0].n;

// What the role-play page needs to show the learner's plan
export async function planFor(user) {
  if (!PAID) return { owner: isFreeAccount(user), allFree: true, beta: BETA };
  const [used, { rows: [u] }, { rows: [last] }] = await Promise.all([
    freeUsed(user.id),
    pool.query("SELECT roleplay_credits FROM users WHERE id = $1", [user.id]),
    pool.query("SELECT method, messages, amount, status, created_at, decided_at FROM roleplay_purchases WHERE user_id = $1 ORDER BY id DESC LIMIT 1", [user.id]),
  ]);
  return {
    owner: isFreeAccount(user), beta: BETA,
    freeScenario: BETA ? null : FREE_SCENARIO, freeLimit: FREE_MESSAGES, freeLeft: Math.max(0, FREE_MESSAGES - used),
    credits: u?.roleplay_credits ?? 0,
    pack: pack(), methods: methods(), payCode: user.pay_code,
    lastPurchase: last || null,
  };
}

// May this account start the scenario? (starting is free, but there's no point opening a chat it can't use)
export async function canUse(user, scenarioId) {
  if (isFreeAccount(user) || !PAID) return true;
  if (isFreeScenario(scenarioId) && (await freeUsed(user.id)) < FREE_MESSAGES) return true;
  const { rows: [u] } = await pool.query("SELECT roleplay_credits FROM users WHERE id = $1", [user.id]);
  return (u?.roleplay_credits ?? 0) > 0;
}

export class PremiumRequired extends Error {}

// Takes one message from the free allowance or the prepaid credits. Returns how it was paid; throws PremiumRequired.
export async function charge(user, scenarioId) {
  if (isFreeAccount(user)) return "owner";
  if (!PAID) return "free";
  if (isFreeScenario(scenarioId) && (await freeUsed(user.id)) < FREE_MESSAGES) return "free";
  const { rowCount } = await pool.query("UPDATE users SET roleplay_credits = roleplay_credits - 1 WHERE id = $1 AND roleplay_credits > 0", [user.id]);
  if (rowCount) return "credit";
  throw new PremiumRequired(isFreeScenario(scenarioId)
    ? `You've used your ${FREE_MESSAGES} free ${BETA ? "beta " : ""}messages. Get a message pack to keep practising.`
    : "This scenario is part of Role-play Premium. Get a message pack to start.");
}
// Gives the message back when Claude couldn't answer
export async function refund(user, paidWith) {
  if (paidWith === "credit") await pool.query("UPDATE users SET roleplay_credits = roleplay_credits + 1 WHERE id = $1", [user.id]);
}

// ------------------------------------------------------- buying a pack
export const purchaseRouter = express.Router();
const recent = new Map();   // simple per-account throttle for "I've sent it"
purchaseRouter.post("/purchase", async (req, res, next) => {
  if (!PAID) return res.status(404).json({ error: "Role-play is free: there's nothing to buy." });
  const method = ["kofi", "toss", "raast"].includes(req.body?.method) ? req.body.method : null;
  if (!method || !methods()[method]) return res.status(400).json({ error: "That payment method isn't open." });
  const last = recent.get(req.user.id) || 0;
  if (Date.now() - last < 20_000) return res.status(429).json({ error: "Please wait a moment before trying again." });
  recent.set(req.user.id, Date.now());
  try {
    const p = pack();
    const sender = String(req.body?.senderName || "").trim().slice(0, 80) || null;
    const token = crypto.randomBytes(32).toString("base64url");
    const { rows: [c] } = await pool.query(`INSERT INTO roleplay_purchases (user_id, method, messages, amount, sender_name, link_token_hash, link_expires_at)
      VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(days => $7))
      ON CONFLICT (user_id) WHERE status = 'pending' DO UPDATE SET method = $2, messages = $3, amount = $4, sender_name = $5, created_at = now(),
        link_token_hash = $6, link_expires_at = now() + make_interval(days => $7)
      RETURNING created_at`, [req.user.id, method, p.messages, amountFor(method), sender, sha256(token), linkDays()]);
    console.log(`Role-play pack (${METHOD_LABEL[method]} ${amountFor(method)}) reported by ${req.user.email} (${req.user.pay_code}). Approve from the email, or: npm run admin -- rp-approve ${req.user.email}`);
    if (mailEnabled()) {
      const m = roleplayPurchaseMail({ method: METHOD_LABEL[method], amount: amountFor(method), messages: p.messages, email: req.user.email, name: req.user.name,
        payCode: req.user.pay_code, senderName: sender, createdAt: c.created_at, token });
      notifyOwner(m.subject, m.html, m.text);
    }
    res.json({ ok: true, plan: await planFor(req.user) });
  } catch (e) { next(e); }
});

// Approve (adds the pack's messages) or reject the account's pending pack. Returns the decided claim or null.
export async function decidePurchase(userId, approve) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [c] } = await client.query(`UPDATE roleplay_purchases SET status = $1, decided_at = now(), link_token_hash = NULL
      WHERE user_id = $2 AND status = 'pending' RETURNING *`, [approve ? "approved" : "rejected", userId]);
    if (c && approve) await client.query("UPDATE users SET roleplay_credits = roleplay_credits + $1 WHERE id = $2", [c.messages, userId]);
    await client.query("COMMIT");
    return c || null;
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
  finally { client.release(); }
}

// The owner email's links: GET shows a confirm page (safe for mail scanners), POST decides. Mounted at /admin/roleplay.
export const roleplayAdminLinks = express.Router();
const GONE = "This link was already used, has expired, or was replaced by a newer email. Run `npm run admin -- rp-pending` in Render's Shell to see what is still waiting.";
async function byToken(token) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const { rows: [c] } = await pool.query(`SELECT r.*, u.email, u.name, u.pay_code FROM roleplay_purchases r JOIN users u ON u.id = r.user_id
    WHERE r.link_token_hash = $1 AND r.status = 'pending' AND r.link_expires_at > now()`, [sha256(token)]);
  return c || null;
}
const view = (c) => ({ method: METHOD_LABEL[c.method], amount: c.amount, pack: `Role-play: ${c.messages} messages`, payCode: c.pay_code, senderName: c.sender_name, email: c.email, createdAt: c.created_at });
roleplayAdminLinks.use((req, res, next) => { res.set({ "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex", "Cache-Control": "no-store", "X-Frame-Options": "DENY" }); next(); });
roleplayAdminLinks.get("/:token", async (req, res, next) => {
  try {
    const c = await byToken(req.params.token);
    if (!c) return res.status(410).type("html").send(messagePage("Link no longer works", GONE));
    res.type("html").send(confirmPage(view(c), ["approve", "reject"].includes(req.query.do) ? req.query.do : null, { what: `add ${c.messages} role-play messages for this learner` }));
  } catch (e) { next(e); }
});
roleplayAdminLinks.post("/:token", express.urlencoded({ extended: false, limit: "2kb" }), async (req, res, next) => {
  const action = req.body?.do;
  if (action !== "approve" && action !== "reject") return res.status(400).type("html").send(messagePage("Choose approve or reject", "Go back and press one of the buttons."));
  try {
    const c = await byToken(req.params.token);
    if (!c) return res.status(410).type("html").send(messagePage("Link no longer works", GONE));
    await decidePurchase(c.user_id, action === "approve");
    console.log(`Email link: ${action}d the role-play pack from ${c.email}.`);
    res.type("html").send(action === "approve"
      ? messagePage("Approved", `${c.messages} role-play messages were added for ${c.email}.`)
      : messagePage("Rejected", `${c.email} sees a note that the payment wasn't found. If they send it again, you get a new email.`));
  } catch (e) { next(e); }
});
