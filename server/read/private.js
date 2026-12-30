// Hides private details in a sentence before it is sent to Claude or kept on a card: links, email addresses, numbers
// (accounts, phones, addresses, amounts) and the names the analyser recognises. It can miss a name, and the page says so.
export const HIDDEN = "○○";
const SMALL = /^\s*(월|일|시|분|주|달|개|명|번|년|살|층|박|퍼센트|%)/;             // 5일, 2년: helps a learner and says little

export const maskNumbers = (s) => s
  .replace(/(https?:\/\/|www\.)\S+/gi, HIDDEN)
  .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, HIDDEN)
  .replace(/\d(?:[\d,.\-–/:() ]*\d)?/g, (m, at, all) => (m.length <= 2 && SMALL.test(all.slice(at + m.length)) ? m : HIDDEN));

// names: [{ start, end }] in s, from analyse()
export function hide(s, names) {
  let out = "", at = 0;
  for (const n of names) { if (n.start < at) continue; out += maskNumbers(s.slice(at, n.start)) + HIDDEN; at = n.end; }
  return out + maskNumbers(s.slice(at));
}

// The sentence around a word, shortened to `max` characters with the word kept in view
export function sentenceAt(text, start, end, max = 140) {
  let a = start, b = end;
  while (a > 0 && !/[\n.!?…]/.test(text[a - 1])) a--;
  while (b < text.length && !/[\n.!?…]/.test(text[b])) b++;
  if (b < text.length && text[b] !== "\n") b++;
  if (b - a > max) {
    if (start - a > max / 2) { a = text.lastIndexOf(" ", Math.floor(start - max / 2)) + 1 || a; if (a > start) a = start; }
    if (b - a > max) { const cut = text.lastIndexOf(" ", a + max); b = cut > end ? cut : Math.max(end, a + max); }
  }
  while (a < start && /\s/.test(text[a])) a++;
  return { start: a, end: b };
}
