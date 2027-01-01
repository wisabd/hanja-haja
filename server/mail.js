// Emails: one to the owner for each new sign-up, and password-reset links to learners.
// Sent through Resend's HTTPS API (no extra packages; Render blocks nothing on port 443).
// Owner emails are off unless RESEND_API_KEY and ADMIN_EMAIL are both set. Emails to learners also need MAIL_FROM, an
// address on a domain verified in Resend: without one, Resend delivers only to the owner.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const learnerMailEnabled = () => !!(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
export const mailEnabled = () => !!(process.env.RESEND_API_KEY && process.env.ADMIN_EMAIL);

// The address the links in the emails point to. Render sets RENDER_EXTERNAL_URL by itself.
export const appUrl = () => (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${Number(process.env.PORT) || 3000}`).replace(/\/+$/, "");

export async function sendOwnerMail(subject, html, text) {
  if (!mailEnabled()) return false;
  return send(process.env.ADMIN_EMAIL.split(",").map((s) => s.trim()).filter(Boolean), subject, html, text);
}

async function send(to, subject, html, text) {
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

// The link's secret is after the #, which browsers don't send to servers, so it stays out of logs and visitor analytics.
export function sendResetMail(to, token, minutes) {
  const link = `${appUrl()}/account.html#reset=${token}`;
  const html = `<div style="font-family:Arial,sans-serif;color:#2b2118;max-width:560px">
<p>Someone asked for a new password for your 한자하자 account.</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#C8343B;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none">Choose a new password</a></p>
<p style="font-size:13px;color:#6b5d4f">The link works once, for ${minutes} minutes. If you didn't ask for it, ignore this email: your password stays the same.</p></div>`;
  return send([to], "Choose a new password for 한자하자", html,
    `Someone asked for a new password for your 한자하자 account.\n\nChoose one here (works once, for ${minutes} minutes):\n${link}\n\nIf you didn't ask for it, ignore this email.`);
}

const when = (d) => new Date(d).toLocaleString("en-GB", { timeZone: process.env.ADMIN_TIMEZONE || "Asia/Karachi", dateStyle: "medium", timeStyle: "short" }) + ` (${process.env.ADMIN_TIMEZONE || "Asia/Karachi"})`;

const table = (rows) => `<table cellpadding="6" style="border-collapse:collapse;font-size:15px">${rows
  .map(([k, v]) => `<tr><td style="color:#6b5d4f">${esc(k)}</td><td><b>${esc(v)}</b></td></tr>`).join("")}</table>`;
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
