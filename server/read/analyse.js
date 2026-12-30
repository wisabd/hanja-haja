// Finds the words of any Korean text and matches them to the app's dictionary. No AI service is called: garu-ko, a
// small Korean analyser, runs inside this server and splits 돌려받을 into 돌려받 + 을.
//
// analyse(text) → { words, spans }
//   words  one entry per different word: { id, key?, form, meaning?, level?, hanja?, parts?, kind }
//          kind 'dict' = in the dictionary, 'new' = not in it. parts = [{ surface, hanja?, root?, gloss? }]
//   spans  where they stand: { start, end, word } with string offsets into text
import { readFile } from "node:fs/promises";
import { Garu } from "garu-ko";
import { pool } from "../../db/pool.js";

const NOUN = new Set(["NNG", "NNP", "NNB", "NR", "NP", "XR", "XPN", "XSN"]);
const OTHER = new Set(["MAG", "MAJ", "MM", "IC"]);
const VERB = new Set(["VV", "VA", "VCN"]);
const MAKES_VERB = new Set(["XSV", "XSA"]);
// grammar rather than vocabulary: they would only add noise to the page
const SKIP = new Set(["것", "거", "수", "데", "바", "지", "줄", "뿐", "만", "등", "적", "리", "채", "듯", "씨", "님", "들", "때문", "이", "그", "저", "한", "하다", "되다", "있다", "없다", "아니다", "같다", "않다", "대하다", "관하다"]);
const HANGUL = /^[가-힣]+$/;

// ------------------------------------------------------------------ dictionary
// 돕 → 도와, 먹 → 먹어: the form a verb takes before 주다, 지다, 보다 …, to see 돕다 in 도와주다. Irregular stems give
// their regular form as well; the wrong one matches nothing.
const J = (c, v, f = 0) => String.fromCodePoint(0xac00 + c * 588 + v * 28 + f);
export function joining(stem) {
  const head = stem.slice(0, -1), n = stem.codePointAt(stem.length - 1) - 0xac00;
  if (n < 0 || n > 11171) return [];
  const c = Math.floor(n / 588), v = Math.floor(n / 28) % 21, f = n % 28;
  const bright = v === 0 || v === 8, a = bright ? "아" : "어", out = [];
  if (f) {
    out.push(stem + a);
    if (f === 17) out.push(head + J(c, v) + (stem === "돕" || stem === "곱" ? "와" : "워"));      // ㅂ: 줍 → 주워
    if (f === 7) out.push(head + J(c, v, 8) + a);                                                  // ㄷ: 걷 → 걸어
    if (f === 19) out.push(head + J(c, v) + a);                                                    // ㅅ: 짓 → 지어
  } else if (stem.endsWith("하")) out.push(head + "해", stem + "여");
  else if (v === 8) out.push(head + J(c, 9), stem + "아");                                         // 보 → 봐
  else if (v === 13) out.push(head + J(c, 14), stem + "어");                                       // 주 → 줘
  else if (v === 20) out.push(head + J(c, 6), stem + "어");                                        // 마시 → 마셔
  else if (v === 18) {                                                                             // 쓰 → 써, 모으 → 모아, 고르 → 골라
    const p = head ? head.codePointAt(head.length - 1) - 0xac00 : -1, pv = p >= 0 ? Math.floor(p / 28) % 21 : -1, up = pv === 0 || pv === 8;
    out.push(head + J(c, up ? 0 : 4));
    if (c === 5 && p >= 0 && p % 28 === 0) out.push(stem.slice(0, -2) + String.fromCodePoint(0xac00 + p + 8) + J(5, up ? 0 : 4));
  } else out.push(stem, stem + a);
  return out;
}
const HELPERS = ["주", "지", "보", "버리", "놓", "두", "내", "오", "가", "드리", "나", "있"];

let ready = null;
const load = async () => {
  const [garu, { rows }, { rows: parts }, list] = await Promise.all([
    Garu.load(),
    pool.query("SELECT key, hangul, meaning, level, in_dictionary FROM words ORDER BY level, list_no"),
    pool.query(`SELECT p.word_key, p.surface, p.origin, p.ending, coalesce(m.key, r.key) AS root, coalesce(m.hanja, r.hanja, p.hanja) AS hanja, coalesce(p.gloss, r.gloss) AS gloss
      FROM word_parts p LEFT JOIN roots r ON r.key = p.root_key LEFT JOIN roots m ON m.key = r.see_root ORDER BY p.word_key, p.position`),
    readFile(new URL("./hanja-words.txt", import.meta.url), "utf8"),
  ]);
  const roots = (await pool.query("SELECT key, hangul, hanja, gloss, alt_spellings FROM roots WHERE see_root IS NULL")).rows;
  const byForm = new Map(), byKey = new Map(), byJoining = new Map();
  for (const r of rows) {
    const w = { key: r.key, form: r.hangul, meaning: r.meaning, level: r.level, parts: [] };
    byKey.set(w.key, w);
    if (HANGUL.test(w.form) && !byForm.has(w.form)) byForm.set(w.form, w);           // rows come TOPIK I first, so the easier listing wins
  }
  for (const p of parts) byKey.get(p.word_key)?.parts.push({ surface: p.surface, native: p.origin !== "sino", ending: p.ending, ...(p.root ? { root: p.root } : {}), ...(p.origin === "sino" && p.hanja ? { hanja: p.hanja } : {}), ...(p.gloss ? { gloss: p.gloss } : {}) });
  for (const w of byKey.values()) {
    if (w.parts.some((p) => p.hanja)) w.hanja = w.parts.map((p) => p.hanja || p.surface).join("");
    if (HANGUL.test(w.form) && w.form.length > 2 && w.form.endsWith("다")) for (const f of joining(w.form.slice(0, -1))) if (!byJoining.has(f)) byJoining.set(f, w);
  }
  const hanjaWords = new Map(list.split("\n").filter((l) => l && l[0] !== "#").map((l) => l.split(":")));
  const byHanja = new Map();
  for (const r of roots) { if (!byHanja.has(r.hanja)) byHanja.set(r.hanja, []); byHanja.get(r.hanja).push(r); }
  return { garu, byForm, byKey, byJoining, hanjaWords, byHanja };
};
export const dictionary = () => (ready ||= load().catch((e) => { ready = null; throw e; }));

// 퇴실 + 退室 → its parts with the app's roots, or null when a character can't be read that way
export function partsOf(d, sound, hanja) {
  const chars = [...hanja];
  if (chars.length !== sound.length) return null;
  const out = chars.map((c, i) => {
    const known = d.byHanja.get(c);
    if (!known) return /\p{Script=Han}/u.test(c) ? { surface: sound[i], hanja: c } : null;
    const r = known.find((x) => x.hangul === sound[i] || (x.alt_spellings || []).includes(sound[i]));
    return r ? { surface: sound[i], hanja: c, root: r.key, gloss: r.gloss } : null;
  });
  return out.every(Boolean) ? out : null;
}

// ------------------------------------------------------------------ one line of text
const verbOf = (d, stem) => {
  const whole = d.byForm.get(stem + "다");
  if (whole) return whole;
  for (const h of HELPERS) if (stem.endsWith(h) && stem.length > h.length + 1) { const w = d.byJoining.get(stem.slice(0, -h.length)); if (w) return w; }
  return null;
};

function readWord(d, tokens, surface, emit) {       // tokens of one space-separated word
  let at = 0;
  const end = surface.length - (/[^가-힣]*$/u.exec(surface)[0].length);
  const plain = surface.slice(0, end);
  if (/^[그이저][를을]$/.test(plain)) return;                                // 그를 "him", which looks like 그르다
  if (VERB.has(tokens[0]?.pos) && plain.length > 2 && !plain.endsWith("다") && d.byForm.has(plain)) return emit(0, end, d.byForm.get(plain), plain, "adverb");      // 그리고, 따라서
  const find = (s) => { const i = surface.indexOf(s, at); return i < 0 ? at : i; };
  for (let i = 0; i < tokens.length;) {
    const t = tokens[i];
    if (VERB.has(t.pos)) {
      const next = tokens.slice(i + 1).find((x) => (NOUN.has(x.pos) || VERB.has(x.pos)) && x.text.length > 1 && surface.indexOf(x.text, at + 1) > at);
      const to = next ? surface.indexOf(next.text, at + 1) : end;
      const w = verbOf(d, t.text);
      emit(at, to, w, t.text + "다", "verb"); at = to; i++;
      continue;
    }
    if (!NOUN.has(t.pos) && !OTHER.has(t.pos)) { i++; continue; }
    if (OTHER.has(t.pos)) {
      const s = find(t.text), w = d.byForm.get(t.text);
      if (w || t.pos === "MAG") emit(s, Math.min(end, s + t.text.length), w, t.text, "adverb");
      at = s + t.text.length; i++;
      continue;
    }
    // a run of nouns: the longest stretch the dictionary has, 하다 / 되다 included
    let run = i; while (run < tokens.length && NOUN.has(tokens[run].pos)) run++;
    const verb = MAKES_VERB.has(tokens[run]?.pos) ? tokens[run].text : null;
    let hit = null;
    for (let j = run; j > i && !hit; j--) {
      const form = tokens.slice(i, j).map((x) => x.text).join("");
      const asVerb = j === run && verb ? d.byForm.get(`${form}${verb}다`) || (verb !== "하" ? d.byForm.get(`${form}하다`) : null) : null;
      const w = asVerb || d.byForm.get(form) || (form.length > 1 ? d.byForm.get(`${form}하다`) : null);
      if (w) hit = { j, form, w };
      else if (form.length > 1 && j > i + 1 && d.hanjaWords.has(form) && tokens.slice(i, j).some((x) => !d.byForm.has(x.text))) hit = { j, form, w: null };
    }
    if (!hit && /.[님들]$/.test(t.text) && d.byForm.has(t.text.slice(0, -1))) hit = { j: i + 1, form: t.text.slice(0, -1), w: d.byForm.get(t.text.slice(0, -1)) };      // 부모님
    let form = hit ? hit.form : t.text; const j = hit ? hit.j : i + 1;
    const isVerb = j === run && !!verb, s = find(form), whole = isVerb || (j === run && /[하할한해함합했]$/.test(form) && !hit);
    if (!hit && whole && !isVerb && form.length > 2) {                       // 퇴실할, read as one noun: the analyser doesn't know 퇴실
      const base = form.slice(0, -1);
      if (d.byForm.has(base) || d.byForm.has(`${base}하다`) || d.hanjaWords.has(base)) {
        emit(s, end, d.byForm.get(base) || d.byForm.get(`${base}하다`) || null, base, "verb"); at = end; i = j; continue;
      }
    }
    const to = isVerb ? end : Math.min(end, s + form.length);
    if (hit?.w || (t.pos === "NNG" || t.pos === "XR" || hit)) emit(s, to, hit?.w || null, form, isVerb ? "verb" : "noun");
    else if (t.pos === "NNP") emit(s, to, null, form, "name");
    at = Math.max(at, to); i = isVerb ? j + 1 : j;
  }
}

const pause = () => new Promise((r) => setImmediate(r));
export async function analyse(text) {
  const d = await dictionary(), words = new Map(), spans = [], names = [];
  let base = 0;
  for (const line of text.split(/(?<=[\n.!?…])/)) {                          // short pieces are much faster, and let other requests in between
    if (/[가-힣]/.test(line)) {
      const { tokens } = d.garu.analyze(line), chars = [...line];
      const offset = [0]; for (const c of chars) offset.push(offset[offset.length - 1] + c.length);
      for (let i = 0; i < tokens.length;) {
        let j = i; while (j < tokens.length && tokens[j].start === tokens[i].start) j++;
        const from = base + offset[tokens[i].start];
        readWord(d, tokens.slice(i, j), line.slice(offset[tokens[i].start], offset[tokens[i].end]), (s, e, w, form, type) => {
          if (e <= s || !HANGUL.test(form)) return;
          if (type === "name") { names.push({ start: from + s, end: from + e, text: form }); return; }
          if (SKIP.has(w ? w.form : form)) return;
          if (!w && form.length < 2) return;
          const id = w ? w.key : `+${form}`;
          if (!words.has(id)) words.set(id, w ? { id, kind: "dict", ...w } : fresh(d, id, form, type));
          spans.push({ start: from + s, end: from + e, word: id });
        });
        i = j;
      }
      await pause();
    }
    base += line.length;
  }
  return { words: [...words.values()], spans, names };
}

function fresh(d, id, form, type) {
  const hanja = d.hanjaWords.get(form), parts = hanja && partsOf(d, form, hanja);
  return { id, kind: "new", form, type, ...(parts ? { hanja, parts } : { parts: [] }) };
}
