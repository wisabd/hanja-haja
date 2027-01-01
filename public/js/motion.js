// Movement shared by every page. Three things move, each for a reason:
// - numbers roll up to their value when they come on screen ([data-n], and the figures listed in NUMBERS);
// - bars fill to their length, and a bar that is redrawn moves on from where it was;
// - sections rise into place the first time they are scrolled to.
// Nothing is hidden unless this file is running, and nothing moves for people who ask their device for less motion.
(() => {
  "use strict";
  if (matchMedia("(prefers-reduced-motion:reduce)").matches || !Element.prototype.animate) return;
  const OUT = "cubic-bezier(.16,1,.3,1)";
  const NUMBERS = "[data-n],#kwN,.rt em i,.nums b,.score b,.tally b,#pct,.rows .p,.tgrid.two .big";
  const RISE = ".rt>li,.tq,.gsum>*,.close,.units>li,.pnl,.two>section,.sv";
  const shown = new WeakMap();          // element -> the last number it showed

  // ---- rolling numbers: each digit is a strip of 0-9 that slides to its place. Plain text again when it stops.
  function roll(el) {
    const text = el.textContent, m = text.match(/^(\D*)(\d[\d,]*)(.*)$/s);
    if (!m || el.children.length > 0 && !el.querySelector(":scope>small:last-child") || shown.get(el) === text) return;
    const before = shown.get(el); shown.set(el, text);
    const node = [...el.childNodes].find((n) => n.nodeType === 3 && /\d/.test(n.data));
    if (!node) return;
    const num = node.data.match(/\d[\d,]*/)[0], old = (before || "").match(/\d[\d,]*/)?.[0] || "0";
    const from = old.padStart(num.length, "0").slice(-num.length);
    const box = document.createElement("span"); box.className = "roll";
    const say = document.createElement("span"); say.className = "roll-t"; say.textContent = num; box.append(say);
    [...num].forEach((ch, i) => {
      const c = document.createElement("span"); c.className = "roll-c"; c.setAttribute("aria-hidden", "true");
      if (!/\d/.test(ch)) { c.textContent = ch; box.append(c); return; }
      const a = /\d/.test(from[i]) ? Number(from[i]) : 0, b = Number(ch), turns = before ? 0 : 10;
      const strip = document.createElement("span"); strip.className = "roll-s";
      const list = []; for (let k = a; k <= b + turns || k % 10 !== b; k++) { list.push(k % 10); if (list.length > 24) break; }
      while (list[list.length - 1] !== b) list.push((list[list.length - 1] + 1) % 10);
      strip.innerHTML = list.map((d) => `<i>${d}</i>`).join("");
      c.append(strip); box.append(c);
      strip.animate([{ transform: "translateY(0)" }, { transform: `translateY(${-(list.length - 1)}em)` }].map((f) => ({ transform: f.transform.replace(/([\d.]+)em/, (_, n) => `${n * 1.3}em`) })), { duration: 900 + i * 110, easing: OUT, fill: "forwards" });
    });
    const at = node.data.indexOf(num), tail = node.data.slice(at + num.length);
    const whole = node.data, rest = document.createTextNode(tail);
    node.data = whole.slice(0, at); node.after(box, rest);
    setTimeout(() => { if (box.isConnected) { box.remove(); rest.remove(); node.data = whole; } }, 1000 + num.length * 110);
  }

  // ---- bars
  const widths = new Map();             // where each page's bars stood, so a redrawn one carries on
  function fill(bar) {
    const key = `${bar.closest("section,.deckbar,li,a")?.className || ""}|${[...document.querySelectorAll(".meter i,.trow .m i")].indexOf(bar)}`;
    const from = widths.get(key) || "0%", to = bar.style.width;
    widths.set(key, to);
    if (to && from !== to) bar.animate([{ width: from }, { width: to }], { duration: 800, easing: OUT, delay: from === "0%" ? 120 : 0, fill: "backwards" });
  }

  const seen = new IntersectionObserver((list) => {
    let i = 0;
    for (const e of list) {
      if (!e.isIntersecting) continue;
      const el = e.target; seen.unobserve(el);
      if (el.matches(NUMBERS)) roll(el);
      else if (el.matches(".meter i,.trow .m i")) fill(el);
      else if (el.style.opacity === "0") {
        el.style.opacity = "";
        el.animate([{ opacity: 0, transform: "translateY(18px)" }, { opacity: 1, transform: "none" }], { duration: 520, easing: OUT, delay: Math.min(i++, 5) * 55, fill: "backwards" });
      }
    }
  });

  const born = performance.now(), risen = new Set();
  function look(root) {
    const all = (sel) => [...(root.matches?.(sel) ? [root] : []), ...root.querySelectorAll(sel)];
    // a number on the front panel that is still out of sight stays as it is, so that nothing else moves while the panels slide
    all(NUMBERS).forEach((el) => { if (el.closest("[inert]")) shown.set(el, el.textContent); else if (!el.closest(".roll")) seen.observe(el); });
    all(".meter i,.trow .m i").forEach((el) => seen.observe(el));
    // sections rise once per view: answering a question or flipping a card redraws the page and must not replay it
    const view = location.pathname + location.hash;
    if (risen.has(view) && performance.now() - born > 2500) return;
    all(RISE).forEach((el) => { if (el.parentElement.closest(RISE) || el.closest("dialog") || el.hidden) return; el.style.opacity = "0"; seen.observe(el); });
    setTimeout(() => risen.add(view), 900);
  }
  new MutationObserver((list) => {
    const roots = new Set();
    for (const m of list) {
      if (m.target.closest?.(".roll")) continue;
      const num = m.target.closest?.(NUMBERS);
      if (num && !num.querySelector(".roll")) { if (num.textContent !== shown.get(num)) seen.observe(num); continue; }
      for (const n of m.addedNodes) if (n.nodeType === 1 && !n.classList.contains("roll") && n.isConnected) roots.add(n);
    }
    roots.forEach(look);
  }).observe(document.body, { childList: true, subtree: true });
  look(document.body);
  document.documentElement.classList.add("moves");
})();
