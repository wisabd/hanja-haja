// Read anything, against a real Postgres and a stand-in Claude (tools/mock-claude.js), over HTTP like the page does.
//   TEST_DATABASE_URL=postgres://… npm test      (a throwaway database that already holds the content: npm run db:setup)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hide, maskNumbers, sentenceAt } from "../server/read/private.js";

if (!process.env.TEST_DATABASE_URL) { console.log("Set TEST_DATABASE_URL to run the reading tests."); process.exit(0); }
Object.assign(process.env, { DATABASE_URL: process.env.TEST_DATABASE_URL, ANTHROPIC_BASE_URL: "http://localhost:4032", ANTHROPIC_API_KEY: "mock", PORT: "4031", PLAN_SCHEDULER: "off", READ_LOOKUPS_PER_DAY: "2", RESEARCH_LOG: "on", FREE_EMAILS: "", ADMIN_EMAIL: "" });
delete process.env.ANTHROPIC_AUTH_TOKEN;
process.env.AI_DAILY_BUDGET_USD = "off";          // the day's spending is one shared counter; safety.test.js tests the cap

const { pool } = await import("../db/pool.js");
const { analyse, dictionary, joining, partsOf } = await import("../server/read/analyse.js");
const { record } = await import("../server/skills/store.js");
const q = (sql, p) => pool.query(sql, p).then((r) => r.rows);
const root = (f) => fileURLToPath(new URL(`../${f}`, import.meta.url));

let app, mock, sent = [], n = 0;
const emails = [];
before(async () => {
  mock = spawn(process.execPath, [root("tools/mock-claude.js")], { env: { ...process.env, MOCK_PORT: "4033" } });
  await new Promise((ok) => mock.stdout.once("data", ok));
  // stands between the app and the mock, to see exactly what leaves the server
  const spy = http.createServer((req, res) => {
    let raw = ""; req.on("data", (c) => { raw += c; });
    req.on("end", async () => { sent.push(raw); const r = await fetch("http://localhost:4033" + req.url, { method: "POST", body: raw }); res.writeHead(r.status, { "content-type": "application/json" }).end(await r.text()); });
  });
  await new Promise((ok) => spy.listen(4032, ok)); mock.spy = spy;
  app = spawn(process.execPath, [root("server/index.js")], { env: process.env });
  app.stderr.on("data", (b) => process.stderr.write(b));
  for (let i = 0; i < 80; i++) { if ((await fetch("http://localhost:4031/api/health").catch(() => null))?.ok) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("the app did not start");
});
after(async () => {
  app.kill(); mock.kill(); mock.spy.closeAllConnections(); mock.spy.close();
  await q("DELETE FROM users WHERE email = ANY($1)", [emails]);
  await pool.end();
});

async function learner() {
  const email = `read-test-${process.pid}-${n++}@example.com`; emails.push(email);
  const r = await fetch("http://localhost:4031/api/auth/signup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) });
  assert.ok(r.ok, await r.clone().text());
  const cookie = r.headers.get("set-cookie").split(";")[0];
  const [{ id, user_id }] = await q("SELECT l.id, l.user_id FROM learners l JOIN users u ON u.id = l.user_id WHERE u.email = $1", [email]);
  const call = async (method, path, body) => {
    const x = await fetch("http://localhost:4031" + path, { method, headers: { cookie, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: x.status, body: await x.json() };
  };
  return { id, user_id, call };
}
const knows = (l, ...keys) => record(l.id, keys.flatMap((k) => [1, 2, 3].map((i) => ({ key: `t|${k}|${i}`, source: "recall", item: `${k}${i}`, skills: [{ type: "word", key: k, outcome: 1, weight: 1, toRoots: true }] }))));
const get = (r, form) => r.body.words.find((w) => w.form === form);
const forms = async (t) => (await analyse(t)).words.map((w) => w.form);

test("words are found behind their endings", async () => {
  assert.deepEqual(await forms("임차인은 계약 기간이 끝나면 보증금을 돌려받을 수 있다."), ["임차인", "계약", "기간", "끝나다", "보증금", "돌려받다"]);
  assert.deepEqual(await forms("음악을 들으면서 집을 지었는데 추웠다"), ["음악", "듣다", "집", "짓다", "춥다"]);
  const f = await forms("그리고 부모님을 도와줬어요. 최저임금을 인상했다. 퇴실할 때 알려 주세요.");
  for (const w of ["그리고", "도와주다", "알리다"]) assert.ok(f.includes(w), `${w} in ${f}`);
  assert.ok(f.some((x) => x.startsWith("퇴실")), String(f));
  assert.ok(joining("돕").includes("도와") && joining("고르").includes("골라") && joining("마시").includes("마셔"));
});
test("positions survive emoji and line breaks", async () => {
  const t = "😀😀 친구야\n👨‍👩‍👧 저녁에 치킨 먹을래?", { words, spans } = await analyse(t);
  const at = (form) => { const w = words.find((x) => x.form === form), s = spans.find((x) => x.word === w.id); return t.slice(s.start, s.end); };
  assert.equal(at("친구"), "친구"); assert.equal(at("저녁"), "저녁"); assert.equal(at("먹다"), "먹을래");
});
test("Hanja must fit the sound", async () => {
  const d = await dictionary();
  assert.deepEqual(partsOf(d, "퇴실", "退室").map((p) => p.hanja), ["退", "室"]);
  assert.equal(partsOf(d, "퇴실", "學室"), null);
  assert.equal(partsOf(d, "퇴실", "退"), null);
});
test("private details are hidden", () => {
  assert.equal(maskNumbers("5일에 1002-123-456789로 입금"), "5일에 ○○로 입금");
  assert.equal(maskNumbers("010 1234 5678, a.b@c.co.kr, https://x.kr/a?b=1 끝"), "○○, ○○, ○○ 끝");
  assert.equal(maskNumbers("월세 550,000원, 101동 1203호"), "월세 ○○원, ○○동 ○○호");
  assert.equal(hide("홍길동은 간다", [{ start: 0, end: 3 }]), "○○은 간다");
  const t = "앞 문장이다. " + "아주 ".repeat(80) + "긴 문장 " + "정말 ".repeat(80), at = t.indexOf("긴"), s = sentenceAt(t, at, at + 1);
  assert.ok(s.start <= at && s.end > at && s.end - s.start <= 141, JSON.stringify(s));
});

const LEASE = "임대인 홍길동은 퇴실할 때 보증금을 돌려준다. 계좌는 1002-123-456789이다. 입금은 5일에 한다.";
test("know, guess and learn follow the learner's own scores", async () => {
  const l = await learner();
  let r = await l.call("POST", "/api/read", { text: LEASE });
  assert.equal(r.status, 200); assert.equal(r.body.level, "none");
  assert.equal(get(r, "입금").mark, "learn");
  await knows(l, "입학", "요금");
  r = await l.call("POST", "/api/read", { text: LEASE });
  assert.equal(get(r, "입금").mark, "guess");
  assert.deepEqual(get(r, "입금").parts.map((p) => p.via[0]), ["입학", "요금"]);
  await q("INSERT INTO card_reviews (learner_id, word_key, grade, due) VALUES ($1, '입금', 3, current_date)", [l.id]);
  r = await l.call("POST", "/api/read", { text: LEASE });
  assert.equal(get(r, "입금").mark, "know"); assert.equal(get(r, "입금").why, "practised");
  await q("UPDATE card_reviews SET grade = 1 WHERE learner_id = $1", [l.id]);
  r = await l.call("POST", "/api/read", { text: LEASE, level: "II" });
  assert.equal(get(r, "입금").mark, "learn", "a failed card beats the chosen level"); assert.equal(get(r, "보증금").why, "level");
  assert.equal((await l.call("POST", "/api/read", { text: "hello" })).status, 400);
  assert.equal((await l.call("POST", "/api/read", { text: "가".repeat(5001) })).body.error, "too_long");
});

test("Claude gets the missing words only, with private details hidden, a limited number of times", async () => {
  const l = await learner();
  const r = await l.call("POST", "/api/read", { text: LEASE });
  assert.equal(sent.length, 0, "reading a text calls no AI");
  const items = r.body.words.filter((w) => !w.meaning).map((w) => ({ form: w.form, sentence: w.sentence }));
  assert.ok(items.some((x) => x.form === "임대인"));
  // even if the page sent the raw text, the server hides it again
  const a = await l.call("POST", "/api/read/lookup", { level: "none", items: [...items, { form: "계좌", sentence: "홍길동 계좌는 1002-123-456789이다" }] });
  assert.equal(a.status, 200); assert.equal(a.body.left, 1);
  assert.equal(a.body.words.find((w) => w.form === "임대인").meaning, "landlord");
  assert.equal(a.body.words.find((w) => w.form === "임대인").hanja, "賃貸人");
  assert.equal(sent.length, 1); assert.doesNotMatch(sent[0], /홍길동|456789/);
  await l.call("POST", "/api/read/lookup", { items });
  assert.equal((await l.call("POST", "/api/read/lookup", { items })).status, 429);
  assert.equal(sent.length, 2);
});

test("nothing of the text is stored; cards keep only what was asked for", async () => {
  const l = await learner(), other = await learner();
  const r = await l.call("POST", "/api/read", { text: LEASE });
  const item = (form, extra) => { const w = get(r, form); return { key: w.key, form, sentence: w.sentence, ...extra }; };
  let c = await l.call("POST", "/api/read/cards", { keep: false, items: [item("보증금"), item("임대인", { meaning: "landlord", hanja: "賃貸人" })] });
  assert.deepEqual(c.body.keys, ["보증금", "read:임대인"]);
  let cards = (await l.call("GET", "/api/read/cards")).body;
  assert.equal(cards.length, 1); assert.equal(cards[0].sentence, null); assert.ok(cards[0].roots.length);
  await l.call("POST", "/api/read/cards", { keep: true, items: [item("보증금", { sentence: "홍길동 보증금 1002-123-456789" })] });
  cards = (await l.call("GET", "/api/read/cards")).body;
  assert.equal(cards.find((x) => x.key === "보증금").sentence, "○○ 보증금 ○○");
  assert.equal((await l.call("POST", "/api/read/cards", { items: [{ key: "read:다른", form: "임대인", meaning: "x" }] })).status, 400);
  assert.deepEqual((await other.call("GET", "/api/read/cards")).body, []);
  assert.deepEqual((await l.call("GET", "/api/my-words")).body.map((x) => x.word_key).sort(), ["read:임대인", "보증금"].sort());
  assert.ok((await l.call("POST", "/api/read", { text: LEASE })).body.words.find((w) => w.form === "임대인").meaning, "a word looked up before keeps its meaning");
  await l.call("DELETE", "/api/read/cards/" + encodeURIComponent("read:임대인"), {});
  assert.deepEqual((await l.call("GET", "/api/my-words")).body.map((x) => x.word_key), ["보증금"]);
  await new Promise((ok) => setTimeout(ok, 200));
  const log = await q("SELECT path, detail FROM activity_log WHERE user_id = $1 AND path LIKE '/api/read%'", [l.user_id]);
  assert.ok(log.length >= 5); assert.ok(log.every((x) => x.detail === null), "the activity log holds no text");
});
