// Shared page shell: the Ctrl/⌘ K search palette and the study-day log used by the Today dashboard.
// The sidebar itself is plain HTML in each page; this file only adds behaviour.
(() => {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const enc = encodeURIComponent;
  const IS_HAN = /\p{Script=Han}/u;
  const onRoots = /roots\.html$/.test(location.pathname);
  const R = onRoots ? "" : "roots.html";            // links into the reader

  // ---- study days: one entry per local date a page was opened, for the streak and heatmap
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  try {
    const days = JSON.parse(localStorage.getItem("hh-days") || "[]");
    if (days[days.length - 1] !== today()) { days.push(today()); localStorage.setItem("hh-days", JSON.stringify(days.slice(-400))); }
  } catch { /* storage off: no streak */ }

  // ---- palette
  const PAGES = [
    ["家", "처음 · Home", "index.html"], ["根", "어근 · Browse roots", `${R}#/`], ["字", "카드 · Flashcards", `${R}#/cards`],
    ["復", "복습 · Cards due today", `${R}#/cards?deck=due`], ["文", "문법 · Grammar", "grammar.html"],
    ["試", "시험 · TOPIK practice", "practice.html"], ["話", "역할극 · Role-play", "roleplay.html"], ["人", "계정 · Account", "account.html"],
  ];
  const bg = document.createElement("div");
  bg.className = "pal-bg";
  bg.innerHTML = `<div class="pal" role="dialog" aria-modal="true" aria-label="Search">
    <input type="search" placeholder="Search 學 · 학교 · ㅎㄱ · school, or a page" aria-label="Search" autocomplete="off" spellcheck="false">
    <div class="res" role="listbox"></div>
    <div class="tip"><span>↑↓ move</span><span>Enter open</span><span>Esc close</span></div></div>`;
  document.body.appendChild(bg);
  const input = bg.querySelector("input"), res = bg.querySelector(".res");
  let data = null, sel = 0, links = [];

  const load = () => data || (data = Promise.all(["/api/roots", "/api/cards"].map((u) => fetch(u).then((r) => r.json())))
    .then(([roots, cards]) => ({ roots: roots.filter((r) => !r.see), cards })).catch(() => ({ roots: [], cards: [] })));

  const INITIALS = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
  const cho = (s) => [...s].map((ch) => { const c = ch.codePointAt(0); return c >= 0xac00 && c <= 0xd7a3 ? INITIALS[Math.floor((c - 0xac00) / 588)] : ch; }).join("");

  function find(q, d) {
    const ql = q.toLowerCase();
    let roots = [], words = [];
    if (IS_HAN.test(q)) {
      roots = d.roots.filter((r) => r.hanja && q.includes(r.hanja));
      words = d.cards.filter((c) => c.hanja && c.hanja.includes(q));
    } else if (/^[ㄱ-ㅎ]+$/.test(q)) {
      words = d.cards.filter((c) => cho(c.hangul).startsWith(q)).sort((a, b) => a.hangul.length - b.hangul.length);
    } else if (/[가-힣]/.test(q)) {
      roots = d.roots.filter((r) => r.hangul === q);
      words = d.cards.filter((c) => c.hangul.includes(q));
      const rank = (c) => (c.hangul === q ? 0 : c.hangul.startsWith(q) ? 1 : 2);
      words.sort((a, b) => rank(a) - rank(b) || a.hangul.length - b.hangul.length);
    } else {
      words = d.cards.filter((c) => (c.meaning || "").toLowerCase().includes(ql));
      const rank = (c) => ((c.meaning || "").toLowerCase().split(/[,;]\s*/).includes(ql) ? 0 : 1);
      words.sort((a, b) => rank(a) - rank(b) || a.hangul.length - b.hangul.length);
      roots = d.roots.filter((r) => (r.gloss || "").toLowerCase().split(/[,;]\s*/).some((g) => g.startsWith(ql)));
    }
    return { roots: roots.slice(0, 5), words: words.slice(0, 8) };
  }

  async function draw() {
    const q = input.value.trim().normalize("NFC");
    const pages = PAGES.filter((p) => !q || p[1].toLowerCase().includes(q.toLowerCase()));
    let html = "";
    if (q) {
      const { roots, words } = find(q, await load());
      if (input.value.trim().normalize("NFC") !== q) return;          // typed on meanwhile
      if (words.length) html += `<div class="grp">단어 · WORDS</div>` + words.map((c) =>
        `<a href="${R}#/w/${enc(c.id)}"><b>${esc((c.hanja || "")[0] || "·")}</b>${esc(c.hangul)} · ${esc(c.meaning)}<em>${esc(c.hanja || "")}${c.level ? ` · TOPIK ${esc(c.level)}` : ""}</em></a>`).join("");
      if (roots.length) html += `<div class="grp">어근 · ROOTS</div>` + roots.map((r) =>
        `<a href="${R}#/r/${enc(r.id)}"><b>${esc(r.hanja || r.hangul)}</b>${esc(r.hangul)} · ${esc(r.gloss)}<em>${(r.words || []).length} words</em></a>`).join("");
      html += `<div class="grp">찾기 · SEARCH</div><a href="${R}#/s/${enc(q)}"><b>⌕</b>All results for “${esc(q)}”</a>`;
    }
    if (pages.length) html += `<div class="grp">페이지 · PAGES</div>` + pages.map((p) => `<a href="${p[2]}"><b>${p[0]}</b>${esc(p[1])}</a>`).join("");
    res.innerHTML = html || `<div class="none">Nothing found.</div>`;
    links = [...res.querySelectorAll("a")];
    sel = 0; mark();
  }
  const mark = () => links.forEach((a, i) => { a.classList.toggle("sel", i === sel); if (i === sel) a.scrollIntoView({ block: "nearest" }); });
  const open = () => { bg.classList.add("on"); input.value = ""; draw(); input.focus(); load(); };
  const close = () => { bg.classList.remove("on"); };

  let t;
  input.addEventListener("input", () => { clearTimeout(t); t = setTimeout(draw, 80); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (links.length) { sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + links.length) % links.length; mark(); } }
    else if (e.key === "Enter" && links[sel]) { e.preventDefault(); links[sel].click(); }
  });
  res.addEventListener("click", (e) => { if (e.target.closest("a")) close(); });
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); bg.classList.contains("on") ? close() : open(); }
    else if (e.key === "Escape" && bg.classList.contains("on")) close();
  });
  document.querySelectorAll("[data-cmdk]").forEach((b) => {
    b.addEventListener("click", open);
    const k = b.querySelector("kbd"); if (k && /Mac|iPhone|iPad/.test(navigator.platform)) k.textContent = "⌘K";
  });
})();
