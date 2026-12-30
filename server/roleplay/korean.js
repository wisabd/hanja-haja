// Deterministic Korean checks that run before (and after) the Claude calls. No NLP library:
// simple eojeol (space-separated word) rules and the app's own TOPIK word list.
//
// precheck(scenario, text)   → flags: likely etiquette/register slips in the learner's message
//                              (당신/너/나, 반말 endings, missing -(으)시-, 수고하세요 to a superior …).
//                              They are hints for the persona and the critic, and a fallback note
//                              if the critic call fails; the critic has the final word.
// levelCheck(vocab, text, …) → how much of the character's reply sits inside the learner's level,
//                              and which TOPIK words in it can be glossed / saved as flashcards.
import { pool } from "../../db/pool.js";

const HANGUL = /[가-힣]/;
const words = (s) => s.split(/[\s.,!?…~"“”'‘’()\[\]{}:;·\/]+/).filter(Boolean);
const sentences = (s) => s.split(/(?<=[.!?…])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
const lastWord = (sent) => { const w = words(sent); return w[w.length - 1] || ""; };

// Polite endings and 반말 endings at the end of a sentence
const POLITE_END = /(요|니다|니까|세요|십시오|시오|죠)$/;
const BANMAL_END = /(어|아|해|했어|았어|었어|야|지|냐|니|자|래|줘|봐|와|거든|잖아|는데|은데|ㄴ데|할게|갈게|을게|ㄹ게|다고|대|구나|네)$/;
const NOT_VERB = new Set(["아니", "그래서", "그런데", "근데", "혹시", "아마", "진짜", "정말", "너무", "그냥", "제가", "저는", "이거", "그거", "저거", "남자", "여자", "의자", "모자", "과자", "회사", "친구", "어디", "언제", "누구", "아까", "나중", "다음", "여기", "저기", "거기"]);

// Nouns for people the learner must honour (subject honorific -(으)시-)
const HONOURED = "팀장님|과장님|부장님|대리님|사장님|교수님|선생님|선배님|동대표님|약사님|할머니|할아버지|어머니|아버지|부모님|어머님|아버님|면접관님|집주인분|사모님";
const HON_SUBJECT = new RegExp(`(${HONOURED})(께서|이|가|은|는|도|께서는)(?=\\s|$)`);
const HON_VERB = /(시|셨|세|십|드시|드셨|계시|계셨|계세|주무|잡수|편찮)/;

const PRONOUN = {
  "당신": /^당신(은|이|을|의|도|께|한테|에게)?$/,
  "너": /^(너|너는|넌|너도|너를|널|너한테|너의|네가|니가)$/,
  "나": /^(나|나는|난|나도|나를|날|나한테|나의|내가|내)$/,
};

export function precheck(scenario, text) {
  const flags = [];
  const add = (type, term, message, level = "likely") => {
    if (!flags.some((f) => f.term === term)) flags.push({ type, term, message, level });
  };
  const ws = words(text);
  const higher = !!scenario.agent?.higher;
  const sl = scenario.speech_level;

  // 1. the scenario's forbidden terms (pronouns by whole word, phrases by substring)
  for (const f of scenario.forbidden || []) {
    const t = f.term.trim();
    if (!t || t.startsWith("~")) continue;
    const hit = PRONOUN[t] ? ws.some((w) => PRONOUN[t].test(w)) : text.replace(/\s+/g, " ").includes(t);
    if (hit) add(PRONOUN[t] ? "address_term" : "forbidden", t, f.why);
  }
  // 2. pronouns that are wrong in any polite setting, even if the scenario didn't list them
  if (sl !== "banmal") {
    if (ws.some((w) => PRONOUN["당신"].test(w))) add("address_term", "당신", "당신 sounds confrontational in conversation. Use a title (팀장님, 선생님), the name + 씨, or leave the pronoun out.");
    if (ws.some((w) => PRONOUN["너"].test(w))) add("address_term", "너", "너 is only for close friends and younger people who agreed to 반말.");
    if (higher && ws.some((w) => PRONOUN["나"].test(w))) add("humble_form", "나", "To someone above you, use the humble 저 / 제가 / 제 instead of 나 / 내가 / 내.");
  }
  // 3. speech level at the end of each sentence
  for (const s of sentences(text)) {
    const w = lastWord(s);
    if (!HANGUL.test(w) || w.length < 2) continue;
    if (sl !== "banmal" && !POLITE_END.test(w) && BANMAL_END.test(w) && !NOT_VERB.has(w))
      add("speech_level", w, `"${w}" looks like 반말 (casual speech). Here you need a polite ending such as -아/어요${sl === "hapsyo" ? " or -습니다" : ""}.`);
    if (sl === "banmal" && /(습니다|습니까|세요|아요|어요|해요)$/.test(w))
      add("speech_level", w, `You and your friend agreed on 반말, so "${w}" sounds distant. Try the casual ending (-아/어, -자, -(으)ㄹ래?).`, "info");
  }
  if (sl === "hapsyo") {
    const ends = sentences(text).map(lastWord).filter((w) => HANGUL.test(w));
    if (ends.length && ends.every((w) => /요$/.test(w)) && !ends.some((w) => /(니다|니까)$/.test(w)))
      add("speech_level", "해요체", "Polite 해요체 is fine, but in this setting the formal 하십시오체 (-습니다 / -습니까) sounds more appropriate.", "info");
  }
  // 4. subject honorifics and humble verbs when talking to / about a superior or elder
  for (const s of sentences(text)) {
    const m = s.match(HON_SUBJECT);
    if (m && !HON_VERB.test(s.slice(m.index + m[0].length)))
      add("honorific", m[1], `When ${m[1]} is the subject, the verb needs the honorific -(으)시- (e.g. 가세요, 하셨어요, 계세요, 드세요).`);
  }
  if (higher || sl === "haeyo_hon") {
    if (/먹(어요|었어요|을래요|어요\?|었어요\?)/.test(text) && /\?/.test(text)) add("honorific", "먹어요", "Asking an elder or superior about eating: use the honorific 드세요? / 드셨어요? (or 식사하셨어요?).");
    if (/(줄게요|줄까요|주겠습니다)/.test(text)) add("humble_form", "주다", "When you do something for someone above you, use 드리다: 드릴게요, 드릴까요?, 드리겠습니다.");
    if (/수고(하세요|해요|했어요|하십시오)/.test(text)) add("set_phrase", "수고하세요", "수고하세요 sounds like an instruction to a superior. Say 먼저 들어가 보겠습니다, 안녕히 계세요, or 수고하셨습니다 / 고생하셨습니다.");
    if (/미안(해요|합니다|해)/.test(text)) add("set_phrase", "미안해요", "To someone above you, apologise with 죄송합니다 / 죄송해요.");
    if (/(이름이 뭐|이름은 뭐)/.test(text)) add("honorific", "이름", "For a superior or elder, ask 성함이 어떻게 되세요?");
  }
  // 5. English mixed in
  const latin = (text.match(/[A-Za-z]/g) || []).length, han = (text.match(/[가-힣]/g) || []).length;
  if (latin > 0 && latin > han) add("code_switching", "English", "Try to say it in Korean. If you're stuck, use 'Help me say it'.", "info");
  return flags;
}

// ------------------------------------------------------------ level guard
let vocab = null;
// light first syllables of very common conjugated / function words (했어요, 봤어요, 드세요 …), counted as known
const LIGHT = new Set("하했해할한합갔가갈간봤봐볼본왔와올온줬줘줄준됐돼될된있없같싶드주계셨세시이그저뭐왜어아네예좀잘더또안못꼭다제내나너우되는은을를에도만요죠".split(""));

export async function getVocab() {
  if (vocab) return vocab;
  const { rows } = await pool.query(`SELECT w.key, w.hangul, w.meaning, w.level,
      (SELECT string_agg(coalesce(r.hanja, p.hanja, p.surface), '' ORDER BY p.position)
         FROM word_parts p LEFT JOIN roots r ON r.key = p.root_key WHERE p.word_key = w.key AND p.origin = 'sino') AS hanja
    FROM words w`);
  const map = new Map();
  const put = (form, w) => {
    if (!form || !HANGUL.test(form)) return;
    const cur = map.get(form);
    if (!cur || (cur.level === "II" && w.level === "I")) map.set(form, w);   // the easier listing wins
  };
  for (const r of rows) {
    const w = { key: r.key, hangul: r.hangul, meaning: r.meaning, level: r.level, hanja: r.hanja && /\p{Script=Han}/u.test(r.hanja) ? r.hanja : null };
    const h = r.hangul.replace(/\s+/g, "");
    put(h, w);
    if (h.endsWith("하다") && h.length > 2) { put(h.slice(0, -2), w); put(h.slice(0, -1), w); }
    else if (h.endsWith("다") && h.length > 1) put(h.slice(0, -1), w);
  }
  vocab = { map, maxLen: 8 };
  return vocab;
}

// 갔 → 가, 갑 → 가, 만났 → 만나, 들 → 듣 (ㄷ-irregular): the stem behind a contracted or irregular syllable
const FINALS = { 4: [0], 8: [0, 7], 17: [0], 20: [0] };   // ㄴ, ㄹ (and ㄹ→ㄷ), ㅂ, ㅆ
function variants(prefix) {
  const out = [prefix];
  const c = prefix.codePointAt(prefix.length - 1) - 0xac00;
  if (c < 0 || c > 11171) return out;
  const fin = c % 28;
  for (const to of FINALS[fin] || []) out.push(prefix.slice(0, -1) + String.fromCodePoint(0xac00 + c - fin + to));
  return out;
}
const isVerb = (w) => /다$/.test(w.hangul);

function longest(map, w) {
  for (let n = Math.min(w.length, 8); n >= 1; n--) {
    for (const p of variants(w.slice(0, n))) {
      const hit = map.get(p);
      // a one-syllable match only counts for verb stems (가다 → 갔어요), not nouns that happen to share a syllable
      if (hit && (n >= 2 || isVerb(hit))) return { hit, n: n >= 2 ? n : 2, verb1: n === 1 };
    }
  }
  return null;
}

// too common (or too ambiguous: 가요 = "song" and "go") to be worth a flashcard chip
const NO_GLOSS = new Set(["가요", "그래", "그럼", "그리고", "그런데", "그래서", "하지만", "우리", "저희", "여기", "거기", "저기", "이거", "그거", "저거", "지금", "정말", "진짜", "너무", "아주", "많이", "조금", "그렇다", "이렇다", "있다", "없다", "하다", "되다", "어떻다"]);

const INTERJ = ["아이고", "아이구", "아이참", "어머", "어머나", "아휴", "에이", "어휴", "글쎄요", "글쎄"];

// learnerLevel: 1–6 (TOPIK). Levels 1–2 only "know" the TOPIK I list; 3+ know both lists.
export function levelCheck(v, text, learnerLevel, whitelist = []) {
  const allowII = learnerLevel >= 3;
  const skip = new Set([...whitelist.flatMap((s) => words(s)), ...INTERJ]);
  const hard = [], unknown = [], found = new Map();
  let content = 0;
  for (const raw of words(text)) {
    const w = raw.replace(/[^가-힣]/g, "");
    if (w.length < 2 || skip.has(raw) || skip.has(w)) continue;
    content++;
    const m = longest(v.map, w);
    if (m && m.n >= 2) {
      if (!found.has(m.hit.key) && !m.verb1) found.set(m.hit.key, m.hit);
      if (m.hit.level === "II" && !allowII) hard.push(m.hit.hangul);
    } else if (!LIGHT.has(w[0])) {
      unknown.push(w);
    }
  }
  const off = hard.length + unknown.length;
  const coverage = content ? 1 - off / content : 1;
  const target = learnerLevel <= 3 ? 0.85 : 0.8;
  const glossary = [...found.values()]
    .filter((w) => w.hangul.replace(/다$/, "").length >= 2 && !NO_GLOSS.has(w.hangul))
    .sort((a, b) => (b.level === "II") - (a.level === "II") || !!b.hanja - !!a.hanja)
    .slice(0, 8)
    .map((w) => ({ key: w.key, hangul: w.hangul, meaning: w.meaning, level: w.level, hanja: w.hanja }));
  return { coverage, target, tooHard: content >= 4 && off >= 2 && coverage < target, hard: [...new Set(hard)], unknown: [...new Set(unknown)], glossary, found: [...found.values()].filter((w) => !NO_GLOSS.has(w.hangul)) };
}
