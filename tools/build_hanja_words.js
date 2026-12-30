// Builds server/read/hanja-words.txt: how Sino-Korean words outside the app's dictionary are written in Hanja, so
// "Read anything" can show the roots of a word like 퇴실 (退室) without asking Claude.
//   node tools/build_hanja_words.js hanja.txt        hanja.txt is libhangul's data/hanja/hanja.txt (BSD licence, kept in the output)
// A word is kept only when the sound points at one spelling: it has a single candidate, or a single candidate made
// entirely of roots the app teaches. Checked against the app's own 2,076 Hanja words, that is right 99.9% of the time.
import { readFile, writeFile } from "node:fs/promises";

const text = await readFile(process.argv[2], "utf8");
const roots = JSON.parse(await readFile(new URL("../seed/roots.json", import.meta.url), "utf8"));
const taught = new Set(roots.map((r) => r.hanja));
const licence = text.slice(0, text.search(/^[^#]/m)).trimEnd();

const by = new Map();
for (const line of text.split("\n")) {
  const [sound, hanja] = line.split(":");
  if (!/^[가-힣]{2,4}$/.test(sound) || !/^\p{Script=Han}+$/u.test(hanja || "") || [...hanja].length !== sound.length) continue;
  if (!by.has(sound)) by.set(sound, new Set());
  by.get(sound).add(hanja);
}
const out = [];
for (const [sound, set] of by) {
  const all = [...set], share = (h) => [...h].filter((c) => taught.has(c)).length / sound.length;
  const best = all.length === 1 ? all : all.filter((h) => share(h) === 1);
  if (best.length === 1 && share(best[0]) >= 0.3) out.push(`${sound}:${best[0]}`);       // with no root from the app there is nothing to show
}
await writeFile(new URL("../server/read/hanja-words.txt", import.meta.url),
  `${licence}\n#\n# Taken from libhangul's hanja.txt and shortened by tools/build_hanja_words.js.\n${out.sort().join("\n")}\n`);
console.log(`${out.length} words`);
