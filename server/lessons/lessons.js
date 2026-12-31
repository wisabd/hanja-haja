// The Beginner path's content and the checks on it. No database here, so the tests and the role-play agent can both use it.
//   units.json      four Level 1 units: words, phrases, grammar, a conversation, one Hanja root, a quiz
//   scenarios.json  the easy chat at the end of each unit, run by server/roleplay/agent.js (s.unit is set)
import { readFileSync } from "node:fs";

const load = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
export const UNITS = load("./units.json");
export const LESSON_SCENARIOS = load("./scenarios.json");
export const unitById = new Map(UNITS.map((u) => [u.id, u]));
export const PASS = 0.75;                 // share of the quiz that finishes a unit

const upTo = (id) => UNITS.slice(0, UNITS.findIndex((u) => u.id === id) + 1);
const tokens = (s) => String(s).match(/[가-힣]+/g) || [];

// Everything taught up to and including this unit, as text for a prompt
export function lessonKorean(id) {
  const us = upTo(id), list = (f) => us.flatMap(f);
  return [
    `Words: ${list((u) => u.words.map((w) => (w.form ? `${w.ko} (${w.form})` : w.ko))).join(", ")}`,
    `Phrases: ${list((u) => u.phrases.map((p) => p.ko)).join(" / ")}`,
    `Patterns: ${list((u) => u.grammar.map((g) => `${g.ko} (${g.title.toLowerCase()}), as in ${g.examples[0].ko}`)).join("; ")}`,
  ].join("\n");
}

// Small words a character needs to sound human; they carry no lesson content
const GLUE = ["이에요", "예요", "씨", "아", "와", "그래요", "좋아요", "조금", "그리고", "그럼", "도", "뭐", "해요", "하고"];
const TAIL = /^(씨|님|이에요|예요|아요|어요|요|이|가|은|는|을|를|에|하고|도)*$/;
const stems = new Map();
function known(id) {
  if (!stems.has(id)) {
    const s = new Set(GLUE);
    for (const u of upTo(id)) {
      for (const w of u.words) { s.add(w.form || w.ko); if (w.ko.endsWith("다")) s.add(w.ko.slice(0, -1)); else s.add(w.ko); }
      for (const p of u.phrases) tokens(p.ko).forEach((t) => s.add(t));
      for (const g of u.grammar) if (g.ko.startsWith("한 ·")) ["한", "두", "세"].forEach((t) => s.add(t));
      u.names.forEach((n) => s.add(n));
    }
    stems.set(id, s);
  }
  return stems.get(id);
}

// Korean words in the text that the learner hasn't met by this unit. extra: names or words explained on the spot.
export function untaught(id, text, extra = []) {
  const k = new Set([...known(id), ...extra.flatMap(tokens)]);
  return tokens(text).filter((t) => {
    for (let n = t.length; n >= 1; n--) if (k.has(t.slice(0, n)) && TAIL.test(t.slice(n))) return false;
    return true;
  });
}

// Without the characters' names, so 박수진 isn't glossed as 박수 (applause)
export const withoutNames = (id, text) => upTo(id).flatMap((u) => u.names).sort((a, b) => b.length - a.length).reduce((s, n) => s.replaceAll(n, " "), text);

// The level guard for a unit's chat, in the shape of levelCheck() in roleplay/korean.js
export function lessonCheck(id, text) {
  const all = tokens(text).length, off = untaught(id, text), coverage = all ? 1 - off.length / all : 1;
  return { coverage, tooHard: off.length >= 2 && coverage < 0.75, hard: [], unknown: [...new Set(off)] };
}

// picks: one entry per question, an option's index or the ordered words. → { right: [true, false …], score }
export function markQuiz(unit, picks) {
  const same = (a, b) => Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);
  const right = unit.quiz.map((q, i) => (q.type === "order" ? [q.tokens, ...(q.also || [])].some((t) => same(picks[i], t)) : picks[i] === q.answer));
  return { right, score: right.filter(Boolean).length };
}
