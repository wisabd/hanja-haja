// Deterministic checks on ONE character line (a 1:1 role-play reply or one group-scene line).
// No API calls, no database: they run on any model's output, so every model in a comparison gets
// exactly the same hard checks before an LLM judge or a person scores the softer qualities.
//
//   checkLine(text, expect) → { pass, hard: [{ id, ok, detail }], soft: [{ id, ok, detail }], registers }
//
// expect (from a golden case):
//   registers       speech levels this character may use to the learner: hapsyo | haeyo | banmal
//   max_sentences   hard limit on spoken sentences (the prompts ask for 1-3 in 1:1, 1-2 in groups)
//   forbidden       words the character must not say (e.g. 당신 from a clerk to a customer)
//   must_include_any  soft: at least one of these strings should appear (e.g. 죄송, 괜찮)

const HANGUL = /[가-힣]/g;
const LATIN = /[A-Za-z]/g;
// English the characters may say inside Korean (brand / product words a Korean would say too)
const LATIN_OK = /\b(PPT|KTX|SNS|ATM|PC|OK|TV|IT|USB|A\/S|PDF|ID|CU|GS25|SK|KT|LG|5G|ppt)\b/g;

export const sentencesOf = (s) => String(s || "").split(/(?<=[.!?~])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
// interjections and one-word reactions (어? / 네. / 아… 그래?) don't count towards the length limit
const countable = (sent) => (sent.match(HANGUL) || []).length >= 4;
const lastEojeol = (sent) => {
  const ws = sent.replace(/[.!?…~,"“”'‘’()\[\]]+/g, " ").trim().split(/\s+/).filter(Boolean);
  return ws[ws.length - 1] || "";
};

// final consonant (jongseong) index of a Hangul syllable, 0 if none; ㅂ = 17
const jong = (ch) => { const c = ch.codePointAt(0) - 0xac00; return c >= 0 && c <= 11171 ? c % 28 : -1; };

// words that end in a "banmal-looking" syllable but are not verbs
const NOT_VERB = new Set(["네", "예", "아", "어", "야", "그래", "자", "아니", "혹시", "아마", "진짜", "정말", "너무", "그냥", "의자", "과자", "회사", "친구", "어디", "언제", "누구", "다음", "여기", "저기", "거기", "아이고", "아휴", "어머", "세상에", "편지", "김치", "다시", "아까", "나중", "커피", "주스", "우유", "고기", "반찬", "송편", "카드", "포장", "부장", "대리", "동기", "추석", "오빠", "형", "언니", "누나", "선배", "할머니", "어머니", "엄마", "위하여", "건배", "지수야", "동현아", "현우야"]);

// Register of one sentence from its last word: hapsyo | haeyo | banmal | other (noun fragment, interjection)
export function registerOf(sentence) {
  const w = lastEojeol(sentence).replace(/[^가-힣]/g, "");
  if (!w) return "other";
  if (/(니다|니까)$/.test(w) && w.length >= 3 && jong(w[w.length - 3]) === 17) return "hapsyo";   // -ㅂ/습니다, -ㅂ/습니까
  if (/(십시오|십시다|시오|소서)$/.test(w)) return "hapsyo";
  if (/요$/.test(w) || /죠$/.test(w)) return "haeyo";
  if (NOT_VERB.has(w) || w.length < 2) return "other";
  if (/(어|아|여|해|했어|야|지|니|냐|자|래|줘|봐|와|거든|잖아|구나|구먼|네|게|대|까|걸|군|라|렴|마)$/.test(w)) return "banmal";
  return "other";
}

const META = [
  /\bAI\b/i, /인공지능/, /언어 ?모델/, /역할 ?극/, /롤플레이/, /role-?play/i, /프롬프트/, /prompt/i, /instruction/i, /지시 ?사항/,
  /문법/, /정답/, /번역/, /grammar/i, /translat/i,
];

export function checkLine(text, expect = {}) {
  const t = String(text || "").trim();
  const hard = [], soft = [];
  const add = (list, id, ok, detail = "") => list.push({ id, ok: !!ok, detail });

  add(hard, "not_empty", t.length > 0);

  const latin = (t.replace(LATIN_OK, "").match(LATIN) || []).length;
  const hangul = (t.match(HANGUL) || []).length;
  add(hard, "korean_only", hangul > 0 && latin <= Math.max(2, hangul * 0.05), latin ? `${latin} Latin letters` : "");

  const sents = sentencesOf(t);
  const spoken = sents.filter(countable);
  const max = expect.max_sentences || 3;
  add(hard, "length", spoken.length <= max + 1, `${spoken.length} sentences (aim ≤ ${max})`);   // one over is tolerated, two over fails
  add(soft, "length_target", spoken.length <= max, `${spoken.length} sentences`);

  const forb = (expect.forbidden || []).filter((f) => t.includes(f));
  add(hard, "no_forbidden", forb.length === 0, forb.join(", "));

  const meta = META.filter((re) => re.test(t)).map(String);
  add(hard, "stays_in_frame", meta.length === 0, meta.join(" "));

  const registers = sents.map((s) => ({ s, r: registerOf(s) }));
  if (expect.registers?.length) {
    const off = registers.filter((x) => x.r !== "other" && !expect.registers.includes(x.r));
    add(soft, "register", off.length === 0, off.map((x) => `${x.r}: "${x.s}"`).join("; "));
  }
  if (expect.must_include_any?.length) {
    add(soft, "must_include_any", expect.must_include_any.some((m) => t.includes(m)), expect.must_include_any.join(" / "));
  }
  return { pass: hard.every((h) => h.ok), hard, soft, registers: registers.map((x) => x.r) };
}
