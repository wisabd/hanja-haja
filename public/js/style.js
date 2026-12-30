// Which look the app wears. "cosy" (포근, yellow) is the normal one; "ink" (paper and red seals) is the look before it.
// A link at the bottom of every page switches between them, and so does ?style=ink or ?style=cosy. This browser remembers.
// Loaded in <head>, before the page is painted, so the look never flashes.
(() => {
  "use strict";
  const KEY = "hh-style";
  const asked = new URLSearchParams(location.search).get("style");
  let style = asked;                              // storage off: the look lasts for this page only
  try {
    if (asked === "ink") localStorage.setItem(KEY, "ink");
    else if (asked === "cosy") localStorage.removeItem(KEY);
    style = localStorage.getItem(KEY);
  } catch { /* private mode */ }
  const ink = style === "ink";

  if (!ink) {
    document.documentElement.dataset.style = "cosy";
    const font = document.createElement("link");
    font.rel = "stylesheet";
    font.href = "https://fonts.googleapis.com/css2?family=Nanum+Gothic:wght@400;700;800&family=Noto+Sans+KR:wght@900&display=swap";
    const js = document.createElement("script");
    js.src = "js/cosy.js";
    document.head.append(font, js);
  }

  document.addEventListener("DOMContentLoaded", () => {
    const p = document.createElement("p");
    p.className = "restyle";
    p.innerHTML = `<button type="button">${ink ? "노란 디자인으로 · Use the yellow design" : "예전 디자인으로 · Use the old design"}</button>`;
    p.firstChild.addEventListener("click", () => { const to = new URL(location.href); to.searchParams.set("style", ink ? "cosy" : "ink"); location.href = to; });   // keeps the page's own query and #/…
    document.body.append(p);
  });
})();
