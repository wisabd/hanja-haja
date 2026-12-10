// Owner emails: "a learner says they paid by Toss/Raast — approve or reject?" and an FYI for Ko-fi payments.
// Sent through Resend's HTTPS API (no extra packages; Render blocks nothing on port 443).
// Off unless RESEND_API_KEY and ADMIN_EMAIL are both set; then the app just logs to the console as before.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const mailEnabled = () => !!(process.env.RESEND_API_KEY && process.env.ADMIN_EMAIL);

// The address the links in the emails point to. Render sets RENDER_EXTERNAL_URL by itself.
export const appUrl = () => (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${Number(process.env.PORT) || 3000}`).replace(/\/+$/, "");

export async function sendOwnerMail(subject, html, text) {
  if (!mailEnabled()) return false;
  const to = process.env.ADMIN_EMAIL.split(",").map((s) => s.trim()).filter(Boolean);
  const r = await fetch(`${process.env.RESEND_API_URL || "https://api.resend.com"}/emails`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: process.env.MAIL_FROM || "한자하자 <onboarding@resend.dev>", to, subject, html, text }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return true;
}

// Never let an email problem break a request: log it and carry on.
export function notifyOwner(subject, html, text) {
  sendOwnerMail(subject, html, text).catch((e) => console.error(`Owner email failed (${subject}): ${e.message}`));
}

const when = (d) => new Date(d).toLocaleString("en-GB", { timeZone: process.env.ADMIN_TIMEZONE || "Asia/Karachi", dateStyle: "medium", timeStyle: "short" }) + ` (${process.env.ADMIN_TIMEZONE || "Asia/Karachi"})`;

const table = (rows) => `<table cellpadding="6" style="border-collapse:collapse;font-size:15px">${rows
  .map(([k, v]) => `<tr><td style="color:#6b5d4f">${esc(k)}</td><td><b>${esc(v)}</b></td></tr>`).join("")}</table>`;
const button = (href, label, color) =>
  `<a href="${esc(href)}" style="display:inline-block;padding:12px 22px;margin:0 8px 8px 0;border-radius:8px;background:${color};color:#fff;text-decoration:none;font-weight:bold">${esc(label)}</a>`;

// claim: { method, amount, email, name, payCode, senderName, createdAt, token }
export function transferClaimMail(c) {
  const base = `${appUrl()}/admin/transfer/${c.token}`;
  const rows = [["Method", c.method], ["Amount", c.amount], ["HH- code", c.payCode], ["Sender name", c.senderName || "(not given)"],
    ["Account email", c.email], ["Learner name", c.name || "(not given)"], ["Sent at", when(c.createdAt)]];
  const subject = `Check payment: ${c.method} ${c.amount}${c.senderName && c.senderName !== c.payCode ? ` from ${c.senderName}` : ""} (${c.payCode})`;
  const html = `<div style="font-family:Arial,sans-serif;color:#2b2118;max-width:560px">
<p>A learner says they sent the 한자하자 payment. Open your ${esc(c.method)} / bank app and look for this transfer.</p>
${table(rows)}
<p style="margin-top:20px">${button(`${base}?do=approve`, "✓ I received it: open the app", "#2f7d4f")}${button(`${base}?do=reject`, "✗ Not received: reject", "#a33b2b")}</p>
<p style="font-size:13px;color:#6b5d4f">Each button opens a page where you press once more to confirm, so nothing happens by just opening this email.
The links work once and expire in ${linkDays()} days. If the learner presses "I've sent it" again, a new email replaces this one.</p></div>`;
  const text = `A learner says they sent the 한자하자 payment.\n\n${rows.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\nApprove: ${base}?do=approve\nReject: ${base}?do=reject\n`;
  return { subject, html, text };
}

// Role-play message pack: c = { method, amount, messages, email, name, payCode, senderName, createdAt, token }
export function roleplayPurchaseMail(c) {
  const base = `${appUrl()}/admin/roleplay/${c.token}`;
  const rows = [["What", `Role-play: ${c.messages} messages`], ["Method", c.method], ["Amount", c.amount], ["HH- code", c.payCode],
    ["Sender name / reference", c.senderName || "(not given)"], ["Account email", c.email], ["Learner name", c.name || "(not given)"], ["Sent at", when(c.createdAt)]];
  const subject = `Check role-play payment: ${c.method} ${c.amount} (${c.payCode})`;
  const html = `<div style="font-family:Arial,sans-serif;color:#2b2118;max-width:560px">
<p>A learner says they paid for a role-play message pack. Check your ${esc(c.method)} account for this payment.</p>
${table(rows)}
<p style="margin-top:20px">${button(`${base}?do=approve`, `✓ I received it: add ${c.messages} messages`, "#2f7d4f")}${button(`${base}?do=reject`, "✗ Not received: reject", "#a33b2b")}</p>
<p style="font-size:13px;color:#6b5d4f">Each button opens a page where you press once more to confirm. The links work once and expire in ${linkDays()} days.</p></div>`;
  const text = `A learner says they paid for a role-play pack.\n\n${rows.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\nApprove: ${base}?do=approve\nReject: ${base}?do=reject\n`;
  return { subject, html, text };
}

// p: { amount, currency, email, fromName, message, unlocked, accountEmail }
export function kofiMail(p) {
  const rows = [["Amount", `${p.amount} ${p.currency}`], ["Ko-fi payer", `${p.fromName || ""} ${p.email ? `<${p.email}>` : ""}`.trim() || "(unknown)"],
    ["Message", p.message || "(none)"], ["Result", p.unlocked ? `Opened the app for ${p.accountEmail}` : "Not matched to an account yet"], ["Received", when(new Date())]];
  const subject = p.unlocked ? `Ko-fi ${p.amount} ${p.currency}: opened the app for ${p.accountEmail}` : `Ko-fi ${p.amount} ${p.currency}: not matched to an account`;
  const html = `<div style="font-family:Arial,sans-serif;color:#2b2118;max-width:560px">
<p>${p.unlocked ? "For your records: a Ko-fi payment arrived and the app opened automatically. Nothing to do." : "A Ko-fi payment arrived but no account matched it. When the learner tells you their account email, link it with <code>npm run admin -- link &lt;transaction id&gt; &lt;email&gt;</code> (see <code>npm run admin -- unmatched</code>)."}</p>
${table(rows)}</div>`;
  return { subject, html, text: rows.map(([k, v]) => `${k}: ${v}`).join("\n") };
}

// A new account: u = users row + { keptProgress, total }
export function signupMail(u) {
  const rows = [["Email", u.email], ["Name", u.name || "(not given)"], ["Signed up", when(u.created_at)],
    ["Country", u.signup_country || "(unknown)"], ["Language", u.signup_lang || "(unknown)"], ["IP address", u.signup_ip || "(unknown)"],
    ["Browser", u.signup_agent || "(unknown)"], ["Kept earlier progress", u.keptProgress ? "yes" : "no"], ["Accounts in total", String(u.total)]];
  const subject = `New sign-up: ${u.name ? `${u.name} <${u.email}>` : u.email} (#${u.total})`;
  const html = `<div style="font-family:Arial,sans-serif;color:#2b2118;max-width:560px">
<p>Someone just created a 한자하자 account.</p>
${table(rows)}
<p style="font-size:13px;color:#6b5d4f">See everyone, and what the app costs to run, at <a href="${esc(appUrl())}/admin/usage">${esc(appUrl())}/admin/usage</a> (sign in with your own account). Set NOTIFY_SIGNUPS=false to stop these emails.</p></div>`;
  return { subject, html, text: rows.map(([k, v]) => `${k}: ${v}`).join("\n") };
}

export const linkDays = () => Number(process.env.ADMIN_LINK_DAYS) || 14;

// ------------------------------------------------------------ pages for the links
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font-family:Arial,sans-serif;background:#f6f0e6;color:#2b2118;margin:0;padding:24px}main{max-width:520px;margin:0 auto;background:#fffaf2;border:1px solid #e3d6c3;border-radius:12px;padding:24px}
td{padding:6px 10px 6px 0;vertical-align:top}td:first-child{color:#6b5d4f}button{font-size:17px;padding:12px 22px;border:0;border-radius:8px;color:#fff;cursor:pointer;margin:6px 8px 0 0}
.ok{background:#2f7d4f}.no{background:#a33b2b}a{color:#7a4b1d}</style></head><body><main>${body}</main></body></html>`;

// opts.what: what approving does, e.g. "add 100 role-play messages for this learner" (default: open the app)
export function confirmPage(c, action, opts = {}) {
  const rows = [["Method", c.method], ["Amount", c.amount], ...(c.pack ? [["Pack", c.pack]] : []), ["HH- code", c.payCode], ["Sender name", c.senderName || "(not given)"],
    ["Account email", c.email], ["Sent at", when(c.createdAt)]];
  const btn = (a, label, cls) => `<form method="post" style="display:inline"><input type="hidden" name="do" value="${a}"><button class="${cls}" type="submit">${esc(label)}</button></form>`;
  const ask = action === "reject" ? "Reject this payment? The learner sees a note to contact you." : action === "approve" ? `Approve this payment and ${opts.what || "open the app for this learner"}?` : "Did this payment arrive?";
  return page("Confirm payment", `<h2>${esc(ask)}</h2><table>${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td><b>${esc(v)}</b></td></tr>`).join("")}</table>
<p>${action !== "reject" ? btn("approve", "✓ Yes, I received it", "ok") : ""}${action !== "approve" ? btn("reject", "✗ Not received: reject", "no") : ""}</p>
<p style="font-size:14px">${action === "approve" ? `<a href="?do=reject">I didn't receive it</a>` : action === "reject" ? `<a href="?do=approve">Actually, I did receive it</a>` : ""}</p>`);
}
export const messagePage = (title, msg) => page(title, `<h2>${esc(title)}</h2><p>${esc(msg)}</p>`);
