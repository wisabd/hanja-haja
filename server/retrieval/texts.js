// The text that gets embedded for each grammar pattern and each question, shared by
// tools/embed.js (which writes the vectors) and eval/retrieval (which scores them).
// E5 models expect "query: " / "passage: " prefixes.
//
// Choices below were picked on the retrieval eval (eval/retrieval, README section 9h):
// - grammar documents with two example sentences beat pattern + meaning alone (R@5 0.60 vs 0.38);
// - a query made of the option text alone beats the whole sentence with the option filled in
//   (0.60 vs 0.26): the sentence's topic (rain, school …) drowns out the grammar.

export const EMBED_MODEL = "multilingual-e5-small";   // Xenova/multilingual-e5-small, 384 dimensions
export const EMBED_DIMS = 384;

export function grammarText(g, examples = []) {
  const ex = examples.slice(0, 2).map((e) => e.ko).join(" ");
  return `passage: ${g.pattern}: ${g.meaning} (${g.category})${ex ? ". 예: " + ex : ""}`;
}

const UNDERLINE = /\[\[([^\]]*)\]\]/;

// Parts 1-4: option 1-4. Part 5: the underlined expression of a "similar meaning" question,
// when the question text marks it with [[…]] (the app's practice sets do; scanned papers don't).
// At explain time the search uses the learner's choice, the correct answer and part 5.
export function questionTexts(q) {
  const out = [];
  (q.options || []).forEach((o, i) => { if (o && o.trim()) out.push([i + 1, `query: ${o.trim()}`]); });
  const u = (q.stem || "").match(UNDERLINE);
  if (u && u[1].trim()) out.push([5, `query: ${u[1].trim()}`]);
  return out;
}
