// Let's Learn Hanja — minimal reader. Plain JS, no build step.
// Reads /api/roots, /api/cards and /api/hanja-index (served from Postgres) and assets/… relative to this page.
"use strict";

const view = document.getElementById("view");
const qInput = document.getElementById("q");
const D = {};                      // loaded data
const INITIALS = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const SECTIONS = "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ".split("");
const IS_HAN = /\p{Script=Han}/u;

// ------------------------------------------------------------------ helpers
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const enc = encodeURIComponent;
const byLevel = (a, b) => (a.level || "").length - (b.level || "").length;   // TOPIK I before II

function choseong(s) {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0);
    out += c >= 0xac00 && c <= 0xd7a3 ? INITIALS[Math.floor((c - 0xac00) / 588)] : ch;
  }
  return out;
}

function rootLabel(r) {
  return r.hanja ? `<span class="han">${esc(r.hanja)}</span> ${esc(r.hangul)}` : esc(r.hangul);
}
function rootChip(key, wordKey) {
  const r = D.roots.get(key);
  if (!r) return "";
  const href = `#/r/${enc(key)}` + (wordKey ? `/${enc(wordKey)}` : "");
  return `<a class="chip" href="${href}">${rootLabel(r)}</a>`;
}
function resolve(key) {                   // follow "see" stubs (란-難 → 난-難)
  const r = D.roots.get(key);
  return r && r.see ? D.roots.get(r.see) : r;
}
function lvl(l) { return l ? `<span class="lvl ${l === "II" ? "II" : "I"}">TOPIK ${esc(l)}</span>` : ""; }
function img(src, alt) {
  return src ? `<img class="pic" src="${esc(src)}" alt="${esc(alt)}" loading="lazy">` : "";
}

// ---------------------------------------------------------------- load data
async function load() {
  const get = (u) => fetch(u).then((r) => {
    if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
    return r.json();
  });
  const [roots, cards, hanjaIndex] = await Promise.all(
    ["/api/roots", "/api/cards", "/api/hanja-index"].map(get));

  D.rootList = roots;
  D.roots = new Map(roots.map((r) => [r.id, r]));
  D.cardList = cards;
  D.cards = new Map(cards.map((c) => [c.id, c]));
  D.hanjaIndex = hanjaIndex;
  // "My words": words saved from role-play conversations (empty if not signed in)
  D.mine = await fetch("/api/my-words").then((r) => (r.ok ? r.json() : [])).catch(() => []);
  for (const c of cards) {
    c._cho = choseong(c.hangul);
    c._mean = (c.meaning || "").toLowerCase();
  }
  // same-sound roots, in book order (roots.json is already sorted)
  D.bySound = new Map();
  for (const r of roots) {
    if (r.see) continue;
    if (!D.bySound.has(r.hangul)) D.bySound.set(r.hangul, []);
    D.bySound.get(r.hangul).push(r);
  }
}

// ------------------------------------------------------------------- views
function browse(section = "ㄱ") {
  const tabs = SECTIONS.map((s) =>
    `<a href="#/b/${enc(s)}" class="${s === section ? "on" : ""}">${s}</a>`).join("");
  const rows = [];
  const BASE = { ㄲ: "ㄱ", ㄸ: "ㄷ", ㅃ: "ㅂ", ㅆ: "ㅅ", ㅉ: "ㅈ" };   // 쌍 initials file under their base
  for (const [sound, rs] of D.bySound) {
    if ((BASE[rs[0].section] || rs[0].section) !== section) continue;
    rows.push(`<div class="sound"><b>${esc(sound)}</b><div class="chips">${
      rs.map((r) => `<a class="chip" href="#/r/${enc(r.id)}" title="${esc(r.gloss)}">${
        r.hanja ? `<span class="han">${esc(r.hanja)}</span>` : esc(r.hangul)}</a>`).join("")
    }</div></div>`);
  }
  return `<div class="tabs">${tabs}</div>${rows.join("") || `<p class="muted">No roots in ${section}.</p>`}`;
}

function rootPage(key, focusWord) {
  let r = D.roots.get(key);
  if (!r) return `<p>Root not found: ${esc(key)}</p>`;
  if (r.see) { location.replace(`#/r/${enc(r.see)}`); return ""; }

  const siblings = (D.bySound.get(r.hangul) || []).filter((x) => x.id !== r.id);
  const meta = [];
  if (r.alt) meta.push(`also spelled ${r.alt.map(esc).join(", ")}`);
  if (siblings.length) meta.push(`other ${esc(r.hangul)} roots: ${siblings.map((s) => rootChip(s.id)).join(" ")}`);

  const entries = (r.words || []).map((w) => {
    const hw = w.segments
      ? w.segments.map((s) => (s.root ? `<b>${esc(s.text)}</b>` : esc(s.text))).join("")
      : esc(w.hangul);
    const card = D.cards.get(w.id);
    const ex = card && card.examples && card.examples[0];
    return `<li class="entry" id="w-${esc(w.id)}">
      <div class="line">
        <a class="hw" href="#/w/${enc(w.id)}">${hw}${w.hada ? "*" : ""}</a>
        <span class="mean">${esc(w.meaning)}</span>
        ${w.literal ? `<span class="lit">${esc(w.literal)}</span>` : ""}
        ${w.hanja ? `<span class="hj">${esc(w.hanja)}</span>` : ""}
        ${lvl(w.level)}
      </div>
      ${(w.phrases || []).map((p) => `<div class="phrase">${esc(p.ko)} — <span class="muted">${esc(p.en)}</span></div>`).join("")}
      ${(w.sub || []).map((s) => `<div class="sub">└ <a href="#/w/${enc(s.id)}">${esc(s.hangul)}${s.hada ? "*" : ""}</a> <span class="muted">${esc(s.meaning)}</span></div>`).join("")}
      ${ex ? `<div class="ex">${esc(ex.ko)} · ${esc(ex.en)}</div>` : ""}
      ${w.alsoIn ? `<div class="also">also in ${w.alsoIn.map((k) => rootChip(k, w.id)).join("")}</div>` : ""}
    </li>`;
  }).join("");

  setTimeout(() => {
    if (!focusWord) return window.scrollTo(0, 0);
    const el = document.getElementById(`w-${focusWord}`);
    if (el) { el.scrollIntoView({ block: "center" }); el.classList.add("hl"); setTimeout(() => el.classList.remove("hl"), 1600); }
  });

  return `<div class="root-head">
      <span class="s">${esc(r.hangul)}</span>${r.hanja ? `<span class="h">${esc(r.hanja)}</span>` : ""}
      <span class="g">${esc(r.gloss)}</span>
      ${r.standalone ? `<span class="tag" title="also used as a word on its own">word</span>` : ""}
    </div>
    <div class="meta">${meta.join(" · ") || "&nbsp;"} · <a href="#/cards?root=${enc(r.id)}">study these as cards</a></div>
    <ol class="entries">${entries || `<li class="muted">No words.</li>`}</ol>`;
}

function wordPage(key) {
  const c = D.cards.get(key);
  if (!c) return `<p>Word not found: ${esc(key)}</p>`;
  return `<div class="word-big">${esc(c.hangul)}</div>
    <div class="line"><span class="hj" style="font-size:1.4em">${esc(c.hanja || "")}</span>
      <span class="mean">${esc(c.meaning)}</span>${lvl(c.level)}</div>
    ${img(c.card, c.hangul)}
    ${(c.examples || []).map((e) => `<p>${esc(e.ko)}<br><span class="muted">${esc(e.en)}</span></p>${img(e.scene, e.ko)}`).join("")}
    ${c.roots ? `<h2>Roots</h2><div class="chips">${c.roots.map((k) => rootChip(resolve(k)?.id || k, c.id)).join("")}</div>` : ""}`;
}

// ------------------------------------------------------------------ search
function search(raw) {
  const q = raw.trim().normalize("NFC");
  if (!q) return { roots: [], words: [] };
  const ql = q.toLowerCase();
  let roots = [], words = [];

  if (IS_HAN.test(q)) {                                       // Hanja: 家, 家族
    const chars = [...q].filter((ch) => IS_HAN.test(ch));
    for (const ch of new Set(chars)) for (const k of D.hanjaIndex[ch] || []) roots.push(D.roots.get(k));
    words = D.cardList.filter((c) => c.hanja && c.hanja.includes(q));
    if (!words.length) words = D.cardList.filter((c) => c.hanja && chars.every((ch) => c.hanja.includes(ch)));
  } else if (/^[ㄱ-ㅎ]+$/.test(q)) {                           // initials: ㄱㅈ
    words = D.cardList.filter((c) => c._cho.startsWith(q));
    words.sort((a, b) => (a._cho.length !== q.length) - (b._cho.length !== q.length) || a.hangul.length - b.hangul.length || byLevel(a, b));
  } else if (/[가-힣]/.test(q)) {                             // Hangul: 가족, 가
    const seen = new Set();
    for (const r of D.rootList) {
      const t = resolve(r.id);
      if (r.hangul === q && t && !seen.has(t.id)) { seen.add(t.id); roots.push(t); }
    }
    words = D.cardList.filter((c) => c.hangul.includes(q));
    const rank = (c) => (c.hangul === q ? 0 : c.hangul.startsWith(q) ? 1 : 2);
    words.sort((a, b) => rank(a) - rank(b) || byLevel(a, b) || a.hangul.length - b.hangul.length);
  } else {                                                    // English: family
    const re = new RegExp(`\\b${ql.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
    words = D.cardList.filter((c) => c._mean.includes(ql));
    const rank = (c) => (c._mean.split(/[,;]\s*/).includes(ql) ? 0 : re.test(c._mean) ? 1 : 2);
    words.sort((a, b) => rank(a) - rank(b) || byLevel(a, b) || a.hangul.length - b.hangul.length);
    roots = D.rootList.filter((r) => !r.see && r.gloss && re.test(r.gloss.toLowerCase()));
  }
  return { roots: roots.filter(Boolean).slice(0, 40), words: words.slice(0, 80) };
}

function searchPage(q) {
  const { roots, words } = search(q);
  if (!roots.length && !words.length) return `<p class="muted">Nothing found for “${esc(q)}”.</p>`;
  return `${roots.length ? `<h2>Roots</h2><ul class="hits">${roots.map((r) =>
      `<li><a class="k" href="#/r/${enc(r.id)}">${rootLabel(r)}</a><span class="muted">${esc(r.gloss)}</span>
       <span class="lvl">${(r.words || []).length} words</span></li>`).join("")}</ul>` : ""}
    ${words.length ? `<h2>Words</h2><ul class="hits">${words.map((c) =>
      `<li><a class="k" href="#/w/${enc(c.id)}">${esc(c.hangul)}</a>
       <span class="hj">${esc(c.hanja || "")}</span><span>${esc(c.meaning)}</span>${lvl(c.level)}</li>`).join("")}</ul>` : ""}`;
}

// ------------------------------------------------------------- flashcards
const deck = { key: "", list: [], i: 0, flipped: false };

function buildDeck(params) {
  const root = params.get("root");
  const name = params.get("deck") || "I";
  const key = root ? `root:${root}` : name;
  if (deck.key === key) return;
  let list;
  if (root) {
    const r = resolve(root);
    const keys = new Set();
    for (const w of (r && r.words) || []) { keys.add(w.id); (w.sub || []).forEach((s) => keys.add(s.id)); }
    list = [...keys].map((k) => D.cards.get(k)).filter(Boolean);
  } else if (name === "I") list = D.cardList.filter((c) => c.level === "I");
  else if (name === "II") list = D.cardList.filter((c) => c.level === "II");
  else if (name === "mine") list = D.mine.map((m) => D.cards.get(m.word_key)).filter(Boolean);
  else list = D.cardList.filter((c) => c.level === "I");
  Object.assign(deck, { key, list, i: 0, flipped: false });
}

function cardsPage(params) {
  buildDeck(params);
  const root = params.get("root");
  const c = deck.list[deck.i];
  const picker = root
    ? `<span>Deck: ${rootChip(resolve(root)?.id || root)} <a class="muted" href="#/cards">all decks</a></span>`
    : `<select id="deck">
        ${[["I", "TOPIK I"], ["II", "TOPIK II"], ["mine", `My words (${D.mine.length})`]].map(([v, l]) =>
          `<option value="${v}" ${deck.key === v ? "selected" : ""}>${l}</option>`).join("")}
      </select>`;
  if (!c) return `<div class="deckbar">${picker}</div><p class="muted">${deck.key === "mine"
    ? 'No saved words yet. Save words from a <a href="roleplay.html">role-play conversation</a> and they appear here.'
    : "This deck is empty."}</p>`;

  const back = `<div class="back">
      <div class="word-big">${esc(c.hangul)} <span class="hj" style="font-size:.55em">${esc(c.hanja || "")}</span></div>
      <div>${esc(c.meaning)} ${lvl(c.level)}</div>
      ${img(c.card, c.hangul)}
      ${(c.examples || []).slice(0, 1).map((e) => `<p>${esc(e.ko)}<br><span class="muted">${esc(e.en)}</span></p>${img(e.scene, e.ko)}`).join("")}
      ${c.roots ? `<div class="also">roots ${c.roots.map((k) => rootChip(resolve(k)?.id || k, c.id)).join("")}</div>` : ""}
    </div>`;
  return `<div class="deckbar">${picker}<button id="shuffle">Shuffle</button>
      <span class="muted">${deck.i + 1} / ${deck.list.length}</span></div>
    <div class="card ${c.level === "II" ? "II" : ""}" id="card">${deck.flipped ? back
      : `<div class="front">${esc(c.hangul)}</div><div class="hint">tap or press space to flip</div>`}</div>
    <div class="nav-row"><button id="prev">← Prev</button><button id="next">Next →</button></div>`;
}

function wireCards() {
  const rerender = () => render();
  document.getElementById("card")?.addEventListener("click", (e) => {
    if (e.target.closest("a")) return;
    deck.flipped = !deck.flipped; rerender();
  });
  document.getElementById("prev")?.addEventListener("click", () => step(-1));
  document.getElementById("next")?.addEventListener("click", () => step(1));
  document.getElementById("shuffle")?.addEventListener("click", () => {
    for (let i = deck.list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck.list[i], deck.list[j]] = [deck.list[j], deck.list[i]];
    }
    deck.i = 0; deck.flipped = false; rerender();
  });
  document.getElementById("deck")?.addEventListener("change", (e) => { location.hash = `#/cards?deck=${e.target.value}`; });
}
function step(d) {
  if (!deck.list.length) return;
  deck.i = (deck.i + d + deck.list.length) % deck.list.length;
  deck.flipped = false; render();
}
document.addEventListener("keydown", (e) => {
  if (!location.hash.startsWith("#/cards") || e.target === qInput || e.target.tagName === "SELECT") return;
  if (e.key === " ") { e.preventDefault(); deck.flipped = !deck.flipped; render(); }
  else if (e.key === "ArrowRight") step(1);
  else if (e.key === "ArrowLeft") step(-1);
});

// ------------------------------------------------------------------ router
function render() {
  const hash = location.hash.slice(1) || "/";
  const [path, query = ""] = hash.split("?");
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  const params = new URLSearchParams(query);
  let html;
  if (parts[0] === "r") html = rootPage(parts[1], parts[2]);
  else if (parts[0] === "w") html = wordPage(parts[1]);
  else if (parts[0] === "s") html = searchPage(parts.slice(1).join("/"));
  else if (parts[0] === "cards") html = cardsPage(params);
  else html = browse(parts[0] === "b" ? parts[1] : undefined);
  view.innerHTML = html;
  if (parts[0] !== "s" && document.activeElement !== qInput) qInput.value = "";
  const onCards = parts[0] === "cards";
  document.querySelectorAll("#subnav a").forEach((a) =>
    a.classList.toggle("on", (a.getAttribute("href") === "#/cards") === onCards));
  document.querySelectorAll(".links a[data-sec]").forEach((a) =>       // site menu: Roots vs Words
    a.toggleAttribute("aria-current", (a.dataset.sec === "cards") === onCards));
  document.querySelectorAll(".links a[aria-current]").forEach((a) => a.setAttribute("aria-current", "page"));
  if (parts[0] === "cards") wireCards();
  if (!["r", "cards"].includes(parts[0])) window.scrollTo(0, 0);
}

let typing;
qInput.addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(() => {
    const q = qInput.value.trim();
    const target = q ? `#/s/${enc(q)}` : "#/";
    if (location.hash.startsWith("#/s/")) history.replaceState(null, "", target);
    else history.pushState(null, "", target);
    render();
  }, 150);
});
window.addEventListener("hashchange", render);
window.addEventListener("popstate", render);

load().then(render).catch((err) => {
  view.innerHTML = `<div class="err"><b>Could not load the data.</b><br>${esc(err.message)}<br><br>
    Start the server with <code>npm start</code> (after <code>npm run db:setup</code>) and open
    <code>http://localhost:3000/roots.html</code>. Check that Postgres is running and <code>DATABASE_URL</code> in <code>.env</code> is right.</div>`;
});
