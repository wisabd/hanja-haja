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
  // cards made on the Read anything page: words outside the dictionary, and the sentences the learner chose to keep
  for (const r of await fetch("/api/read/cards").then((x) => (x.ok ? x.json() : [])).catch(() => [])) {
    if (r.own) D.cards.set(r.key, { id: r.key, hangul: r.form, meaning: r.meaning, ...(r.hanja ? { hanja: r.hanja } : {}), ...(r.roots.length ? { roots: r.roots } : {}) });
    if (r.sentence && D.cards.has(r.key)) D.cards.get(r.key).found = r.sentence;
  }
  // card reviews saved in the database (js/shell.js merges this browser's copy into them)
  const synced = window.HHSync && await window.HHSync.ready();
  if (synced) { SRS = synced.cards; RECALL = synced.recall; }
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
        r.hanja ? `<span class="han">${esc(r.hanja)}</span>` : esc(r.hangul)}<small lang="en">${esc((r.gloss || "").split(/[,;]/)[0])}</small></a>`).join("")
    }</div></div>`);
  }
  return `<nav class="tabs" aria-label="First consonant">${tabs}</nav><div class="pnl sounds">${rows.join("") || `<p class="muted">No roots in ${section}.</p>`}</div>`;
}

function rootPage(key, focusWord) {
  let r = D.roots.get(key);
  if (!r) return `<p>Root not found: ${esc(key)}</p>`;
  if (r.see) { location.replace(`#/r/${enc(r.see)}`); return ""; }
  try { localStorage.setItem("hh-last-root", JSON.stringify({ id: r.id, hanja: r.hanja, hangul: r.hangul, gloss: r.gloss, words: (r.words || []).map((w) => w.id) })); } catch { /* private mode */ }

  const siblings = (D.bySound.get(r.hangul) || []).filter((x) => x.id !== r.id);
  const words = r.words || [];
  const nI = words.filter((w) => w.level === "I").length, nII = words.filter((w) => w.level === "II").length;
  const known = words.filter((w) => srsState(w.id) === "known").length;

  const entries = words.map((w) => {
    const hw = w.segments
      ? w.segments.map((s) => (s.root ? `<b>${esc(s.text)}</b>` : esc(s.text))).join("")
      : esc(w.hangul);
    const card = D.cards.get(w.id);
    const ex = card && card.examples && card.examples[0];
    const st = srsState(w.id);
    return `<li class="entry" id="w-${esc(w.id)}">
      <div class="line">
        <a class="hw" href="#/w/${enc(w.id)}">${w.hanja ? `<span class="rb">${esc(w.hanja)}</span>` : ""}<span>${hw}${w.hada ? "*" : ""}</span></a>
        <span class="mean">${esc(w.meaning)}${w.literal ? ` <span class="lit">${esc(w.literal)}</span>` : ""}</span>
        ${st ? `<span class="st ${st}" title="${st === "known" ? "You know this card" : "Still learning"}">${st === "known" ? "외웠어요" : "외우는 중"}</span>` : ""}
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

  const glyph = r.hanja || r.hangul;
  return `<div class="rhead">
      <div class="glyph han" aria-hidden="true">${esc(glyph)}${r.hanja ? `<span class="seal">${esc(r.hanja)}</span>` : ""}</div>
      <div class="rinfo">
        <h1><span class="s">${esc(r.hangul)}</span> ${esc(r.gloss)}</h1>
        <div class="chiprow"><span class="chipx">${words.length} word${words.length === 1 ? "" : "s"}</span>${nI ? `<span class="chipx">TOPIK I · ${nI}</span>` : ""}${nII ? `<span class="chipx">TOPIK II · ${nII}</span>` : ""}
          <span class="chipx r">${known}/${words.length} known</span>${r.standalone ? `<span class="chipx" title="also used as a word on its own">also a word</span>` : ""}${r.alt ? `<span class="chipx">also spelled ${r.alt.map(esc).join(", ")}</span>` : ""}</div>
        <div class="racts"><a class="btn ink" href="#/cards?root=${enc(r.id)}">카드 ${words.length}장 공부하기 <small lang="en">Study</small></a>
          <a class="btn" href="#/recall?mode=root&root=${enc(r.id)}">떠올려서 쓰기 <small lang="en">From memory</small></a>
          ${siblings.length ? `<span class="muted">같은 소리 <span lang="en">Same sound</span></span> ${siblings.map((s) => rootChip(s.id)).join(" ")}` : ""}</div>
      </div>
    </div>
    <div class="rgrid">
      ${words.length > 1 ? `<div class="pnl graph"><h3><span>한자 가족 <small lang="en">Family</small></span><span>${Math.min(words.length, 14)} words</span></h3>${familyGraph(r)}
        <p class="gcap">Words built on ${esc(glyph)} (inside), and the other roots they use (outside).</p></div>` : ""}
      <ol class="entries">${entries || `<li class="muted">No words.</li>`}</ol>
    </div>`;
}

// The root in the middle, up to 14 of its words around it, and those words' other roots on the outside.
function familyGraph(r) {
  const W = 380, H = 440, cx = W / 2, cy = H / 2;
  const ws = (r.words || []).slice(0, 14);
  const outer = new Map();
  ws.forEach((w, i) => {
    const a = (i / ws.length) * Math.PI * 2 - Math.PI / 2;
    w._x = cx + Math.cos(a) * (i % 2 ? 124 : 106); w._y = cy + Math.sin(a) * (i % 2 ? 146 : 118);
    for (const k of w.alsoIn || []) {
      const o = resolve(k);
      if (!o || o.id === r.id) continue;
      if (!outer.has(o.id)) outer.set(o.id, { r: o, ws: [] });
      outer.get(o.id).ws.push(w);
    }
  });
  const os = [...outer.values()].slice(0, 12);
  os.forEach((o, i) => {
    const a = (i / os.length) * Math.PI * 2 - Math.PI / 2 + 0.26;
    o.x = cx + Math.cos(a) * 172; o.y = cy + Math.sin(a) * 200;
  });
  let s = "";
  for (const o of os) for (const w of o.ws) s += `<line x1="${w._x.toFixed(1)}" y1="${w._y.toFixed(1)}" x2="${o.x.toFixed(1)}" y2="${o.y.toFixed(1)}" class="lo"/>`;
  for (const w of ws) s += `<line x1="${cx}" y1="${cy}" x2="${w._x.toFixed(1)}" y2="${w._y.toFixed(1)}" class="li"/>`;
  for (const o of os) s += `<a href="#/r/${enc(o.r.id)}"><title>${esc(o.r.hangul)} · ${esc(o.r.gloss)}</title><circle cx="${o.x.toFixed(1)}" cy="${o.y.toFixed(1)}" r="17" class="no"/><text x="${o.x.toFixed(1)}" y="${(o.y + 6).toFixed(1)}" class="to">${esc(o.r.hanja || o.r.hangul)}</text></a>`;
  for (const w of ws) {
    const wd = Math.max(46, [...w.hangul].length * 13 + 18);
    s += `<a href="#/w/${enc(w.id)}"><title>${esc(w.meaning)}</title><rect x="${(w._x - wd / 2).toFixed(1)}" y="${(w._y - 12).toFixed(1)}" width="${wd}" height="24" rx="12" class="nw ${srsState(w.id) || ""}"/><text x="${w._x.toFixed(1)}" y="${(w._y + 4.5).toFixed(1)}" class="tw">${esc(w.hangul)}</text></a>`;
  }
  s += `<circle cx="${cx}" cy="${cy}" r="38" class="nc"/><text x="${cx}" y="${cy + 14}" class="tc">${esc(r.hanja || r.hangul)}</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Family graph of ${esc(r.hanja || r.hangul)}">${s}</svg>`;
}

function wordPage(key) {
  const c = D.cards.get(key);
  if (!c) return `<p>Word not found: ${esc(key)}</p>`;
  return `<div class="pnl wordp"><div class="word-big">${esc(c.hangul)}</div>
    <div class="line"><span class="hj" style="font-size:1.4em">${esc(c.hanja || "")}</span>
      <span class="mean">${esc(c.meaning)}</span>${lvl(c.level)}</div>
    ${img(c.card, c.hangul)}
    ${c.found ? `<p>${esc(c.found)}<br><span class="muted">from your reading</span></p>` : ""}
    ${(c.examples || []).map((e) => `<p>${esc(e.ko)}<br><span class="muted">${esc(e.en)}</span></p>${img(e.scene, e.ko)}`).join("")}
    ${c.roots ? `<h2>한자 <small lang="en">Roots</small></h2><div class="chips">${c.roots.map((k) => rootChip(resolve(k)?.id || k, c.id)).join("")}</div>` : ""}</div>`;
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
  return `${roots.length ? `<h2>한자 <small lang="en">Roots</small></h2><ul class="hits">${roots.map((r) =>
      `<li><a class="k" href="#/r/${enc(r.id)}">${rootLabel(r)}</a><span class="muted">${esc(r.gloss)}</span>
       <span class="lvl">${(r.words || []).length} word${(r.words || []).length === 1 ? "" : "s"}</span></li>`).join("")}</ul>` : ""}
    ${words.length ? `<h2>단어 <small lang="en">Words</small></h2><ul class="hits">${words.map((c) =>
      `<li><a class="k" href="#/w/${enc(c.id)}">${esc(c.hangul)}</a>
       <span class="hj">${esc(c.hanja || "")}</span><span>${esc(c.meaning)}</span>${lvl(c.level)}</li>`).join("")}</ul>` : ""}`;
}

// ------------------------------------------------------------- flashcards
// Spaced review: { wordId: { due: "YYYY-MM-DD", ivl: days, g: 1-4, n: reviews } }, saved in Postgres (card_reviews)
// through js/shell.js, with a copy in localStorage "hh-srs".
// Again = see it again in this session, Hard = tomorrow, Good = a few days, Easy = a week or more; intervals grow.
const SRS_KEY = "hh-srs";
const dayStr = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function srsAll() { try { return JSON.parse(localStorage.getItem(SRS_KEY) || "{}"); } catch { return {}; } }
let SRS = srsAll();
function srsState(id) { const s = SRS[id]; return !s ? "" : s.g >= 3 ? "known" : "learning"; }
const GRADES = [
  [1, "다시", "Again", () => "soon"],
  [2, "어려움", "Hard", () => "1 day"],
  [3, "알아요", "Good", (p) => `${Math.max(3, Math.round(p * 2.2))} days`],
  [4, "쉬움", "Easy", (p) => `${Math.max(7, Math.round(p * 3.5))} days`],
];
function nextReview(prev, g, minDays = 0) {        // prev: the saved review or undefined
  const p = (prev && prev.ivl) || 0;
  const ivl = Math.max(minDays, g === 1 ? 0 : g === 2 ? 1 : g === 3 ? Math.max(3, Math.round(p * 2.2)) : Math.max(7, Math.round(p * 3.5)));
  const d = new Date(); d.setDate(d.getDate() + ivl);
  return { due: dayStr(d), ivl, g, n: ((prev && prev.n) || 0) + 1 };
}
function grade(id, g) {
  SRS[id] = nextReview(SRS[id], g);
  try { localStorage.setItem(SRS_KEY, JSON.stringify(SRS)); } catch { /* storage off */ }
  if (window.HHSync) window.HHSync.saveReview(id, SRS[id]);
}
const dueList = () => { const t = dayStr(); return Object.keys(SRS).filter((k) => SRS[k].due <= t && D.cards.has(k)); };

const deck = { key: "", list: [], i: 0, flipped: false, sess: { known: 0, again: 0, done: 0 } };

function buildDeck(params) {
  const root = params.get("root");
  const name = params.get("deck") || "I";
  const picked = params.get("words");               // a set chosen by the weekly plan: word keys separated by commas
  const key = picked ? `words:${picked}` : root ? `root:${root}` : name;
  if (deck.key === key) return;
  let list;
  if (picked) list = picked.split(",").map((k) => D.cards.get(k)).filter(Boolean);
  else if (root) {
    const r = resolve(root);
    const keys = new Set();
    for (const w of (r && r.words) || []) { keys.add(w.id); (w.sub || []).forEach((s) => keys.add(s.id)); }
    list = [...keys].map((k) => D.cards.get(k)).filter(Boolean);
  } else if (name === "II") list = D.cardList.filter((c) => c.level === "II");
  else if (name === "mine") list = D.mine.map((m) => D.cards.get(m.word_key)).filter(Boolean);
  else if (name === "due") list = dueList().map((k) => D.cards.get(k));
  else list = D.cardList.filter((c) => c.level === "I");
  Object.assign(deck, { key, list, i: 0, flipped: false, sess: { known: 0, again: 0, done: 0 } });
}

function rootParts(c, deckRoot) {
  return (c.roots || []).map((k) => resolve(k) || D.roots.get(k)).filter(Boolean).map((r) =>
    `<a class="part${deckRoot && r.id === deckRoot ? " me" : ""}" href="#/r/${enc(r.id)}/${enc(c.id)}"><b class="han">${esc(r.hanja || r.hangul)}</b><span>${esc(r.hangul)} · ${esc((r.gloss || "").split(/[,;]/)[0])}</span></a>`).join("");
}

function cardsPage(params) {
  buildDeck(params);
  const root = params.get("root");
  const deckRoot = root && resolve(root)?.id;
  const c = deck.list[deck.i];
  const nDue = dueList().length;
  const picker = params.get("from") === "reading"
    ? `<span class="dname">읽기 <small lang="en">From your reading</small></span> <a class="muted" href="read.html">read something else</a>`
    : params.get("words")
    ? `<span class="dname">이번 주 계획 <small lang="en">Weekly plan</small></span> <a class="muted" href="plan.html">back to the plan</a>`
    : root
    ? `<span class="dname">${rootChip(deckRoot || root)} 가족 <small lang="en">family deck</small></span> <a class="muted" href="#/cards">all decks</a>`
    : `<select id="deck" aria-label="Deck">
        ${[["due", `복습 · Due today (${nDue})`], ["I", "TOPIK I"], ["II", "TOPIK II"], ["mine", `My words (${D.mine.length})`]].map(([v, l]) =>
          `<option value="${v}" ${deck.key === v ? "selected" : ""}>${l}</option>`).join("")}
      </select>`;
  if (!c) return `<div class="deckbar">${picker}</div><p class="muted">${deck.key === "mine"
    ? 'No saved words yet. Save words from a <a href="roleplay.html">role-play conversation</a> and they appear here.'
    : deck.key === "due" ? "Nothing is due today. Pick a deck and grade some cards, and they come back here when it's time to review them." : "This deck is empty."}</p>`;

  const ex = (c.examples || [])[0];
  const pic = (ex && ex.scene) || c.card;
  const face = deck.flipped
    ? `<div class="hjr han">${esc(c.hanja || "")}</div>
       <div class="w han">${esc(c.hangul)}</div>
       <div class="mn">${esc(c.meaning)}</div>
       ${c.roots ? `<div class="parts">${rootParts(c, deckRoot)}</div>` : ""}
       ${pic ? `<img class="pic" src="${esc(pic)}" alt="${esc(ex ? ex.ko : c.hangul)}" loading="lazy">` : ""}
       ${c.found ? `<p class="sent">${esc(c.found)}<small>from your reading</small></p>` : ""}
       ${ex ? `<p class="sent">${esc(ex.ko)}<small>${esc(ex.en)}</small></p>` : ""}`
    : `<div class="w han front">${esc(c.hangul)}</div><div class="hint">뜻이 떠오르나요? <span lang="en">Tap to check.</span></div>`;
  const s = SRS[c.id];
  const prev = (s && s.ivl) || 0;
  const controls = deck.flipped
    ? `<div class="grades" role="group" aria-label="How well did you know it?">${GRADES.map(([g, ko, en, ivl]) =>
        `<button type="button" class="g${g}" data-g="${g}">${ko} <span lang="en">${en}</span><small>${ivl(prev)}</small></button>`).join("")}</div>`
    : `<div class="nav-row"><button id="prev" type="button">이전</button><button id="flip" type="button" class="flipb">뜻 보기 <small lang="en">Show answer</small> <kbd>Space</kbd></button><button id="next" type="button">다음</button></div>`;

  // other words that share this card's roots
  const same = [];
  for (const k of c.roots || []) {
    const r = resolve(k);
    for (const w of (r && r.words) || []) {
      if (w.id !== c.id && !same.some((x) => x.w.id === w.id)) { same.push({ r, w }); if (same.filter((x) => x.r === r).length >= 2) break; }
    }
  }
  const pct = Math.round(((deck.i + 1) / deck.list.length) * 100);
  return `<div class="deckbar">${picker}<button id="shuffle" type="button">섞기 <small lang="en">Shuffle</small></button>
      <div class="meter grow" aria-hidden="true"><i style="width:${pct}%"></i></div><span class="muted">${deck.i + 1} / ${deck.list.length}</span></div>
    <div class="fc">
      <aside class="pnl sess"><h3>이번 공부 <small lang="en">Session</small></h3>
        <div class="kv"><span>익힘 Known</span><b>${deck.sess.known}</b></div><div class="kv"><span>다시 Again</span><b class="red">${deck.sess.again}</b></div>
        <div class="kv"><span>복습 Due today</span><b>${nDue}</b></div>
        <h3 class="mt">단축키 <small lang="en">Keys</small></h3>
        <div class="kv"><span>Show answer</span><kbd>Space</kbd></div><div class="kv"><span>Grade</span><kbd>1–4</kbd></div><div class="kv"><span>Prev / next</span><kbd>← →</kbd></div><div class="kv"><span>Search</span><kbd>Ctrl K</kbd></div>
      </aside>
      <div class="fmain">
        <div class="card ${c.level === "II" ? "II" : ""}${deck.flipped ? " back" : ""}" id="card">
          ${c.level ? `<span class="seal stamp" aria-label="TOPIK ${esc(c.level)}">TOPIK <br>${c.level === "II" ? "Ⅱ" : "Ⅰ"}</span>` : ""}
          ${s ? `<span class="srsn muted">${srsState(c.id) === "known" ? "외웠어요" : "외우는 중"} · seen ${s.n}×</span>` : ""}
          ${face}
        </div>
        ${controls}
      </div>
      <aside class="pnl same"><h3>같은 한자 <small lang="en">Same characters</small></h3>
        ${same.slice(0, 6).map(({ r, w }) => `<a class="srow" href="#/w/${enc(w.id)}"><b class="han">${esc(r.hanja || r.hangul)}</b><span>${esc(w.hangul)}</span><em>${esc((w.meaning || "").split(/[,;]/)[0])}</em></a>`).join("") || `<p class="muted">No other words share these roots.</p>`}
      </aside>
    </div>`;
}

function wireCards() {
  document.getElementById("card")?.addEventListener("click", (e) => {
    if (e.target.closest("a")) return;
    if (!deck.flipped) { deck.flipped = true; render(); }
  });
  document.getElementById("flip")?.addEventListener("click", () => { deck.flipped = true; render(); });
  document.getElementById("prev")?.addEventListener("click", () => step(-1));
  document.getElementById("next")?.addEventListener("click", () => step(1));
  document.querySelectorAll(".grades [data-g]").forEach((b) => b.addEventListener("click", () => gradeCard(+b.dataset.g)));
  document.getElementById("shuffle")?.addEventListener("click", () => {
    for (let i = deck.list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck.list[i], deck.list[j]] = [deck.list[j], deck.list[i]];
    }
    deck.i = 0; deck.flipped = false; render();
  });
  document.getElementById("deck")?.addEventListener("change", (e) => { location.hash = `#/cards?deck=${e.target.value}`; });
}
function gradeCard(g) {
  const c = deck.list[deck.i];
  if (!c) return;
  grade(c.id, g);
  if (g === 1) { deck.sess.again++; deck.list.splice(Math.min(deck.i + 4, deck.list.length), 0, c); }
  else if (g >= 3) deck.sess.known++;
  deck.sess.done++;
  step(1);
}
function step(d) {
  if (!deck.list.length) return;
  deck.i = (deck.i + d + deck.list.length) % deck.list.length;
  deck.flipped = false; render();
}
document.addEventListener("keydown", (e) => {
  if (e.target === qInput || ["SELECT", "INPUT", "TEXTAREA"].includes(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (location.hash.startsWith("#/r/") && e.key.toLowerCase() === "s") { location.hash = `#/cards?root=${location.hash.split("/")[2]}`; return; }
  if (!location.hash.startsWith("#/cards")) return;
  if (e.key === " ") { e.preventDefault(); deck.flipped = !deck.flipped; render(); }
  else if (deck.flipped && /^[1-4]$/.test(e.key)) gradeCard(+e.key);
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
  else if (parts[0] === "recall") html = recallPage(params);      // js/recall.js
  else html = browse(parts[0] === "b" ? parts[1] : undefined);
  view.innerHTML = html;
  if (parts[0] !== "s" && document.activeElement !== qInput) qInput.value = "";
  const sec = ["cards", "recall"].includes(parts[0]) ? parts[0] : "roots";
  document.querySelectorAll("#subnav a").forEach((a) =>
    a.classList.toggle("on", a.getAttribute("href") === (sec === "roots" ? "#/" : `#/${sec}`)));
  document.querySelectorAll(".lnb a[data-sec]").forEach((a) =>        // sub-menu: Roots, Cards or Recall
    a.toggleAttribute("aria-current", a.dataset.sec === sec));
  document.querySelectorAll(".lnb a[aria-current]").forEach((a) => a.setAttribute("aria-current", "page"));
  document.querySelector(".subbar").hidden = ["cards", "recall"].includes(parts[0]);
  window.HHFocus?.(parts[0] === "cards" && deck.list.length ? "단어 카드" : "", params.get("root") ? `#/r/${enc(params.get("root"))}` : params.get("words") ? "plan.html" : "index.html");
  if (parts[0] === "cards") wireCards();
  if (!["r", "cards"].includes(parts[0])) window.scrollTo(0, 0);
  if (parts[0] === "recall") wireRecall();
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
