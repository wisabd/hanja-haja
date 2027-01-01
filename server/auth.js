// Accounts: sign up, sign in, sign out, sessions, password reset by email and account deletion. The app is free; an account is all it takes.
// Passwords are hashed with scrypt (Node's built-in crypto, no extra packages).
// Sessions are random tokens in an HttpOnly cookie; only their SHA-256 is stored.
import crypto from "node:crypto";
import { promisify } from "node:util";
import express from "express";
import { pool } from "../db/pool.js";
import { notifyOwner, signupMail, mailEnabled, learnerMailEnabled, sendResetMail } from "./mail.js";
import { logActivity } from "./research.js";

const scrypt = promisify(crypto.scrypt);
const COOKIE = "hh_session";
const SESSION_DAYS = 30;
const SCRYPT = { N: 16384, r: 8, p: 1 };
const KEYLEN = 64;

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
// users.pay_code is NOT NULL UNIQUE from the paid days; new accounts still get one, nothing uses it
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";   // no 0/O, 1/I
export const newPayCode = () => "HH-" + Array.from(crypto.randomBytes(6), (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");

function readCookie(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }   // a broken cookie is no session
    }
  }
  return null;
}

// The visitor's own address, for the limits below. On Render every request comes through Cloudflare and Render's proxy, so
// req.ip is a proxy shared by many visitors; Cloudflare puts the real address in CF-Connecting-IP and replaces any that a
// visitor sends. Only used behind a proxy (TRUST_PROXY), since anyone can send that header to a server reached directly.
const visitorIp = (req) => (process.env.TRUST_PROXY && req.get("cf-connecting-ip")) || req.ip;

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
  const allow = (key) => {
    const now = Date.now();
    let h = hits.get(key);
    if (!h || h.reset < now) { h = { n: 0, reset: now + windowMs }; hits.set(key, h); }
    return ++h.n <= max;
  };
  allow.full = (key) => { const h = hits.get(key); return !!h && h.reset >= Date.now() && h.n >= max; };   // looks without counting
  return allow;
}
const loginLimit = limiter(10, 15 * 60 * 1000);
// Wrong passwords from one address, whichever accounts they were for: stops one guess each on hundreds of accounts.
// Only wrong ones count, so a class or office behind one address can all sign in.
const wrongLimit = limiter(50, 15 * 60 * 1000);
const signupLimit = limiter(20, 60 * 60 * 1000);
const forgotIpLimit = limiter(20, 60 * 60 * 1000);
const forgotEmailLimit = limiter(3, 60 * 60 * 1000);
const RESET_MINUTES = 60;

// The owner's accounts: no role-play message limit, and the /admin/usage logs page.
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
  email: u.email, name: u.name, hasAccess: true, free: isFreeAccount(u), owner: isOwner(u), learnerId: u.learner_id, research: u.research_consent,
  askResearch: !u.research_consent_at,      // hasn't answered yet: js/ask-research.js asks on the next page
});

// ---------------------------------------------------------- middleware
// Puts req.user on every request that carries a valid session cookie.
export async function loadUser(req, res, next) {
  const token = readCookie(req, COOKIE);
  if (!token) return next();
  try {
    const { rows: [u] } = await pool.query(
      `SELECT u.*, l.id AS learner_id
       FROM sessions s JOIN users u ON u.id = s.user_id
       LEFT JOIN learners l ON l.user_id = u.id
       WHERE s.token_hash = $1 AND s.expires_at > now()`, [sha256(token)]);
    if (u) { req.user = u; req.sessionHash = sha256(token); }
    next();
  } catch (e) { next(e); }
}

export const hasAccess = (req) => !!req.user;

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
  res.json({ user: publicUser(req.user) || null, resetByEmail: learnerMailEnabled() });
});

// body: { email, password, name?, learnerId? }  learnerId = this browser's old anonymous progress
authRouter.post("/signup", async (req, res, next) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const name = String(req.body?.name || "").trim().slice(0, 80) || null;
  if (!EMAIL.test(email) || email.length > 254) return res.status(400).json({ error: "Enter a valid email address." });
  if (password.length < 8) return res.status(400).json({ error: "Use a password of at least 8 characters." });
  if (password.length > 200) return res.status(400).json({ error: "That password is too long." });
  if (!signupLimit(visitorIp(req))) return res.status(429).json({ error: "Too many sign-ups from this network. Try again later." });
  let client;
  try {
    client = await pool.connect();       // inside try: a database that is down must be an error page, not a crash
    await client.query("BEGIN");
    const hash = await hashPassword(password);
    // pay codes are 1 in a billion; ON CONFLICT on email alone, so a code clash would be a plain error
    const country = req.get("cf-ipcountry") || req.get("x-country") || null;   // only when a proxy in front adds it
    const { rows: [user] } = await client.query(
      `INSERT INTO users (email, name, password_hash, pay_code, signup_ip, signup_agent, signup_country, signup_lang) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (email) DO NOTHING RETURNING *`,
      [email, name, hash, newPayCode(), visitorIp(req) || null, (req.get("user-agent") || "").slice(0, 300) || null, country, (req.get("accept-language") || "").slice(0, 100) || null]);
    if (!user) { await client.query("ROLLBACK"); return res.status(409).json({ error: "An account with this email already exists. Sign in instead." }); }
    // keep progress this browser made before signing up, if that learner isn't someone else's
    const old = String(req.body?.learnerId || "");
    let adopted = 0;
    if (/^[0-9a-f-]{36}$/i.test(old)) ({ rowCount: adopted } = await client.query("UPDATE learners SET user_id = $1 WHERE id = $2 AND user_id IS NULL", [user.id, old]));
    if (!adopted) await client.query("INSERT INTO learners (user_id) VALUES ($1)", [user.id]);
    await client.query("COMMIT");
    await startSession(req, res, user.id);
    res.status(201).json({ ok: true });
    logActivity(user.id, "signup", { detail: { keptProgress: !!adopted } });
    if (mailEnabled() && process.env.NOTIFY_SIGNUPS !== "false") {
      const { rows: [{ n }] } = await pool.query("SELECT count(*)::int AS n FROM users");
      const m = signupMail({ ...user, keptProgress: !!adopted, total: n });
      notifyOwner(m.subject, m.html, m.text);
    }
  } catch (e) { await client?.query("ROLLBACK").catch(() => {}); next(e); }
  finally { client?.release(); }
});

authRouter.post("/login", async (req, res, next) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  if (wrongLimit.full(visitorIp(req)) || !loginLimit(`${visitorIp(req)}|${email}`)) return res.status(429).json({ error: "Too many attempts. Wait 15 minutes and try again." });
  try {
    const { rows: [u] } = await pool.query("SELECT id, password_hash FROM users WHERE email = $1", [email]);
    const ok = await verifyPassword(password.slice(0, 200), u ? u.password_hash : DUMMY_HASH);
    if (!u || !ok) { wrongLimit(visitorIp(req)); return res.status(401).json({ error: "Email or password is incorrect." }); }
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

// body: { on: true | false }: the answer to the pop-up after the first sign-in, or the box on the account page. Saying no takes effect at the next export.
authRouter.post("/research", async (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: "Sign in first." });
  const on = req.body?.on;
  if (typeof on !== "boolean") return res.status(400).json({ error: "on (true or false) required" });
  try {
    await pool.query("UPDATE users SET research_consent = $1, research_consent_at = now() WHERE id = $2", [on, req.user.id]);
    res.json({ ok: true, research: on });
  } catch (e) { next(e); }
});

// body: { current, next } — also signs out every other device
authRouter.post("/password", async (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: "Sign in first." });
  const { current, next: nw } = req.body || {};
  if (typeof nw !== "string" || nw.length < 8 || nw.length > 200) return res.status(400).json({ error: "Use a new password of at least 8 characters." });
  if (!loginLimit(`${visitorIp(req)}|${req.user.email}`)) return res.status(429).json({ error: "Too many attempts. Wait 15 minutes and try again." });
  try {
    if (!(await verifyPassword(String(current || "").slice(0, 200), req.user.password_hash))) return res.status(401).json({ error: "Current password is incorrect." });
    await pool.query("UPDATE users SET password_hash = $1 WHERE id = $2", [await hashPassword(nw), req.user.id]);
    await pool.query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2", [req.user.id, req.sessionHash]);
    await pool.query("DELETE FROM password_resets WHERE user_id = $1", [req.user.id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// body: { email }. The answer is the same whether or not the account exists, and is sent before looking, so neither
// the words nor the time taken tell a stranger who has an account.
authRouter.post("/forgot", (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  if (!learnerMailEnabled()) return res.status(503).json({ error: "Password reset by email isn't switched on yet." });
  if (!EMAIL.test(email) || email.length > 254) return res.status(400).json({ error: "Enter a valid email address." });
  if (!forgotIpLimit(visitorIp(req))) return res.status(429).json({ error: "Too many requests. Try again in an hour." });
  res.json({ ok: true });
  if (forgotEmailLimit(email)) sendReset(email).catch((e) => console.error("Password reset email failed:", e.message));
});
async function sendReset(email) {
  const { rows: [u] } = await pool.query("SELECT id, email FROM users WHERE email = $1", [email]);
  if (!u) return;
  const token = crypto.randomBytes(32).toString("base64url");
  await pool.query("DELETE FROM password_resets WHERE expires_at < now()");
  await pool.query(`INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '${RESET_MINUTES} minutes')`, [sha256(token), u.id]);
  await sendResetMail(u.email, token, RESET_MINUTES);
}

// body: { token, next }: the token from the email. Signs out every device, then signs in here.
authRouter.post("/reset", async (req, res, next) => {
  const { token, next: nw } = req.body || {};
  if (typeof nw !== "string" || nw.length < 8 || nw.length > 200) return res.status(400).json({ error: "Use a new password of at least 8 characters." });
  if (!forgotIpLimit(visitorIp(req))) return res.status(429).json({ error: "Too many attempts. Try again in an hour." });
  try {
    const hash = await hashPassword(nw);
    // one statement: the link is used up and the password changed together, so it can't work twice
    const { rows: [u] } = await pool.query(`WITH used AS (DELETE FROM password_resets WHERE token_hash = $1 AND expires_at > now() RETURNING user_id)
      UPDATE users SET password_hash = $2 FROM used WHERE users.id = used.user_id RETURNING users.id`, [sha256(String(token || "")), hash]);
    if (!u) return res.status(400).json({ error: "This link has expired or was already used. Ask for a new one." });
    await pool.query("DELETE FROM sessions WHERE user_id = $1", [u.id]);
    await pool.query("DELETE FROM password_resets WHERE user_id = $1", [u.id]);
    await startSession(req, res, u.id);
    res.json({ ok: true });
    logActivity(u.id, "password_reset");
  } catch (e) { next(e); }
});

// Adds an account's counts to the totals: no text, dates or ids of the person, and no row per deleted account.
const keepTotals = (db, user) => db.query(`INSERT INTO deleted_totals AS d (kind, key, n)
    SELECT 'roleplay messages', s.scenario_id, count(*) FROM roleplay_turns t JOIN roleplay_sessions s ON s.id = t.session_id WHERE t.user_id = $1 AND t.kind = 'turn' GROUP BY 2
    UNION ALL SELECT 'coach issues', i, count(*) FROM roleplay_turns t, unnest(t.issue_types) i WHERE t.user_id = $1 GROUP BY 2
    UNION ALL SELECT 'coach notes rated', CASE feedback WHEN 1 THEN 'helpful' ELSE 'not helpful' END, count(*) FROM roleplay_turns WHERE user_id = $1 AND feedback IS NOT NULL GROUP BY 2
    UNION ALL SELECT CASE WHEN correct THEN 'answered right' ELSE 'answered wrong' END, question_id, count(*) FROM question_attempts WHERE learner_id = $2 AND correct IS NOT NULL GROUP BY 1, 2
  ON CONFLICT (kind, key) DO UPDATE SET n = d.n + EXCLUDED.n`, [user.id, user.learner_id]);

// body: { password }. Deletes the account and, through the foreign keys, everything saved under it: progress, answers,
// conversations, activity and sessions. Conversations are deleted, not kept with the names masked: masking free text
// always misses some, so it would still be personal data, which Korea's PIPA and the GDPR say must go (docs/GUIDE.md 9f2).
// What stays is about nobody: running totals over all deleted accounts (deleted_totals), what each past Claude call
// cost with only its day (ai_calls), and old payment amounts.
authRouter.post("/delete", async (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: "Sign in first." });
  // An owner email without an account could be registered by anyone, who would then see the owner dashboard.
  if (isOwner(req.user)) return res.status(403).json({ error: "This is the owner's account. Take its email out of FREE_EMAILS and ADMIN_EMAIL first." });
  if (!loginLimit(`${visitorIp(req)}|${req.user.email}`)) return res.status(429).json({ error: "Too many attempts. Wait 15 minutes and try again." });
  let db;
  try {
    if (!(await verifyPassword(String(req.body?.password || "").slice(0, 200), req.user.password_hash))) return res.status(401).json({ error: "Password is incorrect." });
    db = await pool.connect();
    await db.query("BEGIN");
    await db.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [req.user.id]);      // a message being answered now can't slip in
    await keepTotals(db, req.user);
    await db.query("UPDATE ai_calls SET created_at = date_trunc('day', created_at), error = NULL WHERE user_id = $1", [req.user.id]);
    await db.query("UPDATE payments SET email = NULL, from_name = NULL, message = NULL, raw = '{}' WHERE user_id = $1 OR lower(email) = $2", [req.user.id, req.user.email]);
    await db.query("DELETE FROM users WHERE id = $1", [req.user.id]);
    await db.query("COMMIT");
    setSessionCookie(req, res, "", 0);
    res.json({ ok: true });
  } catch (e) { await db?.query("ROLLBACK").catch(() => {}); next(e); }
  finally { db?.release(); }
});

// ---------------------------------------------------------------- gate
// Pages anyone can open. Everything else needs a signed-in account.
const OPEN = new Set(["/", "/index", "/index.html", "/account", "/account.html", "/guide", "/guide.html", "/privacy", "/privacy.html", "/favicon.svg", "/js/account.js", "/js/nav.js",
  "/css/ink.css", "/css/cosy.css", "/css/motion.css", "/js/motion.js", "/js/cosy.js", "/js/shell.js", "/js/today.js"]);   // the shared theme and sidebar, used on the open pages too
export function gatePages(req, res, next) {
  if (OPEN.has(req.path) || hasAccess(req)) return next();
  const html = req.accepts(["html", "json"]) === "html" && !/\.(js|css|png|jpe?g|webp|svg|json|mp3)$/i.test(req.path);
  if (html) return res.redirect(302, `/account.html?next=${encodeURIComponent(req.originalUrl)}`);
  res.status(401).end();
}
export function gateApi(req, res, next) {
  if (hasAccess(req)) return next();
  res.status(401).json({ error: "sign_in_required", message: "Sign in to use the app. It's free." });
}
