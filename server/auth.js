// Accounts: sign up, sign in, sign out, sessions, and the $1 access check.
// Passwords are hashed with scrypt (Node's built-in crypto, no extra packages).
// Sessions are random tokens in an HttpOnly cookie; only their SHA-256 is stored.
import crypto from "node:crypto";
import { promisify } from "node:util";
import express from "express";
import { pool } from "../db/pool.js";
import { notifyOwner, transferClaimMail, kofiMail, signupMail, mailEnabled, linkDays, confirmPage, messagePage } from "./mail.js";
import { logActivity } from "./research.js";

const scrypt = promisify(crypto.scrypt);
const COOKIE = "hh_session";
const SESSION_DAYS = 30;
const SCRYPT = { N: 16384, r: 8, p: 1 };
const KEYLEN = 64;

export const paymentRequired = () => String(process.env.REQUIRE_PAYMENT ?? "true").toLowerCase() !== "false";

// ------------------------------------------------------------- passwords
export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw.normalize("NFKC"), salt, KEYLEN, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(pw, stored) {
  const [alg, N, r, p, salt, hash] = String(stored).split("$");
  if (alg !== "scrypt") return false;
  const want = Buffer.from(hash, "base64");
  const got = await scrypt(pw.normalize("NFKC"), Buffer.from(salt, "base64"), want.length, { N: +N, r: +r, p: +p });
  return crypto.timingSafeEqual(want, got);
}
// Used when the email doesn't exist, so a wrong email takes as long as a wrong password.
const DUMMY_HASH = await hashPassword(crypto.randomBytes(12).toString("hex"));

// --------------------------------------------------------------- helpers
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";   // no 0/O, 1/I
export const newPayCode = () => "HH-" + Array.from(crypto.randomBytes(6), (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");

function readCookie(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function setSessionCookie(req, res, token, maxAgeSec) {
  const secure = req.secure || process.env.NODE_ENV === "production";
  res.append("Set-Cookie", `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? "; Secure" : ""}`);
}

async function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  await pool.query(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '${SESSION_DAYS} days')`, [sha256(token), userId]);
  setSessionCookie(req, res, token, SESSION_DAYS * 86400);
}

// Small in-memory limiter: at most `max` attempts per key per window.
function limiter(max, windowMs) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, windowMs).unref();
  return (key) => {
    const now = Date.now();
    let h = hits.get(key);
    if (!h || h.reset < now) { h = { n: 0, reset: now + windowMs }; hits.set(key, h); }
    return ++h.n <= max;
  };
}
const loginLimit = limiter(10, 15 * 60 * 1000);
const signupLimit = limiter(20, 60 * 60 * 1000);

// Accounts that use everything for free: no $1 payment, no role-play credits or message limits.
// FREE_EMAILS = comma-separated account emails (the owner's own account). Emails aren't verified,
// so only list an address whose account you have already created yourself.
const emailList = (v) => String(v || "").split(/[,;\s]+/)
  .map((s) => s.replace(/^mailto:/i, "").replace(/^[<"'`]+|[>"'`]+$/g, "").trim().toLowerCase()).filter((s) => s.includes("@"));
export const freeEmails = () => emailList(process.env.FREE_EMAILS);
// The owner: FREE_EMAILS accounts, and the account registered with ADMIN_EMAIL (where the owner emails already go).
export const ownerEmails = () => [...new Set([...freeEmails(), ...emailList(process.env.ADMIN_EMAIL)])];
export const isOwner = (u) => !!u && ownerEmails().includes(String(u.email).trim().toLowerCase());
export const isFreeAccount = (u) => !!u && freeEmails().includes(String(u.email).trim().toLowerCase());

export const publicUser = (u) => u && ({
  email: u.email, name: u.name, payCode: u.pay_code, paid: !!u.paid_at, paidAt: u.paid_at, transfer: u.transfer_status || null, transferMethod: u.transfer_method || null,
  hasAccess: !paymentRequired() || !!u.paid_at || isFreeAccount(u), free: isFreeAccount(u), learnerId: u.learner_id,
});

// ---------------------------------------------------------- middleware
// Puts req.user on every request that carries a valid session cookie.
export async function loadUser(req, res, next) {
  const token = readCookie(req, COOKIE);
  if (!token) return next();
  try {
    const { rows: [u] } = await pool.query(
      `SELECT u.*, l.id AS learner_id,
         (SELECT status FROM transfer_claims t WHERE t.user_id = u.id ORDER BY t.id DESC LIMIT 1) AS transfer_status,
         (SELECT method FROM transfer_claims t WHERE t.user_id = u.id ORDER BY t.id DESC LIMIT 1) AS transfer_method
       FROM sessions s JOIN users u ON u.id = s.user_id
       LEFT JOIN learners l ON l.user_id = u.id
       WHERE s.token_hash = $1 AND s.expires_at > now()`, [sha256(token)]);
    if (u) { req.user = u; req.sessionHash = sha256(token); }
    next();
  } catch (e) { next(e); }
}

export const hasAccess = (req) => !!req.user && (!paymentRequired() || !!req.user.paid_at || isFreeAccount(req.user));

// Blocks cross-site form posts: state-changing API calls must be JSON (browsers can't
// send that cross-site without a CORS preflight, which this server never allows).
export function requireJson(req, res, next) {
  if (req.method === "GET" || req.method === "HEAD") return next();
  if (!req.is("application/json")) return res.status(415).json({ error: "JSON body required" });
  next();
}

// ---------------------------------------------------------------- routes
export const authRouter = express.Router();
authRouter.use(requireJson);

authRouter.get("/me", (req, res) => {
  res.json({ user: publicUser(req.user) || null, paymentRequired: paymentRequired(), payment: paymentInfo() });
});

export function paymentInfo() {
  const toss = (process.env.TOSS_ID_URL || "").trim();
  const raastId = (process.env.RAAST_ID || "").trim(), raastName = (process.env.RAAST_NAME || "").trim();
  return {
    provider: "ko-fi",
    pageUrl: process.env.KOFI_PAGE_URL || null,
    amount: process.env.PAYMENT_AMOUNT || "1.00",
    currency: process.env.PAYMENT_CURRENCY || "USD",
    // Toss ID link (https://toss.me/yourid): off until TOSS_ID_URL is set
    toss: /^https:\/\/toss\.me\/[^\s]+$/.test(toss) ? { url: toss, amountKrw: Number(process.env.TOSS_AMOUNT_KRW) || 1500 } : null,
    // Raast (Pakistan): off until both RAAST_ID (mobile number or IBAN) and RAAST_NAME are set
    raast: raastId && raastName ? { id: raastId, name: raastName, amountPkr: Number(process.env.RAAST_AMOUNT_PKR) || 300 } : null,
  };
}

// body: { email, password, name?, learnerId? }  learnerId = this browser's old anonymous progress
authRouter.post("/signup", async (req, res, next) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const name = String(req.body?.name || "").trim().slice(0, 80) || null;
  if (!EMAIL.test(email) || email.length > 254) return res.status(400).json({ error: "Enter a valid email address." });
  if (password.length < 8) return res.status(400).json({ error: "Use a password of at least 8 characters." });
  if (password.length > 200) return res.status(400).json({ error: "That password is too long." });
  if (!signupLimit(req.ip)) return res.status(429).json({ error: "Too many sign-ups from this network. Try again later." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const hash = await hashPassword(password);
    // pay codes are 1 in a billion; ON CONFLICT on email alone, so a code clash would be a plain error
    const country = req.get("cf-ipcountry") || req.get("x-country") || null;   // only when a proxy in front adds it
    const { rows: [user] } = await client.query(
      `INSERT INTO users (email, name, password_hash, pay_code, signup_ip, signup_agent, signup_country, signup_lang) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (email) DO NOTHING RETURNING *`,
      [email, name, hash, newPayCode(), req.ip || null, (req.get("user-agent") || "").slice(0, 300) || null, country, (req.get("accept-language") || "").slice(0, 100) || null]);
    if (!user) { await client.query("ROLLBACK"); return res.status(409).json({ error: "An account with this email already exists. Sign in instead." }); }
    // keep progress this browser made before signing up, if that learner isn't someone else's
    const old = String(req.body?.learnerId || "");
    let adopted = 0;
    if (/^[0-9a-f-]{36}$/i.test(old)) ({ rowCount: adopted } = await client.query("UPDATE learners SET user_id = $1 WHERE id = $2 AND user_id IS NULL", [user.id, old]));
    if (!adopted) await client.query("INSERT INTO learners (user_id) VALUES ($1)", [user.id]);
    await client.query("COMMIT");
    await claimPaymentsByEmail(user.id, email);
    await startSession(req, res, user.id);
    res.status(201).json({ ok: true });
    logActivity(user.id, "signup", { detail: { keptProgress: !!adopted } });
    if (mailEnabled() && process.env.NOTIFY_SIGNUPS !== "false") {
      const { rows: [{ n }] } = await pool.query("SELECT count(*)::int AS n FROM users");
      const m = signupMail({ ...user, keptProgress: !!adopted, total: n });
      notifyOwner(m.subject, m.html, m.text);
    }
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); next(e); }
  finally { client.release(); }
});

authRouter.post("/login", async (req, res, next) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  if (!loginLimit(`${req.ip}|${email}`)) return res.status(429).json({ error: "Too many attempts. Wait 15 minutes and try again." });
  try {
    const { rows: [u] } = await pool.query("SELECT id, password_hash FROM users WHERE email = $1", [email]);
    const ok = await verifyPassword(password.slice(0, 200), u ? u.password_hash : DUMMY_HASH);
    if (!u || !ok) return res.status(401).json({ error: "Email or password is incorrect." });
    await claimPaymentsByEmail(u.id, email);
    await startSession(req, res, u.id);
    res.json({ ok: true });
    logActivity(u.id, "login");
  } catch (e) { next(e); }
});

authRouter.post("/logout", async (req, res, next) => {
  try {
    if (req.sessionHash) await pool.query("DELETE FROM sessions WHERE token_hash = $1", [req.sessionHash]);
    setSessionCookie(req, res, "", 0);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// body: { current, next } — also signs out every other device
authRouter.post("/password", async (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: "Sign in first." });
  const { current, next: nw } = req.body || {};
  if (typeof nw !== "string" || nw.length < 8 || nw.length > 200) return res.status(400).json({ error: "Use a new password of at least 8 characters." });
  if (!loginLimit(`${req.ip}|${req.user.email}`)) return res.status(429).json({ error: "Too many attempts. Wait 15 minutes and try again." });
  try {
    if (!(await verifyPassword(String(current || "").slice(0, 200), req.user.password_hash))) return res.status(401).json({ error: "Current password is incorrect." });
    await pool.query("UPDATE users SET password_hash = $1 WHERE id = $2", [await hashPassword(nw), req.user.id]);
    await pool.query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2", [req.user.id, req.sessionHash]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// body: { transactionId } — for a payment made with a different email and no HH- code
authRouter.post("/claim", async (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: "Sign in first." });
  const tx = String(req.body?.transactionId || "").trim();
  if (!/^[0-9a-f-]{20,64}$/i.test(tx)) return res.status(400).json({ error: "Paste the Ko-fi transaction ID from your receipt." });
  if (!loginLimit(`claim|${req.user.id}`)) return res.status(429).json({ error: "Too many attempts. Try again later." });
  try {
    const { rows: [p] } = await pool.query("SELECT * FROM payments WHERE kofi_transaction_id = $1 AND user_id IS NULL", [tx]);
    if (!p) return res.status(404).json({ error: "No unclaimed Ko-fi payment with that ID yet. Payments can take a minute to arrive." });
    if (!qualifies(p)) return res.status(400).json({ error: `That payment is below ${paymentInfo().amount} ${paymentInfo().currency}.` });
    await matchPayment(p.kofi_transaction_id, req.user.id);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// body: { method: "toss" | "raast", senderName? } — "I've sent it" after a bank-app transfer; you approve it from the command line
const TRANSFER_LABEL = { toss: "Toss", raast: "Raast" };
authRouter.post("/transfer-sent", async (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: "Sign in first." });
  const method = req.body?.method === "raast" ? "raast" : "toss";
  if (!paymentInfo()[method]) return res.status(404).json({ error: `${TRANSFER_LABEL[method]} payments aren't open yet.` });
  if (req.user.paid_at) return res.json({ ok: true });
  if (!loginLimit(`transfer|${req.user.id}`)) return res.status(429).json({ error: "Too many attempts. Try again later." });
  try {
    const name = String(req.body?.senderName || req.user.pay_code).trim().slice(0, 60);
    // a fresh secret for the email's Approve / Reject links; pressing "I've sent it" again replaces the old one
    const token = crypto.randomBytes(32).toString("base64url");
    const { rows: [claim] } = await pool.query(`INSERT INTO transfer_claims (user_id, method, sender_name, link_token_hash, link_expires_at)
      VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))
      ON CONFLICT (user_id) WHERE status = 'pending' DO UPDATE SET method = $2, sender_name = $3, created_at = now(), link_token_hash = $4, link_expires_at = now() + make_interval(days => $5)
      RETURNING created_at`, [req.user.id, method, name, sha256(token), linkDays()]);
    console.log(`${TRANSFER_LABEL[method]} transfer reported by ${req.user.email} (sender "${name}", code ${req.user.pay_code}). Check your bank app, then: npm run admin -- approve ${req.user.email}`);
    const pay = paymentInfo();
    if (mailEnabled()) {
      const m = transferClaimMail({ method: TRANSFER_LABEL[method], amount: method === "raast" ? `${pay.raast.amountPkr} PKR` : `${pay.toss.amountKrw} KRW`,
        email: req.user.email, name: req.user.name, payCode: req.user.pay_code, senderName: name, createdAt: claim.created_at, token });
      notifyOwner(m.subject, m.html, m.text);
    }
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ------------------------------------------------------------- payments
// Approve (opens the app right away) or reject a learner's pending Toss/Raast claim.
// Used by the email links and by `npm run admin -- approve|reject`. Returns how many pending claims it decided.
export async function decideTransfer(userId, approve) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rowCount } = await client.query("UPDATE transfer_claims SET status = $1, decided_at = now(), link_token_hash = NULL WHERE user_id = $2 AND status = 'pending'",
      [approve ? "approved" : "rejected", userId]);
    if (approve) await client.query("UPDATE users SET paid_at = COALESCE(paid_at, now()) WHERE id = $1", [userId]);
    await client.query("COMMIT");
    return rowCount;
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
  finally { client.release(); }
}

// The owner's email links: GET shows a confirm page (safe for mail scanners that open links), POST decides.
const linkLimit = limiter(30, 15 * 60 * 1000);
async function claimByLinkToken(token) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const { rows: [c] } = await pool.query(`SELECT t.*, u.email, u.name, u.pay_code, u.paid_at FROM transfer_claims t JOIN users u ON u.id = t.user_id
    WHERE t.link_token_hash = $1 AND t.status = 'pending' AND t.link_expires_at > now()`, [sha256(token)]);
  return c || null;
}
const claimView = (c) => {
  const pay = paymentInfo();
  return { method: TRANSFER_LABEL[c.method] || c.method, amount: c.method === "raast" ? `${pay.raast?.amountPkr ?? process.env.RAAST_AMOUNT_PKR ?? 300} PKR` : `${pay.toss?.amountKrw ?? process.env.TOSS_AMOUNT_KRW ?? 1500} KRW`,
    payCode: c.pay_code, senderName: c.sender_name, email: c.email, createdAt: c.created_at };
};
const GONE = "This link was already used, has expired, or was replaced by a newer email. Run `npm run admin -- pending` in Render's Shell to see what is still waiting.";
export const adminLinkRouter = express.Router();
adminLinkRouter.use((req, res, next) => {
  res.set({ "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex", "Cache-Control": "no-store", "X-Frame-Options": "DENY" });
  if (!linkLimit(req.ip)) return res.status(429).type("html").send(messagePage("Too many tries", "Wait 15 minutes and try again."));
  next();
});
adminLinkRouter.get("/transfer/:token", async (req, res, next) => {
  try {
    const c = await claimByLinkToken(req.params.token);
    if (!c) return res.status(410).type("html").send(messagePage("Link no longer works", GONE));
    res.type("html").send(confirmPage(claimView(c), ["approve", "reject"].includes(req.query.do) ? req.query.do : null));
  } catch (e) { next(e); }
});
adminLinkRouter.post("/transfer/:token", express.urlencoded({ extended: false, limit: "2kb" }), async (req, res, next) => {
  const action = req.body?.do;
  if (action !== "approve" && action !== "reject") return res.status(400).type("html").send(messagePage("Choose approve or reject", "Go back and press one of the buttons."));
  try {
    const c = await claimByLinkToken(req.params.token);
    if (!c) return res.status(410).type("html").send(messagePage("Link no longer works", GONE));
    await decideTransfer(c.user_id, action === "approve");
    console.log(`Email link: ${action === "approve" ? "approved" : "rejected"} the ${c.method} transfer from ${c.email}.`);
    res.type("html").send(action === "approve"
      ? messagePage("Approved", `${c.email} can use the app now. If their account page is open, it unlocks within a few seconds.`)
      : messagePage("Rejected", `${c.email} sees a note to contact you. If they send it again later, you get a new email.`));
  } catch (e) { next(e); }
});

export const qualifies = (p) =>
  String(p.currency).toUpperCase() === paymentInfo().currency.toUpperCase() && Number(p.amount) + 1e-9 >= Number(paymentInfo().amount);

export async function matchPayment(txId, userId) {
  await pool.query("UPDATE payments SET user_id = $1, matched_at = now() WHERE kofi_transaction_id = $2", [userId, txId]);
  await pool.query("UPDATE users SET paid_at = COALESCE(paid_at, now()) WHERE id = $1", [userId]);
}

async function claimPaymentsByEmail(userId, email) {
  const { rows } = await pool.query("SELECT * FROM payments WHERE user_id IS NULL AND lower(email) = $1", [email]);
  for (const p of rows) if (qualifies(p)) await matchPayment(p.kofi_transaction_id, userId);
}

// Ko-fi webhook: POST application/x-www-form-urlencoded, field `data` = JSON string.
// Set the URL in Ko-fi > Settings > More > API to https://YOUR-SITE/api/kofi/webhook
export const kofiWebhook = [express.urlencoded({ extended: false, limit: "50kb" }), async (req, res, next) => {
  const want = process.env.KOFI_VERIFICATION_TOKEN || "";
  let d;
  try { d = JSON.parse(req.body?.data || ""); } catch { return res.status(400).end(); }
  const got = String(d?.verification_token || "");
  if (!want || got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) return res.status(401).end();
  if (!d.kofi_transaction_id) return res.status(400).end();
  try {
    const { verification_token, ...raw } = d;   // never store the secret
    const { rowCount } = await pool.query(
      `INSERT INTO payments (kofi_transaction_id, type, amount, currency, email, from_name, message, raw)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
      [d.kofi_transaction_id, d.type, Number(d.amount) || 0, String(d.currency || ""), d.email || null, d.from_name || null, d.message || null, raw]);
    if (rowCount) {
      const p = { amount: d.amount, currency: d.currency };
      const code = String(d.message || "").toUpperCase().match(/HH-[A-Z0-9]{6}/)?.[0];
      let { rows: [u] } = code ? await pool.query("SELECT id FROM users WHERE pay_code = $1", [code]) : { rows: [] };
      if (!u && d.email) ({ rows: [u] } = await pool.query("SELECT id FROM users WHERE email = $1", [String(d.email).toLowerCase()]));
      if (u && qualifies(p)) await matchPayment(d.kofi_transaction_id, u.id);
      if (mailEnabled() && process.env.NOTIFY_KOFI !== "false") {
        const { rows: [acct] } = u && qualifies(p) ? await pool.query("SELECT email FROM users WHERE id = $1", [u.id]) : { rows: [] };
        const m = kofiMail({ amount: d.amount, currency: d.currency, email: d.email, fromName: d.from_name, message: d.message, unlocked: !!acct, accountEmail: acct?.email });
        notifyOwner(m.subject, m.html, m.text);
      }
      console.log(`Ko-fi ${d.type} ${d.amount} ${d.currency}: ${u && qualifies(p) ? "unlocked an account" : "saved, not matched to an account yet"}`);
    }
    res.status(200).end();   // Ko-fi retries on anything but 200
  } catch (e) { next(e); }
}];

// ---------------------------------------------------------------- gate
// Pages anyone can open. Everything else needs a signed-in account with access.
const OPEN = new Set(["/", "/index", "/index.html", "/account", "/account.html", "/favicon.svg", "/js/account.js", "/js/nav.js",
  "/css/ink.css", "/js/shell.js", "/js/today.js"]);   // the shared theme and sidebar, used on the open pages too
export function gatePages(req, res, next) {
  if (OPEN.has(req.path) || hasAccess(req)) return next();
  const html = req.accepts(["html", "json"]) === "html" && !/\.(js|css|png|jpe?g|webp|svg|json|mp3)$/i.test(req.path);
  if (html) return res.redirect(302, `/account.html?next=${encodeURIComponent(req.originalUrl)}`);
  res.status(req.user ? 402 : 401).end();
}
export function gateApi(req, res, next) {
  if (hasAccess(req)) return next();
  res.status(req.user ? 402 : 401).json(req.user
    ? { error: "payment_required", message: "Your account opens after the $1 contribution." }
    : { error: "sign_in_required", message: "Sign in to use the app." });
}
