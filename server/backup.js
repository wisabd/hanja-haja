// Daily encrypted backup of everything learners own, to a private storage bucket (Cloudflare R2, or anything that speaks
// the S3 API). Off unless all four BACKUP_ settings are set. Setting up and restoring: docs/GUIDE.md section 19.
//   daily/2027-01-02.hhb   one file a day (UTC), kept for KEEP_DAYS
//   deleted/<account id>   left when an account is deleted, so that restoring an older file doesn't bring it back
// Written with plain SQL rather than pg_dump, which refuses a database newer than itself. The tables come from
// db/schema.sql and the content from seed/, so a file holds only the rows that exist nowhere else.
import crypto from "node:crypto";
import { createInterface } from "node:readline";
import { PassThrough, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createGunzip, createGzip } from "node:zlib";
import { AwsClient } from "aws4fetch";
import { pool } from "../db/pool.js";
import { notifyOwner } from "./mail.js";

export const KEEP_DAYS = 14;        // public/privacy.html promises this: change both languages there first
const DAY = 86400e3, HOUR = 3600e3;

// Every table is saved unless it is named here, so a new one can't be forgotten.
const CONTENT = ["roots", "words", "word_parts", "root_words", "phrases", "grammar_patterns", "grammar_examples", "exam_questions", "question_skills", "app_meta"];   // loaded from seed/
const SHORT_LIVED = ["sessions", "password_resets", "message_holds"];      // after a restore everyone signs in again
const SKIP = [...CONTENT, ...SHORT_LIVED];

// ------------------------------------------------------------ bucket
const settings = () => {
  const { BACKUP_BUCKET_URL: url, BACKUP_ACCESS_KEY_ID: id, BACKUP_SECRET_ACCESS_KEY: secret, BACKUP_PASSPHRASE: passphrase } = process.env;
  return url && id && secret && passphrase ? { url: url.trim().replace(/\/+$/, ""), id: id.trim(), secret: secret.trim(), passphrase: passphrase.trim() } : null;
};
export const backupsOn = () => !!settings();
const needSettings = () => { const s = settings(); if (!s) throw new Error("Set BACKUP_BUCKET_URL, BACKUP_ACCESS_KEY_ID, BACKUP_SECRET_ACCESS_KEY and BACKUP_PASSPHRASE first (docs/GUIDE.md section 19)."); return s; };

async function bucket(method, path, body) {
  const s = needSettings();
  const aws = new AwsClient({ accessKeyId: s.id, secretAccessKey: s.secret, service: "s3", region: "auto", retries: 3 });
  const r = await aws.fetch(`${s.url}${path}`, { method, body, signal: AbortSignal.timeout(5 * 60_000) });
  if (!r.ok && !(method === "DELETE" && r.status === 404)) throw new Error(`The backup bucket answered ${r.status} to ${method}: ${(await r.text()).slice(0, 300)}`);
  return r;
}
async function list(prefix) {
  const keys = [];
  for (let token = ""; ;) {
    const xml = await (await bucket("GET", `?list-type=2&prefix=${encodeURIComponent(prefix)}${token && `&continuation-token=${encodeURIComponent(token)}`}`)).text();
    for (const [, item] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const get = (tag) => item.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1];
      keys.push({ key: get("Key"), size: Number(get("Size")), at: new Date(get("LastModified")) });
    }
    token = xml.match(/<NextContinuationToken>([^<]*)</)?.[1];
    if (!token) return keys;
  }
}
export const listBackups = async () => (await list("daily/")).sort((a, b) => a.key.localeCompare(b.key));

// ------------------------------------------------------------ file: "HHB1", salt, iv, then gzip inside AES-256-GCM, then the tag
const MAGIC = Buffer.from("HHB1"), HEAD = 4 + 16 + 12, TAG = 16;
const keyFrom = (passphrase, salt) => promisify(crypto.scrypt)(passphrase, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 2 ** 20 });
const quote = (name) => `"${name.replaceAll('"', '""')}"`;

// The tables to save, each after the tables it points to
async function tables(db) {
  const { rows } = await db.query(`SELECT c.relname AS name,
      (SELECT array_agg(a.attname::text ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '') AS columns,
      ARRAY(SELECT DISTINCT p.relname::text FROM pg_constraint k JOIN pg_class p ON p.oid = k.confrelid WHERE k.conrelid = c.oid AND k.contype = 'f' AND k.confrelid <> c.oid) AS needs
    FROM pg_class c WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND c.relname <> ALL($1) ORDER BY 1`, [SKIP]);
  const out = [], left = new Map(rows.map((t) => [t.name, t]));
  while (left.size) {
    const ready = [...left.values()].filter((t) => !t.needs.some((n) => left.has(n)));
    if (!ready.length) throw new Error(`Tables point at each other in a circle: ${[...left.keys()]}`);
    for (const t of ready) { out.push(t); left.delete(t.name); }
  }
  return out;
}

// One JSON value per line: the header, then for each table its name and columns followed by its rows, then the row counts
async function* lines(db, at, counts) {
  yield `${JSON.stringify({ format: 1, at })}\n`;
  for (const t of await tables(db)) {
    yield `${JSON.stringify({ table: t.name, columns: t.columns })}\n`;
    counts[t.name] = 0;
    await db.query(`DECLARE saved NO SCROLL CURSOR FOR SELECT to_jsonb(t)::text AS row FROM ${quote(t.name)} t`);
    for (;;) {
      const { rows } = await db.query("FETCH 500 FROM saved");
      if (!rows.length) break;
      counts[t.name] += rows.length;
      yield rows.map((r) => `[${r.row}]\n`).join("");
    }
    await db.query("CLOSE saved");
  }
  yield `${JSON.stringify({ end: true, counts })}\n`;
}

// → { file, counts }. Everything is read as it was at one moment, while the app keeps running.
export async function makeBackup(passphrase, at = new Date()) {
  if (passphrase.length < 20) throw new Error("BACKUP_PASSPHRASE must be at least 20 characters.");
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", await keyFrom(passphrase, salt), iv);
  const parts = [MAGIC, salt, iv], counts = {}, db = await pool.connect();
  let failed;
  try {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await pipeline(Readable.from(lines(db, at, counts)), createGzip(), cipher, async (out) => { for await (const b of out) parts.push(b); });
    await db.query("COMMIT");
  } catch (e) { failed = e; throw e; } finally { db.release(failed); }      // after a failure the connection is closed, not reused
  return { file: Buffer.concat([...parts, cipher.getAuthTag()]), counts };
}

// Puts a file's rows into the database `db` is connected to, which must be set up (npm run db:prepare) and hold no learner
// data. All or nothing: a wrong passphrase, a damaged file or a missing row leaves the database as it was.
export async function loadBackup(db, file, passphrase) {
  if (file.length < HEAD + TAG || !file.subarray(0, 4).equals(MAGIC)) throw new Error("This is not a 한자하자 backup file.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", await keyFrom(passphrase, file.subarray(4, 20)), file.subarray(20, HEAD));
  decipher.setAuthTag(file.subarray(-TAG));
  // Check the whole file before using any of it: GCM only says at the end whether the contents can be trusted.
  const packed = [];
  try { for await (const b of Readable.from([file.subarray(HEAD, -TAG)]).pipe(decipher)) packed.push(b); }
  catch { throw new Error("The backup could not be opened: the passphrase is wrong, or the file is damaged."); }
  const counts = {}, known = new Map((await tables(db)).map((t) => [t.name, t.columns]));
  let header, table, columns, batch = [], ended = false;
  const flush = async () => {
    if (!batch.length) return;
    const cols = columns.map(quote).join(", ");
    await db.query(`INSERT INTO ${quote(table)} (${cols}) SELECT ${cols} FROM jsonb_populate_recordset(NULL::${quote(table)}, $1::jsonb)`, [`[${batch.join(",")}]`]);
    counts[table] += batch.length; batch = [];
  };
  await db.query("BEGIN");
  try {
    for (const name of known.keys()) if ((await db.query(`SELECT 1 FROM ${quote(name)} LIMIT 1`)).rowCount) throw new Error(`The database already has rows in "${name}". Restore into a new, empty one.`);
    const text = new PassThrough();
    const unpacked = pipeline(Readable.from(packed), createGunzip(), text);
    unpacked.catch(() => {});       // reported by the await below
    for await (const line of createInterface({ input: text, crlfDelay: Infinity })) {
      if (line[0] === "[") { batch.push(line.slice(1, -1)); if (batch.length >= 500) await flush(); continue; }
      await flush();
      const o = JSON.parse(line);
      if (o.format) { if (o.format !== 1) throw new Error(`Unknown backup format ${o.format}.`); header = o; }
      else if (o.table) {
        const now = known.get(o.table), gone = o.columns.filter((c) => !now?.includes(c));
        if (gone.length) throw new Error(`This version of the app has no "${o.table}" column(s) ${gone.join(", ")}. Restore with the code from the day of the backup, then update.`);
        ({ table, columns } = o); counts[table] = 0;
      } else if (o.end) {
        for (const [t, n] of Object.entries(o.counts)) if (counts[t] !== n) throw new Error(`"${t}" should have ${n} rows but ${counts[t] ?? 0} were restored.`);
        ended = true;
      }
    }
    await unpacked;
    if (!header || !ended) throw new Error("The backup file is incomplete.");
    // Numbered ids carry on after the highest one restored
    const { rows: ids } = await db.query(`SELECT c.relname AS name, a.attname AS col, pg_get_serial_sequence(quote_ident(c.relname), a.attname) AS seq
      FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE c.relname = ANY($1) AND c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND pg_get_serial_sequence(quote_ident(c.relname), a.attname) IS NOT NULL`, [[...known.keys()]]);
    for (const { name, col, seq } of ids) await db.query(`SELECT setval($1, COALESCE((SELECT max(${quote(col)}) FROM ${quote(name)}), 0) + 1, false)`, [seq]);
    await db.query("COMMIT");
  } catch (e) { await db.query("ROLLBACK").catch(() => {}); throw e; }
  return { at: new Date(header.at), counts };
}

// ------------------------------------------------------------ every day
const dayOf = (d) => d.toISOString().slice(0, 10);

// Saves today's file if there isn't one yet, and deletes what is too old. Safe to call at any time.
export async function runBackup({ now = new Date(), force = false } = {}) {
  const s = needSettings(), key = `daily/${dayOf(now)}.hhb`;
  // Old files first: the time limit is a promise to learners, so it must hold even when today's backup fails.
  const files = await listBackups(), oldest = dayOf(new Date(now - (KEEP_DAYS - 1) * DAY));
  for (const f of files) if (f.key.slice(6, 16) < oldest) await bucket("DELETE", `/${f.key}`);
  for (const f of await list("deleted/")) if (now - f.at > (KEEP_DAYS + 1) * DAY) await bucket("DELETE", `/${f.key}`);      // no file can hold that account any more
  if (!force && files.some((f) => f.key === key)) return null;
  const { file, counts } = await makeBackup(s.passphrase, now);
  await bucket("PUT", `/${key}`, file);
  return { key, size: file.length, counts };
}

export async function readBackup(key) {
  const files = await listBackups();
  const f = key ? files.find((x) => x.key === key || x.key === `daily/${key}.hhb`) : files.at(-1);
  if (!f) throw new Error(key ? `There is no backup called ${key}.` : "There are no backups yet.");
  return { key: f.key, file: Buffer.from(await (await bucket("GET", `/${f.key}`)).arrayBuffer()) };
}

// Called once an account is gone from the database. Holds only the account's random id.
export async function rememberDeleted(userId) {
  if (!backupsOn()) return;
  try { await bucket("PUT", `/deleted/${userId}`, "-"); }
  catch (e) {
    console.error("backup, deleted account:", e.message);
    notifyOwner("A deleted account is not noted in the backups", `<p>Account ${userId} was deleted, but the backup bucket couldn't be told. If you restore a backup in the next ${KEEP_DAYS} days, delete this account again.</p>`,
      `Account ${userId} was deleted, but the backup bucket couldn't be told. If you restore a backup in the next ${KEEP_DAYS} days, delete this account again.`);
  }
}
export const deletedAccounts = async () => (await list("deleted/")).map((f) => f.key.slice(8));

export function startBackups() {
  if (!backupsOn()) return;
  let busy = false, told = "";
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const done = await runBackup();
      if (done) console.log(`Backup saved: ${done.key}, ${Math.ceil(done.size / 1024)} KB, ${done.counts.users} accounts`);
    } catch (e) {
      console.error("backup:", e);
      const today = dayOf(new Date());
      if (told !== today) {       // one email a day; it keeps trying every hour
        told = today;
        const text = `Today's backup of 한자하자 failed. The app will try again every hour. If you get this email again tomorrow, look at the log on Render.\n\n${e.message}`;
        notifyOwner("The daily backup failed", `<p>${text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c])).replaceAll("\n", "<br>")}</p>`, text);
      }
    } finally { busy = false; }
  };
  setTimeout(tick, 60_000).unref();
  setInterval(tick, HOUR).unref();
}
