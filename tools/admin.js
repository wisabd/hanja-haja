// Account admin from the command line (run on the server):
//   npm run admin -- grant  someone@example.com      open the app for an account without a matched payment
//   npm run admin -- revoke someone@example.com      close it again
//   npm run admin -- password someone@example.com    set a new password (prints a temporary one)
//   npm run admin -- unmatched                       Ko-fi payments not linked to any account
//   npm run admin -- link <kofi_transaction_id> someone@example.com
//   npm run admin -- pending                         Toss/Raast transfers learners say they sent
//   npm run admin -- approve someone@example.com     you found the transfer: open the app for them
//   npm run admin -- reject  someone@example.com     no such transfer arrived
//   npm run admin -- rp-pending                      role-play message packs learners say they paid for
//   npm run admin -- rp-approve someone@example.com  payment found: add the pack's messages
//   npm run admin -- rp-reject  someone@example.com  no such payment arrived
//   npm run admin -- rp-credits someone@example.com 50   add (or with -50 remove) role-play messages by hand
import crypto from "node:crypto";
import { pool } from "../db/pool.js";
import { hashPassword, decideTransfer } from "../server/auth.js";
import { decidePurchase } from "../server/roleplay/billing.js";

const [cmd, a, b] = process.argv.slice(2);
const user = async (email) => {
  const { rows: [u] } = await pool.query("SELECT id, email, paid_at FROM users WHERE email = $1", [String(email || "").trim().toLowerCase()]);
  if (!u) throw new Error(`No account with email ${email}`);
  return u;
};
try {
  if (cmd === "grant") { const u = await user(a); await pool.query("UPDATE users SET paid_at = COALESCE(paid_at, now()) WHERE id = $1", [u.id]); console.log(`Opened the app for ${u.email}.`); }
  else if (cmd === "revoke") { const u = await user(a); await pool.query("UPDATE users SET paid_at = NULL WHERE id = $1", [u.id]); console.log(`Closed the app for ${u.email}.`); }
  else if (cmd === "password") {
    const u = await user(a); const pw = crypto.randomBytes(9).toString("base64url");
    await pool.query("UPDATE users SET password_hash = $1 WHERE id = $2", [await hashPassword(pw), u.id]);
    await pool.query("DELETE FROM sessions WHERE user_id = $1", [u.id]);
    console.log(`Temporary password for ${u.email}: ${pw}\nAsk them to change it under Account > Change password.`);
  } else if (cmd === "unmatched") {
    const { rows } = await pool.query("SELECT kofi_transaction_id, amount, currency, email, from_name, message, received_at FROM payments WHERE user_id IS NULL ORDER BY received_at DESC");
    console.table(rows);
  } else if (cmd === "link") {
    const u = await user(b);
    const { rowCount } = await pool.query("UPDATE payments SET user_id = $1, matched_at = now() WHERE kofi_transaction_id = $2", [u.id, a]);
    if (!rowCount) throw new Error(`No payment ${a}`);
    await pool.query("UPDATE users SET paid_at = COALESCE(paid_at, now()) WHERE id = $1", [u.id]);
    console.log(`Linked payment ${a} to ${u.email} and opened the app.`);
  } else if (cmd === "pending") {
    const { rows } = await pool.query(`SELECT u.email, u.pay_code, t.sender_name, t.method, t.created_at FROM transfer_claims t JOIN users u ON u.id = t.user_id
      WHERE t.status = 'pending' AND u.paid_at IS NULL ORDER BY t.created_at`);
    if (!rows.length) console.log("No transfers waiting."); else console.table(rows);
  } else if (cmd === "approve" || cmd === "reject") {
    const u = await user(a);
    const rowCount = await decideTransfer(u.id, cmd === "approve");
    console.log(cmd === "approve" ? `Opened the app for ${u.email}.` : rowCount ? `Rejected the transfer claim from ${u.email}. They see a note to contact you.` : `${u.email} has no pending transfer.`);
  } else if (cmd === "rp-pending") {
    const { rows } = await pool.query(`SELECT u.email, u.pay_code, r.method, r.amount, r.messages, r.sender_name, r.created_at FROM roleplay_purchases r
      JOIN users u ON u.id = r.user_id WHERE r.status = 'pending' ORDER BY r.created_at`);
    if (!rows.length) console.log("No role-play payments waiting."); else console.table(rows);
  } else if (cmd === "rp-approve" || cmd === "rp-reject") {
    const u = await user(a);
    const c = await decidePurchase(u.id, cmd === "rp-approve");
    console.log(!c ? `${u.email} has no pending role-play payment.` : cmd === "rp-approve" ? `Added ${c.messages} role-play messages for ${u.email}.` : `Rejected the role-play payment from ${u.email}.`);
  } else if (cmd === "rp-credits") {
    const u = await user(a); const n = parseInt(b, 10);
    if (!Number.isFinite(n)) throw new Error("Give a number of messages, e.g. rp-credits someone@example.com 50");
    const { rows: [r] } = await pool.query("UPDATE users SET roleplay_credits = GREATEST(0, roleplay_credits + $1) WHERE id = $2 RETURNING roleplay_credits", [n, u.id]);
    console.log(`${u.email} now has ${r.roleplay_credits} role-play messages.`);
  } else console.log("Commands: grant <email> | revoke <email> | password <email> | unmatched | link <transaction_id> <email> | pending | approve <email> | reject <email> | rp-pending | rp-approve <email> | rp-reject <email> | rp-credits <email> <n>");
} catch (e) { console.error(e.message); process.exitCode = 1; }
finally { await pool.end(); }
