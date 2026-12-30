// Which look the app wears. "ink" is the normal one; "cosy" (포근, yellow) is on trial.
// Open any page with ?style=cosy to turn it on in this browser and ?style=ink to go back.
// Loaded in <head>, before the page is painted, so the look never flashes.
(() => {
  "use strict";
  const KEY = "hh-style";
  const asked = new URLSearchParams(location.search).get("style");
  let style = null;
  try {
    if (asked === "cosy") localStorage.setItem(KEY, "cosy");
    else if (asked === "ink") localStorage.removeItem(KEY);
    style = localStorage.getItem(KEY);
  } catch { style = asked; }                      // storage off: the look lasts for this page only
  if (style !== "cosy") return;
  document.documentElement.dataset.style = "cosy";
  const font = document.createElement("link");
  font.rel = "stylesheet";
  font.href = "https://fonts.googleapis.com/css2?family=Nanum+Gothic:wght@400;700;800&family=Noto+Sans+KR:wght@900&display=swap";
  const js = document.createElement("script");
  js.src = "js/cosy.js";
  document.head.append(font, js);
})();
