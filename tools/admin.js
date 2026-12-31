// Account admin from the command line (run on the server):
//   npm run admin -- password someone@example.com    set a new password (prints a temporary one)
//   npm run admin -- rp-usage [email]                role-play messages used this month (all accounts, or one)
//   npm run admin -- rp-stats [days]                 role-play numbers: learners, messages, cost, speed, 👍/👎
//   npm run admin -- rp-export csv|json [days]       write the role-play log to roleplay-log-<date>.csv / .json
import crypto from "node:crypto";
import { pool } from "../db/pool.js";
import { hashPassword } from "../server/auth.js";
import { MONTHLY_MESSAGES } from "../server/roleplay/billing.js";
import { exportRows, toCsv, betaStats } from "../server/roleplay/telemetry.js";
import fs from "node:fs";

const [cmd, a, b] = process.argv.slice(2);
const user = async (email) => {
  const { rows: [u] } = await pool.query("SELECT id, email FROM users WHERE email = $1", [String(email || "").trim().toLowerCase()]);
  if (!u) throw new Error(`No account with email ${email}`);
  return u;
};
try {
  if (cmd === "password") {
    const u = await user(a); const pw = crypto.randomBytes(9).toString("base64url");
    await pool.query("UPDATE users SET password_hash = $1 WHERE id = $2", [await hashPassword(pw), u.id]);
    await pool.query("DELETE FROM sessions WHERE user_id = $1", [u.id]);
    await pool.query("DELETE FROM password_resets WHERE user_id = $1", [u.id]);
    console.log(`Temporary password for ${u.email}: ${pw}\nAsk them to change it under Account > Change password.`);
  } else if (cmd === "rp-usage") {
    const one = a ? await user(a) : null;
    const { rows } = await pool.query(`SELECT u.email, count(t.*)::int AS used_this_month FROM users u
      JOIN roleplay_turns t ON t.user_id = u.id AND t.kind IN ('turn','hint') AND t.created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
      WHERE ($1::uuid IS NULL OR u.id = $1) GROUP BY u.email ORDER BY 2 DESC`, [one?.id ?? null]);
    console.log(`Monthly allowance: ${MONTHLY_MESSAGES} messages (owner accounts unlimited).`);
    if (!rows.length) console.log("No role-play messages this month."); else console.table(rows);
  } else if (cmd === "rp-stats") {
    const days = Number(a) > 0 ? Number(a) : null;
    const st = await betaStats({ days });
    const rate = st.thumbs_up + st.thumbs_down ? Math.round(100 * st.thumbs_up / (st.thumbs_up + st.thumbs_down)) + "% helpful" : "no ratings yet";
    console.log(`Role-play ${days ? `last ${days} days` : "so far"}:
  learners ${st.learners}, conversations ${st.conversations}, messages ${st.messages}, hints ${st.hints}, wrap-ups ${st.wrapups}
  cost about $${st.cost_usd.toFixed(2)} (${st.cost_per_message ? `$${st.cost_per_message.toFixed(4)} per message` : "n/a per message"}), tokens in ${st.input_tokens}, out ${st.output_tokens}
  reply time median ${st.latency_p50 ?? "-"} ms, 90% under ${st.latency_p90 ?? "-"} ms; coach failed ${st.coach_failures} times, not needed for ${st.coach_skipped} simple messages
  notes rated 👍 ${st.thumbs_up} / 👎 ${st.thumbs_down} (${rate})`);
  } else if (cmd === "rp-export") {
    const format = a === "json" ? "json" : "csv";
    const days = Number(b) > 0 ? Number(b) : null;
    const rows = await exportRows({ days });
    const file = `roleplay-log-${new Date().toISOString().slice(0, 10)}.${format}`;
    fs.writeFileSync(file, format === "json" ? JSON.stringify(rows, null, 2) : toCsv(rows));
    console.log(`Wrote ${rows.length} rows to ${file}`);
  } else console.log("Commands: password <email> | rp-usage [email] | rp-stats [days] | rp-export csv|json [days]");
} catch (e) { console.error(e.message); process.exitCode = 1; }
finally { await pool.end(); }
