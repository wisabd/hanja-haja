// Grammar patterns as skills. The grammar list names some patterns twice (TOPIK I and II, or two spellings), so each
// pattern gets one key here; otherwise one learner's results for it would be split over two scores.
import { pool } from "../../db/pool.js";
import { _test as explainInternals } from "../explain.js";

const { patternKeys, getIndex } = explainInternals;
const SAME = {
  "I|-게 되다": "II|-게 되다", "I|-기 전에": "II|-기 전에", "I|-기로 하다": "II|-기로 하다", "I|-(으)ㄹ 때": "II|-(으)ㄹ 때",
  "I|-(으)면서": "II|-(으)면서", "I|-(으)ㄴ 후에": "II|-(으)ㄴ 후에", "I|-(으)ㄴ 지": "II|-(으)ㄴ 지", "I|-(으)ㄴ 것 같다": "II|-(으)ㄴ 것 같다",
  "I|-(으)ㄹ 것 같다": "II|-(으)ㄹ 것 같다", "I|-(으)ㄹ까 봐": "II|-(으)ㄹ까 봐", "I|-기 때문에": "II|-기 때문에", "I|-(으)ㄹ까요?": "II|-(으)ㄹ까요?",
  "I|-네요": "II|-네요", "I|-거나": "II|-거나 (-거나)", "I|-았/었/였으면 좋겠다": "II|-았/었으면 좋겠다", "I|-아/어/여 보다": "II|-아/어 보다",
  "I|-아/어/여야 하다": "II|-아야/어야 하다", "I|-아/어/여야 되다": "II|-아야/어야 하다", "I|-아야/어야 해요": "II|-아야/어야 하다",
  "I|-(으)ㄴ데(요)": "II|-(으)ㄴ/는데(요)", "I|-는데": "II|-(으)ㄴ/는데(요)", "I|-(으)니까": "II|-(으)니까(요)", "I|-아서/어서": "II|-아서/어서",
  "I|-(으)ㄴ 적이 있다": "II|-(으)ㄴ 적이 있다/없다", "I|-(으)ㄴ 적이 없다": "II|-(으)ㄴ 적이 있다/없다", "I|-(으)ㄹ 수 있다": "II|-(으)ㄹ 수 있다/없다",
  "I|-(으)ㄹ 수 없다": "II|-(으)ㄹ 수 있다/없다", "I|-지 않아요": "I|-지 않다", "II|-기 위해(서)": "II|-기 위해서", "II|-(으)ㄴ/는 반면에": "II|-(으)ㄴ/는 반면(에)",
  "II|-는 편이다": "II|-(으)ㄴ/는 편이다", "II|-잖아(요)": "II|-잖아요", "II|-는 수(가) 있다": "II|-는 수가 있다",
};
export const canonical = (key) => SAME[key] || key;

const plain = (s) => s.replace(/\(요\)|[-~\s?.]/g, "");      // "-는데(요)" and "~는데" are the same name
// other usual ways to write a pattern of the list
const ALSO = { "아/어서": "II|-아서/어서", "아/어야하다": "II|-아야/어야 하다", "아/어야되다": "II|-아야/어야 하다", "아/어도되다": "I|-아도/어도 돼요", "(으)면안되다": "I|-(으)면 안 돼요", "(으)ㄴ/는것같다": "II|-는 것 같다" };
const squash = (s) => s.replace(/\s+/g, "");
let forms = null;
async function getForms() {
  if (forms) return forms;
  const { grammar } = await getIndex();
  const byForm = new Map(), all = [];
  for (const g of grammar) {
    const key = canonical(`${g.level}|${g.pattern}`);
    all.push({ key, keys: g.keys.map(squash) });
    if (g.pattern.includes(" · ")) continue;      // a summary of several endings, not one pattern
    for (const f of g.keys) { if (!byForm.has(f)) byForm.set(f, new Set()); byForm.get(f).add(key); }
  }
  // For finding a pattern in a learner's sentence only forms that point at one pattern will do: 것 같다 alone could be
  // three of them. Short forms without a space (전에, 니까) also turn up inside ordinary words, and 는 한 in 저는 한국.
  const sure = [...byForm].filter(([f, keys]) => keys.size === 1 && (f.includes(" ") || f.length >= 3) && f !== "는 한").map(([form, keys]) => ({ form, key: [...keys][0] }));
  const { rows } = await pool.query("SELECT level || '|' || pattern AS key, pattern FROM grammar_patterns ORDER BY level, sort");
  const names = new Map([...Object.entries(ALSO), ...rows.map((r) => [plain(r.pattern), canonical(r.key)])]);
  forms = { all, sure, names };
  return forms;
}

// "-는데요", as the coach writes it → the key of the list's pattern, or null when it isn't clearly one of them
export async function matchPattern(point) {
  const name = String(point || "").trim();
  const { all, names } = await getForms();
  if (names.has(plain(name))) return names.get(plain(name));
  const want = patternKeys(name).map(squash).sort((a, b) => b.length - a.length)[0];
  if (!want) return null;
  const keys = new Set(all.filter((g) => g.keys.includes(want)).map((g) => g.key));
  return keys.size === 1 ? [...keys][0] : null;
}

// Patterns that clearly appear in a Korean text. Misses many (one-syllable endings), on purpose.
export async function patternsIn(text) {
  const flat = String(text).replace(/\s+/g, " ");
  const hits = (await getForms()).sure.filter((s) => flat.includes(s.form));
  const longest = hits.filter((h) => !hits.some((o) => o.key !== h.key && o.form.length > h.form.length && o.form.includes(h.form)));
  return [...new Set(longest.map((h) => h.key))];
}
