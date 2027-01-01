// Backups from the command line (docs/GUIDE.md section 19):
//   npm run backup -- list              the saved files
//   npm run backup -- now               save one now, replacing today's
//   npm run backup -- restore [date]    put the newest file (or 2027-01-02) into DATABASE_URL, which must be a new database
import { pool } from "../db/pool.js";
import { deletedAccounts, listBackups, loadBackup, readBackup, runBackup } from "../server/backup.js";
import { eraseAccount } from "../server/auth.js";

const [cmd, date] = process.argv.slice(2);
const kb = (n) => `${Math.ceil(n / 1024)} KB`;
try {
  if (cmd === "list") {
    const files = await listBackups();
    console.log(files.length ? files.map((f) => `${f.key.slice(6, 16)}   ${kb(f.size)}`).join("\n") : "There are no backups yet.");
  } else if (cmd === "now") {
    const done = await runBackup({ force: true });
    console.log(`Saved ${done.key} (${kb(done.size)}, ${done.counts.users} accounts).`);
  } else if (cmd === "restore") {
    const gone = await deletedAccounts();      // read first: without this list nothing may be restored
    const { key, file } = await readBackup(date);
    const db = await pool.connect();
    try {
      console.log(`Restoring ${key} into ${new URL(process.env.DATABASE_URL).host} …`);
      const { at, counts } = await loadBackup(db, file, process.env.BACKUP_PASSPHRASE.trim());
      const { rows } = await db.query("SELECT u.id, u.email, l.id AS learner_id FROM users u LEFT JOIN learners l ON l.user_id = u.id WHERE u.id::text = ANY($1)", [gone]);
      for (const u of rows) await eraseAccount(db, u);
      console.log(`Done: everything as it was at ${at.toISOString()}. ${counts.users} accounts, ${Object.values(counts).reduce((a, b) => a + b, 0)} rows.`);
      if (rows.length) console.log(`${rows.length} account(s) that were deleted after this backup have been deleted again.`);
    } finally { db.release(); }
  } else console.log("Use: npm run backup -- list | now | restore [date]");
} catch (e) { console.error(e.message); process.exitCode = 1; }
finally { await pool.end(); }
