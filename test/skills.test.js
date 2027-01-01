// The learner model. The arithmetic runs anywhere; the rest needs a throwaway database that holds the content:
//   TEST_DATABASE_URL=postgres://… npm test
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DAY, mastery, read, status, update } from "../server/skills/model.js";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || "postgres://not-used";       // never the real database
process.env.AI_DAILY_BUDGET_USD = "off";          // the day's spending is one shared counter; safety.test.js tests the cap
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);

test("the score: unknown at 0.5, moves with evidence, fades with time", () => {
  assert.deepEqual(read(null, 0), { mastery: 0.5, evidence: 0 });
  assert.equal(status(read(null, 0)), "unsure");
  let s = null;
  for (let i = 0; i < 3; i++) s = update(s, { outcome: 1, weight: 1, at: i * DAY });
  assert.ok(read(s, 2 * DAY).mastery > 0.75);
  assert.equal(status(read(s, 2 * DAY)), "strong");
  near(read(s, 32 * DAY).evidence, read(s, 2 * DAY).evidence / 2);
  assert.equal(status(read(s, 200 * DAY)), "unsure");
  near(mastery(1, 1), 0.5);
});

test("the order evidence arrives in doesn't matter", () => {
  const ev = [[1, 0.5, 0], [0, 1, 9], [0.5, 0.3, 20], [1, 1, 41]].map(([outcome, weight, d]) => ({ outcome, weight, at: d * DAY }));
  const a = ev.reduce((s, e) => update(s, e), null), b = [ev[3], ev[0], ev[2], ev[1]].reduce((s, e) => update(s, e), null);
  near(a.good, b.good); near(a.bad, b.bad); assert.equal(a.at, b.at);
});

const { replay, score } = await import("../server/skills/evaluate.js");
test("the check: on made-up learners whose true skill is known, the scores are calibrated and beat the learner's average", () => {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const rows = [];
  for (let l = 0; l < 40; l++) {
    const truth = Array.from({ length: 25 }, rnd);
    for (let i = 0; i < 300; i++) {
      const k = Math.floor(rnd() * 25), at = i * 60e3;
      rows.push({ learner_id: l, event_key: `${i}`, source: "recall", skill_type: "word", skill_key: `${k}`, outcome: rnd() < truth[k] ? 1 : 0, weight: 1, direct: true, repeat: false, at });
    }
  }
  const s = score(replay(rows));
  assert.ok(s.judged > 10000 && s.brier < s.baseline * 0.8, `${s.brier} against ${s.baseline}`);
  for (const b of s.bins.filter((x) => x.n > 200)) near(b.predicted, b.right, 0.05);
});

describe("with a database", { skip: !process.env.TEST_DATABASE_URL && "set TEST_DATABASE_URL" }, () => {
  if (!process.env.TEST_DATABASE_URL) return;
  const PORT = 4021, base = `http://localhost:${PORT}`;
  let pool, ev, store, history, evaluate, grammar, server, mock, cookie, learner, userId;
  const q = (sql, p) => pool.query(sql, p).then((r) => r.rows);
  const skill = async (type, key, id = learner) => (await q("SELECT good, bad, last_seen FROM learner_skills WHERE learner_id = $1 AND skill_type = $2 AND skill_key = $3", [id, type, key]))[0];
  const call = async (method, path, body) => { const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", cookie }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const settled = async (fn) => { for (let i = 0; i < 60; i++) { const v = await fn(); if (v) return v; await new Promise((ok) => setTimeout(ok, 50)); } throw new Error("never happened"); };
  const today = new Date().toISOString().slice(0, 10);
  const newLearner = async () => {
    const [u] = await q("INSERT INTO users (email, password_hash, pay_code) VALUES ($1, 'x', $1) RETURNING id", [`skills-test-${process.pid}-${Math.random()}`]);
    return { user: u.id, id: (await q("INSERT INTO learners (user_id) VALUES ($1) RETURNING id", [u.id]))[0].id };
  };

  before(async () => {
    ({ pool } = await import("../db/pool.js"));
    [ev, store, history, evaluate, grammar] = await Promise.all(["evidence", "store", "history", "evaluate", "grammar"].map((f) => import(`../server/skills/${f}.js`)));
    const start = (file, env, ready) => new Promise((ok, no) => {
      const p = spawn(process.execPath, [fileURLToPath(new URL(file, import.meta.url))], { env: { ...process.env, ...env } });
      p.stdout.on("data", (d) => String(d).includes(ready) && ok(p)); p.stderr.on("data", (d) => process.stderr.write(d)); p.on("exit", (c) => no(new Error(`${file} stopped (${c})`)));
    });
    mock = await start("../tools/mock-claude.js", { MOCK_PORT: "4020", MOCK_DELAY: "5" }, "4020");
    server = await start("../server/index.js", { PORT: String(PORT), ANTHROPIC_BASE_URL: "http://localhost:4020", ANTHROPIC_API_KEY: "mock", ANTHROPIC_AUTH_TOKEN: "", PLAN_SCHEDULER: "off", RESEND_API_KEY: "" }, "is running");
    const r = await fetch(`${base}/api/auth/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: `skills-test-${process.pid}@example.com`, password: "long enough" }) });
    cookie = r.headers.get("set-cookie").split(";")[0];
    learner = (await call("GET", "/api/auth/me")).body.user.learnerId;
    userId = (await q("SELECT user_id FROM learners WHERE id = $1", [learner]))[0].user_id;
  });
  after(async () => {
    server?.kill(); mock?.kill();
    await q("DELETE FROM users WHERE email LIKE $1", [`skills-test-${process.pid}%`]);
    await pool.end();
  });

  test("a flashcard counts for the word and a little for its roots, once", async () => {
    const put = (g, n) => call("PUT", `/api/learners/${learner}/reviews/${encodeURIComponent("가격")}`, { g, ivl: 3, due: today, n });
    await put(3, 1);
    near((await skill("word", "가격")).good, 0.5);
    near((await skill("root", "가-價")).good, 0.15);
    await put(3, 1);                                                        // the same grade sent again
    near((await skill("word", "가격")).good, 0.5, 1e-4);
    await put(1, 2);                                                        // seen again minutes later: a quarter
    near((await skill("word", "가격")).bad, 0.125, 1e-4);
    const rows = await q("SELECT predicted, repeat FROM learner_evidence WHERE learner_id = $1 AND skill_type = 'word' ORDER BY id", [learner]);
    near(rows[0].predicted, 0.5); near(rows[1].predicted, 1.5 / 2.5, 1e-4); assert.equal(rows[1].repeat, true);
  });

  test("Recall uses what was typed, not the grade", async () => {
    const v = (g) => ({ g, ivl: 3, due: today, n: 1, first: today, last: today });
    await call("POST", `/api/learners/${learner}/recall`, { items: { "produce|가게": v(3) }, detail: { right: false, hint: false } });
    near((await skill("word", "가게")).bad, 1);
    await call("POST", `/api/learners/${learner}/recall`, { items: { "root|학-學": v(2) }, detail: { share: 0.5, found: ["학교", "없는말"], missed: ["학생"] } });
    const root = await skill("root", "학-學");
    near(root.good, 0.5); near(root.bad, 0.5);                             // its words are not added on top
    near((await skill("word", "학교")).good, 1); near((await skill("word", "학생")).bad, 0.3);
    assert.equal(await skill("word", "없는말"), undefined);
  });

  test("a TOPIK answer counts for what the question tests", async () => {
    const [{ answer }] = await q("SELECT answer FROM exam_questions WHERE id = '37R3'");
    const send = (id, c, t) => call("PUT", `/api/learners/${learner}/practice/${id}`, { c, t });
    const t = Date.now() - 1000;
    await send("37R3", answer, t); await send("37R3", answer, t);
    near((await skill("grammar", "II|-는 바람에")).good, 0.25, 1e-4); near((await skill("grammar", "II|-(으)ㄴ/는 탓에")).good, 0.25, 1e-4);
    await send("35R30", 1, t);                                             // reading as a whole: no link, no evidence
    assert.equal((await q("SELECT 1 FROM learner_evidence WHERE learner_id = $1 AND item = '35R30'", [learner])).length, 0);
  });

  test("every link points at a real question, word and pattern, and shares add up to 1 at most", async () => {
    assert.deepEqual(await q(`SELECT * FROM question_skills s WHERE NOT EXISTS (SELECT 1 FROM exam_questions e WHERE e.id = question_id AND answer IS NOT NULL)
      OR (skill_type = 'word' AND NOT EXISTS (SELECT 1 FROM words w WHERE w.key = skill_key))
      OR (skill_type = 'grammar' AND NOT EXISTS (SELECT 1 FROM grammar_patterns g WHERE g.level || '|' || g.pattern = skill_key))`), []);
    assert.deepEqual(await q("SELECT question_id FROM question_skills GROUP BY 1 HAVING sum(share) > 1.011"), []);
    assert.ok((await q("SELECT skill_key FROM question_skills WHERE skill_type = 'grammar'")).every((r) => grammar.canonical(r.skill_key) === r.skill_key));
  });

  test("role-play: mistakes, correct use, copied lines", async () => {
    const good = { grammatical: true, socially_appropriate: true, issues: [], grammar_points: [] };
    const of = (list, type) => Object.fromEntries(list.filter((x) => x.type === type).map((x) => [x.key, x.outcome]));
    const text = "교수님, 과제가 많기 때문에 시간이 부족합니다";
    let s = await ev.messageSkills({ text, note: good, speech: "hapsyo" });
    assert.deepEqual(of(s, "politeness"), { hapsyo: 1 });
    assert.equal(of(s, "grammar")["II|-기 때문에"], 1);
    assert.equal(of(s, "word")["시간"], 1);
    s = await ev.messageSkills({ text, note: good, speech: "hapsyo", earlier: ["시간이 없기 때문에 못 갑니다"] });
    assert.equal(of(s, "word")["시간"], undefined); assert.equal(of(s, "grammar")["II|-기 때문에"], undefined);
    assert.deepEqual(await ev.messageSkills({ text, note: good, speech: "hapsyo", hints: [`${text}.`] }), []);
    assert.deepEqual(await ev.messageSkills({ text, note: { ...good, fallback: true }, speech: "hapsyo" }), []);
    assert.deepEqual(of(await ev.messageSkills({ text: "네.", note: good, speech: "haeyo" }), "politeness"), {});
    s = await ev.messageSkills({ text: "교수님, 시간이 있어?", speech: "hapsyo",
      note: { grammatical: true, socially_appropriate: false, issues: [{ type: "speech_level", quote: "시간이 있어?" }, { type: "conjugation", quote: "있어" }], grammar_points: ["-는데요", "-(으)시-"] } });
    assert.deepEqual(of(s, "politeness"), { hapsyo: 0 });
    assert.deepEqual(of(s, "grammar"), { "II|-(으)ㄴ/는데(요)": 0 });
    assert.equal(of(s, "word")["시간"], undefined, "quoted in an issue: no credit");
  });

  test("a role-play message and a group message reach the model through the API", async () => {
    const say = async (kind, start) => {
      const { body } = await call("POST", `/api/${kind}/sessions`, start);
      const r = await call("POST", `/api/${kind}/sessions/${body.session.id}/turn`, { text: "안녕하세요, 오늘 시간이 있어요?" });
      assert.equal(r.status, 200);
      return settled(async () => (await q("SELECT skill_key, outcome FROM learner_evidence WHERE item = $1 AND skill_type = 'politeness'", [body.session.id]))[0]);
    };
    assert.ok(["haeyo", "haeyo_hon", "hapsyo", "banmal"].includes((await say("roleplay", { scenarioId: "cafe-order", level: 3 })).skill_key));
    assert.ok(await say("scenes", { sceneId: "group-cafe-friends", level: 3 }));
  });

  test("earlier activity is brought in from the logs, once, and gives what live answers would have", async () => {
    await settled(async () => (await q("SELECT 1 FROM activity_log WHERE user_id = $1 AND path LIKE '%/practice/35R30'", [userId]))[0]);
    const state = () => q("SELECT skill_type, skill_key, good, bad FROM learner_skills WHERE learner_id = $1 ORDER BY 1, 2", [learner]);
    const live = await state();
    assert.ok(live.length > 5);
    await history.catchUp({ all: true });
    assert.deepEqual(await state(), live, "everything was already counted");
    await q("DELETE FROM learner_evidence WHERE learner_id = $1", [learner]); await q("DELETE FROM learner_skills WHERE learner_id = $1", [learner]);
    await history.catchUp({ all: true });
    const again = await state();
    assert.deepEqual(again.map((x) => x.skill_key), live.map((x) => x.skill_key));
    again.forEach((x, i) => { near(x.good, live[i].good, 1e-3); near(x.bad, live[i].bad, 1e-3); });
    assert.equal((await q("SELECT 1 FROM learner_evidence WHERE learner_id = $1 AND predicted IS NOT NULL", [learner])).length, 0);
  });

  test("many answers at once, out of order, equal one by one, a rebuild, and the JS replay", async () => {
    const a = await newLearner(), b = await newLearner(), words = ["학교", "학생", "가격", "가게"];
    const events = Array.from({ length: 60 }, (_, i) => ev.cardEvent(words[i % 4], 1 + (i * 7) % 4, i, new Date(Date.now() - (60 - i) * 0.9 * DAY)));
    await store.record(a.id, events);
    for (const e of [...events].reverse()) await store.record(b.id, [e]);
    const all = (id) => q("SELECT skill_type, skill_key, good, bad FROM learner_skills WHERE learner_id = $1 ORDER BY 1, 2", [id]);
    const one = await all(a.id), two = await all(b.id);
    const same = (x, y) => { assert.equal(x.length, y.length); x.forEach((r, i) => { near(r.good, y[i].good); near(r.bad, y[i].bad); }); };
    same(one, two);
    await store.rebuild();
    same(await all(a.id), one);
    // predictions saved one at a time are the ones the check works out again
    const c = await newLearner();
    for (const e of events) await store.record(c.id, [e]);
    const saved = await q("SELECT predicted FROM learner_evidence WHERE learner_id = $1 AND direct AND NOT repeat ORDER BY created_at", [c.id]);
    const played = evaluate.replay((await evaluate.loadEvidence()).filter((r) => r.learner_id === c.id));
    assert.equal(saved.length, played.length);
    saved.forEach((r, i) => near(r.predicted, played[i].predicted));
  });

  test("answers arriving together are all counted", async () => {
    const l = await newLearner();
    await Promise.all(Array.from({ length: 12 }, (_, i) => store.record(l.id, [ev.cardEvent("학교", 3, i, new Date(Date.now() - (i + 1) * DAY))])));
    const s = await skill("word", "학교", l.id);
    near(s.good, Array.from({ length: 12 }, (_, i) => 0.5 * 0.5 ** (i / 30)).reduce((x, y) => x + y), 1e-4);
  });

  test("the page's data and the owner's gate", async () => {
    const { body } = await call("GET", "/api/skills");
    assert.equal(body.word.weakest[0].key, "가게");
    assert.ok(body.politeness.all.length >= 1);
    assert.equal((await fetch(`${base}/api/skills`)).status, 401);
    assert.equal((await fetch(`${base}/admin/usage/skills`, { headers: { cookie } })).status, 403);
  });
});
