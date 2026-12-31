// The Beginner path's content: every Korean word a learner meets has been taught, and every link points at something real.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LESSON_SCENARIOS, UNITS, lessonCheck, markQuiz, unitById, untaught } from "../server/lessons/lessons.js";

const seed = (f) => JSON.parse(readFileSync(new URL(`../seed/${f}.json`, import.meta.url), "utf8"));
const words = new Set([...seed("words").map((w) => w.key), ...seed("vocab").map((v) => v.hangul)]);
const grammar = new Set(seed("grammar").map((g) => `${g.level}|${g.pattern}`));
const rootWords = seed("root_words"), roots = new Map(seed("roots").map((r) => [r.key, r]));

test("each unit has 15 new words, two grammar points, eight lines and eight questions", () => {
  const seen = new Set();
  for (const u of UNITS) {
    assert.equal(u.words.length, 15, u.id); assert.equal(u.grammar.length, 2); assert.equal(u.dialogue.lines.length, 8); assert.equal(u.quiz.length, 8);
    for (const w of u.words) { assert.ok(!seen.has(w.ko), `${w.ko} is taught twice`); seen.add(w.ko); }
  }
});

test("words, grammar and roots exist in the app's dictionary", () => {
  for (const u of UNITS) {
    for (const w of u.words) if (w.card !== false) assert.ok(words.has(w.ko), w.ko);
    for (const g of u.grammar) for (const r of g.refs) assert.ok(grammar.has(`${r.level}|${r.pattern}`), r.pattern);
    assert.equal(roots.get(u.root.key)?.hanja, u.root.hanja);
    for (const w of u.root.words) assert.ok(rootWords.some((x) => x.root === u.root.key && x.word === w.ko), `${w.ko} is not in the family of ${u.root.key}`);
  }
});

test("examples, conversations and chats use only Korean taught by then", () => {
  for (const u of UNITS) {
    for (const g of u.grammar) for (const e of g.examples) assert.deepEqual(untaught(u.id, e.ko), [], e.ko);
    for (const l of u.dialogue.lines) assert.deepEqual(untaught(u.id, l.ko, (l.gloss || []).map((g) => g.ko)), [], l.ko);
    for (const q of u.quiz) if (q.type === "order") assert.deepEqual(untaught(u.id, q.tokens.join(" ")), []);
  }
  for (const s of LESSON_SCENARIOS) {
    assert.ok(unitById.has(s.unit));
    for (const t of [s.opening, ...s.targets.map((x) => x.ko)]) assert.deepEqual(untaught(s.unit, t), [], t);
  }
});

test("quiz answers are valid and marked correctly", () => {
  for (const u of UNITS) {
    for (const q of u.quiz) if (q.type === "choice") { assert.equal(new Set(q.options).size, 4, q.q); assert.ok(q.answer >= 0 && q.answer < 4); }
    const best = u.quiz.map((q) => (q.type === "order" ? q.tokens : q.answer));
    assert.equal(markQuiz(u, best).score, 8);
    assert.equal(markQuiz(u, best.map(() => null)).score, 0);
    for (const [i, q] of u.quiz.entries()) for (const a of q.also || []) assert.ok(markQuiz(u, best.map((b, j) => (i === j ? a : b))).right[i]);
  }
});

test("the chat's level guard passes taught Korean and catches the rest", () => {
  assert.equal(lessonCheck("u1", "아, 네! 저는 회사원이에요.").tooHard, false);
  assert.equal(lessonCheck("u1", "직업이 무엇인지 말씀해 주시겠어요?").tooHard, true);
  assert.deepEqual(untaught("u1", "커피 주세요."), ["커피", "주세요"]);
  assert.deepEqual(untaught("u3", "커피 주세요."), []);
});
