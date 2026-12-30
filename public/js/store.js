// 한자하자 편의점: the parts of the convenience store look that CSS can't do. Loaded by js/style.js only when that look is on.
// Home: roots as shelves of products, and today's study as a till receipt. Every page: a way back to the normal look.
(() => {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const enc = encodeURIComponent;
  const json = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);

  // ---- products: five packages, each with the root's Hanja on its label
  const SHADE = "#00000024";
  const PACKS = [
    (h, c) => `<path d="M60 12Q66 12 70 19L112 100Q116 110 104 110H16Q4 110 8 100L50 19Q54 12 60 12Z" fill="${c}"/><path d="M60 12Q66 12 70 19L112 100Q116 110 104 110H88L56 13Q58 12 60 12Z" fill="${SHADE}"/><path d="M36 74H84V110H36Z" fill="#fff"/>${label(h, 60, 103, 31)}`,
    (h, c) => `<path d="M14 26H106L94 110H26Z" fill="${c}"/><path d="M80 26H106L94 110H74Z" fill="${SHADE}"/><rect x="8" y="16" width="104" height="14" rx="5" fill="#fff" stroke="#17222B33" stroke-width="2"/><circle cx="58" cy="70" r="27" fill="#fff"/>${label(h, 58, 83, 35)}`,
    (h, c) => `<path d="M30 34L44 10H82L94 34V110H30Z" fill="${c}"/><path d="M78 34H94V110H78Z" fill="${SHADE}"/><rect x="42" y="4" width="42" height="9" fill="#fff" stroke="#17222B33"/><rect x="30" y="50" width="48" height="42" fill="#fff"/>${label(h, 54, 84, 34)}`,
    (h, c) => `<path d="M20 14L28 8 36 14 44 8 52 14 60 8 68 14 76 8 84 14 92 8 100 14 104 104 96 110 88 104 80 110 72 104 64 110 56 104 48 110 40 104 32 110 24 104 16 110Z" fill="${c}"/><path d="M84 14L92 8 100 14 104 104 96 110 88 104Z" fill="${SHADE}"/><ellipse cx="58" cy="60" rx="31" ry="27" fill="#fff"/>${label(h, 58, 74, 37)}`,
    (h, c) => `<rect x="32" y="12" width="56" height="98" rx="9" fill="${c}"/><path d="M72 12H79Q88 12 88 21V101Q88 110 79 110H72Z" fill="${SHADE}"/><ellipse cx="60" cy="13" rx="24" ry="5" fill="#DDE3E6"/><rect x="32" y="40" width="56" height="42" fill="#fff"/>${label(h, 60, 73, 33)}`,
  ];
  const COLORS = ["#2E9E5B", "#E8391D", "#2F6FD6", "#F2A516", "#8B4FC0", "#17B0A6", "#E45C8B"];
  function label(h, x, y, size) { return `<text x="${x}" y="${y}" text-anchor="middle" font-size="${size}" font-weight="900" font-family="'Noto Sans KR',sans-serif" fill="#17222B">${esc(h)}</text>`; }

  // root: { id, hanja, hangul, gloss, n }; words: [{ id, hangul, hanja, meaning, known }]
  function shelf(root, words, turn, link) {
    const mark = root.hanja || root.hangul;
    return `<section class="shelf"><h2><b>${esc(mark)}</b><span>${esc(root.hangul)} 코너 <small>${esc((root.gloss || "").split(/[,;]/)[0])}</small></span><a href="${link ? `roots.html#/r/${enc(root.id)}` : "account.html#signup"}">${root.n}개 모두 보기</a></h2>
      <div class="goods">${words.map((w, i) => `<a class="good" href="${link ? `roots.html#/w/${enc(w.id)}` : "account.html#signup"}">
        ${w.known ? '<em>익힘</em>' : ""}<svg viewBox="0 0 120 112" aria-hidden="true">${PACKS[(i + turn) % PACKS.length](mark, COLORS[(i + turn * 3) % COLORS.length])}</svg>
        <span class="ptag"><strong>${esc(w.hangul)}</strong><span class="hj">${esc(w.hanja || "")}</span><span class="en" lang="en">${esc((w.meaning || "").split(/[,;(]/)[0].trim())}</span></span></a>`).join("")}</div></section>`;
  }

  // Bars from the date, so today's receipt has its own barcode.
  function barcode(seed) {
    let x = 0, bars = "", n = seed;
    while (x < 236) { n = (n * 1103515245 + 12345) % 2147483648; const w = [2, 2, 3, 4, 6][(n >> 8) % 5]; bars += `<rect x="${x}" width="${w}" height="40"/>`; x += w + 2 + ((n >> 16) % 3); }
    return `<svg class="bars" viewBox="0 0 240 40" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>`;
  }

  // Six words for a shelf (five fit on a wide one): ones still to learn first, then shorter and easier before longer.
  function pick(root, srs) {
    return (root.words || []).filter((w) => w.hanja && !w.hada)
      .map((w) => ({ id: w.id, hangul: w.hangul, hanja: w.hanja, meaning: w.meaning, known: !!(srs[w.id] && srs[w.id].g >= 3), lv: w.level === "I" ? 0 : 1 }))
      .sort((a, b) => a.known - b.known || a.lv - b.lv || a.hangul.length - b.hangul.length).slice(0, 6);
  }

  // ---- signed in: shelves and the receipt take the place of the first dashboard row and the recall panel
  async function today(t) {
    const box = document.getElementById("today");
    if (!box || box.querySelector(".till")) return;
    const till = document.createElement("div");
    till.className = "till";
    const rows = [
      ["카드 복습", "Cards due", t.due, "roots.html#/cards?deck=due"],
      ["뜻 보고 쓰기", "Words to write", t.write, "roots.html#/recall"],
      ["오늘의 어근", "Root of the day", t.rootDone ? "done" : 1, "roots.html#/recall?mode=root"],
      ["주간 계획", "Weekly plan tasks", t.tasks, "plan.html"],
    ];
    const total = rows.reduce((n, r) => n + (Number(r[2]) || 0), 0);
    const d = new Date(), date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    till.innerHTML = `<div class="shelves"><p class="muted">Loading…</p></div>
      <aside class="counter"><div class="receipt"><h2>오늘의 영수증<small>Today's receipt</small></h2><p>${date} (${"일월화수목금토"[d.getDay()]})</p>
        <table><thead><tr><th>할 일</th><th>수량</th></tr></thead><tbody>${rows.map(([ko, en, n, u]) => `<tr><td><a href="${u}">${ko}<small>${en}</small></a></td><td>${n === null ? "만들기" : n === "done" ? "완료" : n}</td></tr>`).join("")}</tbody></table>
        <div class="sum"><span>합계</span><span>${total}</span></div>${barcode(Number(date.replace(/-/g, "")))}</div>
        <a class="pay" href="${t.due ? "roots.html#/cards?deck=due" : t.write ? "roots.html#/recall" : "roots.html#/cards"}">${t.due ? "복습 시작하기 · Start review" : t.write ? "쓰러 가기 · Start writing" : "새 단어 고르기 · Pick new words"}</a>
        ${t.pct === null ? "" : `<p class="score">TOPIK 정답률 <b>${t.pct}%</b> · <a href="practice.html">keep going</a></p>`}</aside>`;
    box.querySelector(".thead").after(till);
    box.classList.add("in-store");

    const [roots, stats] = await Promise.all([json("/api/roots"), json("/api/stats")]);
    const byId = new Map((roots || []).map((r) => [r.id, r]));
    // the root being studied, then the biggest families with enough words to fill a shelf
    const ids = [t.last && t.last.id, ...((stats && stats.topRoots) || []).map((r) => r.key)].filter((id, i, a) => id && a.indexOf(id) === i);
    const html = [];
    for (const id of ids) {
      const r = byId.get(id), words = r ? pick(r, t.srs) : [];
      if (words.length < 3 && id !== (t.last && t.last.id)) continue;
      if (words.length) html.push(shelf({ ...r, n: (r.words || []).length }, words, html.length, true));
      if (html.length === 2) break;
    }
    till.querySelector(".shelves").innerHTML = html.join("") || `<a class="btn" href="roots.html">Browse roots</a>`;
  }

  // ---- signed out: the shop window stands where the landing picture was
  const WINDOW = [["학교", "學校", "school"], ["학생", "學生", "student"], ["방학", "放學", "vacation"], ["과학", "科學", "science"], ["입학", "入學", "admission"], ["대학", "大學", "university"]]
    .map(([hangul, hanja, meaning]) => ({ hangul, hanja, meaning }));
  const WINDOW2 = [["식당", "食堂", "restaurant"], ["간식", "間食", "snack"], ["음식", "飮食", "food"], ["식사", "食事", "meal"], ["한식", "韓食", "Korean food"], ["외식", "外食", "eating out"]]
    .map(([hangul, hanja, meaning]) => ({ hangul, hanja, meaning }));
  function shopWindow() {
    const scene = document.querySelector(".hero .scene");
    if (!scene) return;
    scene.innerHTML = shelf({ hanja: "學", hangul: "학", gloss: "learning", n: 56 }, WINDOW, 0, false) + shelf({ hanja: "食", hangul: "식", gloss: "eat", n: 35 }, WINDOW2, 2, false);
    scene.classList.add("shelves");
  }

  function start() {
    document.body.insertAdjacentHTML("beforeend", `<p class="unstyle">You're trying the convenience store look. <button type="button">기본 디자인으로 · Back to the usual look</button></p>`);
    document.querySelector(".unstyle button").addEventListener("click", () => { const to = new URL(location.href); to.searchParams.set("style", "ink"); location.href = to; });   // keeps the page's own query and #/…
    const b = document.querySelector(".side .brand b");
    if (b) b.textContent = "한자하자 편의점";
    shopWindow();
    if (window.HHToday) today(window.HHToday);
    else document.addEventListener("hh-today", () => today(window.HHToday), { once: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
