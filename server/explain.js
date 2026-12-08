// "Explain my mistake": retrieval-augmented explanation of a wrong TOPIK answer.
//
// 1. Load the question and the learner's wrong choice.
// 2. Retrieve context from Postgres-backed content (no vector database needed):
//    - grammar patterns whose forms appear in the question or its options,
//    - TOPIK vocabulary that appears in the question or its options,
//    - 1–2 other past-paper questions of the same type, with their answers.
// 3. Ask Claude for a short explanation grounded in that context.
// 4. Cache the result in the `explanations` table, keyed by question + chosen option.
import Anthropic from "@anthropic-ai/sdk";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { pool } from "../db/pool.js";

export const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";
const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));
const CIRCLED = "①②③④";

let client = null;
const getClient = () => (client ||= new Anthropic());   // reads ANTHROPIC_API_KEY (or an `ant auth login` profile)

export class NotConfiguredError extends Error {}

// ------------------------------------------------------------- retrieval
const HANGUL = /[가-힣]/;
let index = null;          // built once from the database

// "(으)ㄴ/는 바람에" → ["은 바람에","ㄴ 바람에","는 바람에","바람에", ...]: the searchable surface forms of a pattern
function patternKeys(p) {
  const keys = new Set();
  for (let alt of p.replace(/[~\-–]/g, " ").split(/[\/,;·]/)) {
    alt = alt.replace(/\[[^\]]*\]|[A-Za-z]+/g, " ").replace(/\s+/g, " ").trim();
    if (!alt) continue;
    const variants = new Set([alt.replace(/\(([^)]*)\)/g, "$1"), alt.replace(/\([^)]*\)/g, "")]);
    for (let v of variants) {
      if (/[ㄱ-ㅎ]/.test(v.replace(/^[ㄱ-ㅎ]+/, ""))) continue;      // 으ㄴ, ㄹ 수: a bare consonant can't be matched in text
      v = v.replace(/[^가-힣 ]/g, "").trim();
      if (!v) continue;
      keys.add(v);
      const words = v.split(" ");
      if (words.length > 1) keys.add(words.slice(1).join(" "));   // drop the leading ending: 는 바람에 → 바람에
    }
  }
  // conjugated forms: 뻔하다 → 뻔했/뻔해, 고 말다 → 고 말, 느라고 → 느라
  for (const k of [...keys]) {
    if (k.endsWith("하다")) ["하", "했", "해"].forEach((e) => keys.add(k.slice(0, -2) + e));
    else if (k.endsWith("다") && k.replace(/\s/g, "").length >= 3) keys.add(k.slice(0, -1));
    if (k.endsWith("고") && k.replace(/\s/g, "").length >= 3) keys.add(k.slice(0, -1));
  }
  // single syllables (은, 를, 고 …) match almost any sentence, so they are not useful evidence
  return [...keys].filter((k) => k.replace(/\s/g, "").length >= 2 && HANGUL.test(k));
}

async function getIndex() {
  if (index) return index;
  const [g, w, q] = await Promise.all([
    pool.query("SELECT id, level, pattern, meaning, category FROM grammar_patterns ORDER BY sort"),
    pool.query(`SELECT w.key, w.hangul, w.meaning, w.level,
                  (SELECT string_agg(coalesce(r.hanja, p.surface), '' ORDER BY p.position)
                   FROM word_parts p LEFT JOIN roots r ON r.key = p.root_key WHERE p.word_key = w.key) AS hanja
                FROM words w`),
    pool.query("SELECT id, exam_no, section, number, block, qtype, stem, passage, options, answer FROM exam_questions WHERE answer IS NOT NULL AND section <> 'W'"),
  ]);
  index = {
    grammar: g.rows.map((r) => ({ ...r, keys: patternKeys(r.pattern) })).filter((r) => r.keys.length),
    // stems: 가다 → 가, so conjugated forms (갔다, 가서) still match two-syllable+ stems
    words: w.rows.map((r) => ({ ...r, stem: r.hangul.endsWith("다") && r.hangul.length > 2 ? r.hangul.slice(0, -1) : r.hangul }))
      .filter((r) => r.stem.length >= 2 && !(r.hangul.length === 2 && r.hangul.endsWith("다"))),   // 가다, 보다: too short to be evidence
    questions: q.rows,
  };
  return index;
}

function retrieve(idx, q, chosen) {
  const opts = q.options || [];
  const focus = [opts[chosen - 1], opts[q.answer - 1]].filter(Boolean).join(" ");
  const all = [q.passage, q.stem, ...opts].filter(Boolean).join(" ");   // not the instruction: 고르십시오 etc. is the same everywhere
  const squash = (s) => s.replace(/\s+/g, "");
  const allS = squash(all), focusS = squash(focus);

  const grammar = idx.grammar.map((g) => {
    let score = 0;
    for (const k of g.keys) {
      const ks = squash(k);
      if (focusS.includes(ks)) score += ks.length * 3;           // in the chosen or correct option: most relevant
      else if (allS.includes(ks)) score += ks.length;
    }
    return { g, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 5).map((x) => x.g);

  const words = idx.words.map((w) => {
    const ks = w.stem;   // words are matched within the spaced text, so they can't straddle two words
    const score = focus.includes(ks) ? ks.length * 3 : all.includes(ks) ? ks.length : 0;
    return { w, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 10).map((x) => x.w);

  const similar = idx.questions
    .filter((o) => o.id !== q.id && o.section === q.section && o.block === q.block && o.options?.some(Boolean))
    .sort((a, b) => (b.qtype === q.qtype) - (a.qtype === q.qtype) || b.exam_no - a.exam_no)
    .slice(0, 2);

  return { grammar, words, similar };
}

// ---------------------------------------------------------------- prompt
const SYSTEM = `You are a patient TOPIK II tutor for an English-speaking learner of Korean.
The learner answered a past-paper TOPIK question and chose a wrong option. Explain, in English with the Korean quoted where it matters:
1. What the question is asking and why the correct option is right.
2. Why the option the learner chose is wrong (the specific meaning, grammar or detail that rules it out).
3. One short tip for spotting this next time.

Ground the explanation in the material provided: the question text, the official answer key, the grammar patterns and vocabulary from the app's own lists, and similar past questions. When a grammar pattern from the list is relevant, name it exactly as written in the list. If something is not in the material (for example, a listening question's audio script), say what you can and do not invent the missing text.
Keep it under 220 words. Plain text only: no markdown headings, tables or bold. Use short paragraphs or "- " bullets.`;

function buildPrompt(q, chosen, ctx) {
  const SEC = { L: "Listening", R: "Reading", W: "Writing" };
  const lines = [];
  const practice = q.source === "practice";
  const test = practice ? `practice set ${q.exam_no - 900} (written for this app in the TOPIK II format, not an official paper)` : `${q.exam_no}th TOPIK II`;
  lines.push(`<question id="${q.id}" test="${test}" section="${SEC[q.section]}" number="${q.number}" type="${q.block} / ${q.qtype}">`);
  if (q.instruction) lines.push(`Instruction: ${q.instruction}`);
  if (q.passage) lines.push(`Passage:\n${q.passage}`);
  if (q.stem) lines.push(`Question text: ${q.stem}`);
  const opts = q.options || [];
  if (opts.some(Boolean)) opts.forEach((o, i) => lines.push(`${CIRCLED[i]} ${o}`));
  else lines.push("(The options are only in the attached picture.)");
  if (q.script) lines.push(`Audio script:\n${q.script}`);
  else if (q.section === "L") lines.push("(Listening question: the audio script is not available; work from the options and the question type.)");
  if (q.ocr) lines.push("(This paper was scanned, so the text above may contain OCR errors.)");
  if (q.rationale) lines.push(`Short note on the answer: ${q.rationale}`);
  lines.push(`${practice ? "Answer key" : "Official answer"}: ${CIRCLED[q.answer - 1]}${opts[q.answer - 1] ? " " + opts[q.answer - 1] : ""}`);
  lines.push(`Learner chose: ${CIRCLED[chosen - 1]}${opts[chosen - 1] ? " " + opts[chosen - 1] : ""}`);
  lines.push("</question>");

  lines.push("\n<grammar_from_app>");
  if (ctx.grammar.length) ctx.grammar.forEach((g) => lines.push(`- [TOPIK ${g.level}] ${g.pattern}: ${g.meaning} (${g.category})`));
  else lines.push("(no matching patterns found)");
  lines.push("</grammar_from_app>");

  lines.push("\n<vocabulary_from_app>");
  if (ctx.words.length) ctx.words.forEach((w) => lines.push(`- ${w.hangul}${w.hanja && /\p{Script=Han}/u.test(w.hanja) ? ` (${w.hanja})` : ""}: ${w.meaning} [TOPIK ${w.level}]`));
  else lines.push("(no matching words found)");
  lines.push("</vocabulary_from_app>");

  if (ctx.similar.length) {
    lines.push("\n<similar_past_questions>");
    for (const s of ctx.similar) {
      lines.push(`- ${s.exam_no}th test Q${s.number}: ${[s.stem, s.passage].filter(Boolean).join(" / ").slice(0, 300)}`);
      lines.push(`  Answer: ${CIRCLED[s.answer - 1]} ${s.options[s.answer - 1] || ""}`);
    }
    lines.push("</similar_past_questions>");
  }
  lines.push("\nExplain the learner's mistake.");
  return lines.join("\n");
}

// ------------------------------------------------------------------- API
export async function explain(questionId, chosen) {
  const { rows: [cached] } = await pool.query(
    "SELECT explanation, grammar, words, model FROM explanations WHERE question_id = $1 AND chosen = $2", [questionId, chosen]);
  if (cached) return { ...cached, cached: true };

  const { rows: [q] } = await pool.query("SELECT * FROM exam_questions WHERE id = $1", [questionId]);
  if (!q) throw Object.assign(new Error("unknown question"), { expose: true, status: 404 });
  if (q.section === "W" || !q.answer) throw Object.assign(new Error("only multiple-choice questions with an answer key can be explained"), { expose: true, status: 400 });
  if (chosen === q.answer) throw Object.assign(new Error("that is the correct answer"), { expose: true, status: 400 });

  const ctx = retrieve(await getIndex(), q, chosen);
  const content = [];
  if (q.image) {
    try {
      const data = (await readFile(PUBLIC + q.image)).toString("base64");
      content.push({ type: "image", source: { type: "base64", media_type: q.image.endsWith(".png") ? "image/png" : "image/webp", data } });
    } catch { /* picture missing: explain from text only */ }
  }
  content.push({ type: "text", text: buildPrompt(q, chosen, ctx) });

  const params = {
    model: MODEL,
    max_tokens: 4000,
    system: SYSTEM,
    output_config: { effort: "medium" },
    messages: [{ role: "user", content }],
  };
  let res;
  try {
    try {
      // if a safety classifier declines, retry on Anthropic's recommended model
      res = await getClient().beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
    } catch (err) {
      // some accounts/models don't accept server-side fallbacks: send the plain request instead
      if (err instanceof Anthropic.BadRequestError && /fallback/i.test(err.message)) res = await getClient().messages.create(params);
      else throw err;
    }
  } catch (err) {
    console.error(`explain failed (${err.constructor?.name}${err.status ? " " + err.status : ""}):`, err.message);
    if (err instanceof Anthropic.CredentialsError)
      throw new NotConfiguredError("Add ANTHROPIC_API_KEY to .env and restart the server to turn on explanations.");
    // turn API errors into a reason the learner (or you) can act on
    const msg = String(err.message || "");
    let reason = null;
    if (err instanceof Anthropic.AuthenticationError) reason = "The Anthropic API key in .env was rejected. Create a new key, paste it into .env and restart the server.";
    else if (err instanceof Anthropic.PermissionDeniedError) reason = "This API key isn't allowed to use the model. Check the key's workspace in the Console, or set CLAUDE_MODEL in .env.";
    else if (err instanceof Anthropic.NotFoundError) reason = `The model "${MODEL}" isn't available to this account. Set CLAUDE_MODEL in .env (for example claude-opus-5-5) and restart.`;
    else if (/credit balance/i.test(msg)) reason = "The Anthropic account has no credit left. Add credit under Billing at platform.claude.com, then try again.";
    else if (err instanceof Anthropic.RateLimitError) reason = "Too many requests right now (rate limit). Wait a minute and try again.";
    else if (err instanceof Anthropic.BadRequestError) reason = `Claude rejected the request: ${msg.slice(0, 300)}`;
    else if (err instanceof Anthropic.APIConnectionError) reason = "The server couldn't reach the Anthropic API. Check the computer's internet connection, firewall or proxy.";
    if (reason) throw Object.assign(new Error(reason), { expose: true, status: 502, retry: !(err instanceof Anthropic.AuthenticationError) });
    throw err;
  }
  if (res.stop_reason === "refusal") throw Object.assign(new Error("Claude could not explain this question."), { expose: true, status: 502 });
  const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
  if (!text) throw Object.assign(new Error("empty explanation"), { expose: true, status: 502 });

  const grammar = ctx.grammar.map((g) => ({ level: g.level, pattern: g.pattern, meaning: g.meaning }));
  const words = ctx.words.map((w) => ({ key: w.key, hangul: w.hangul, meaning: w.meaning }));
  await pool.query(`INSERT INTO explanations (question_id, chosen, model, explanation, grammar, words, input_tokens, output_tokens)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (question_id, chosen) DO NOTHING`,
    [questionId, chosen, res.model, text, JSON.stringify(grammar), JSON.stringify(words), res.usage?.input_tokens ?? null, res.usage?.output_tokens ?? null]);
  return { explanation: text, grammar, words, model: res.model, cached: false };
}

// exported for the retrieval check script
export const _test = { patternKeys, retrieve, getIndex, buildPrompt };
