// Shared page shell: the Ctrl/⌘ K search palette and the study-day log used by the Today dashboard.
// The header itself is plain HTML in each page (tools/write-nav.js); this file only adds behaviour.
(() => {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const enc = encodeURIComponent;
  const IS_HAN = /\p{Script=Han}/u;
  const onRoots = /roots\.html$/.test(location.pathname);
  const R = onRoots ? "" : "roots.html";            // links into the reader

  // ---- study days: one entry per local date a page was opened, for the streak and heatmap
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage off */ } };
  { const days = lsGet("hh-days", []); if (days[days.length - 1] !== today()) { days.push(today()); lsSet("hh-days", days.slice(-400)); } }

  // ---- card reviews and study days in Postgres for signed-in learners, so they follow the learner to any device.
  // localStorage stays as a cache (and as the only store when the server can't be reached). On the first sync in a
  // browser, reviews and days saved there before are uploaded; another account's leftovers are dropped instead.
  const post = (u, method, body) => fetch(u, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const sync = (async () => {
    try {
      const me = await fetch("/api/auth/me").then((r) => r.json());
      const id = me.user && me.user.hasAccess && me.user.learnerId;
      if (!id) return null;
      const base = `/api/learners/${id}`;
      post(`${base}/days`, "POST", { day: today() }).catch(() => {});
      const srv = await fetch(`${base}/reviews`).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); });
      const mine = [undefined, id].includes(lsGet("hh-owner", undefined));
      const local = mine ? lsGet("hh-srs", {}) : {};
      const up = {};
      for (const [k, v] of Object.entries(local)) if (!srv.cards[k] || (v && v.n > srv.cards[k].n)) up[k] = v;
      const srvDays = new Set(srv.days);
      const upDays = (mine ? lsGet("hh-days", []) : [today()]).filter((d) => !srvDays.has(d));
      if (Object.keys(up).length || upDays.length) await post(`${base}/reviews/import`, "POST", { cards: up, days: upDays });
      const localRecall = mine ? lsGet("hh-recall", {}) : {};
      const upRecall = {};
      for (const [k, v] of Object.entries(localRecall)) if (!srv.recall[k] || (v && v.n > srv.recall[k].n)) upRecall[k] = v;
      if (Object.keys(upRecall).length) await post(`${base}/recall`, "POST", { items: upRecall });
      const recall = { ...srv.recall, ...upRecall };
      const cards = { ...srv.cards, ...up };
      const days = [...new Set([...srv.days, ...upDays, today()])].sort().slice(-400);
      lsSet("hh-srs", cards); lsSet("hh-recall", recall); lsSet("hh-days", days); lsSet("hh-owner", id);
      return { id, cards, recall, days };
    } catch (e) {
      console.warn("Reviews will stay on this device only:", e.message);
      return null;
    }
  })();
  window.HHSync = {
    ready: () => sync,
    saveReview: (word, v) => sync.then((s) => s && post(`/api/learners/${s.id}/reviews/${encodeURIComponent(word)}`, "PUT", v)).catch(() => {}),
    saveRecall: (name, v, detail) => sync.then((s) => s && post(`/api/learners/${s.id}/recall`, "POST", { items: { [name]: v }, detail })).catch(() => {}),
    // Words to write from their meaning today: the ones due, then up to 10 a day that the learner already knows
    // as flashcards (Good or Easy) but has not produced yet. Used by the Recall page and the Today dashboard.
    producePlan(srs, recall) {
      const t = today(), mine = Object.entries(recall).filter(([k]) => k.startsWith("produce|"));
      const due = mine.filter(([, v]) => v.due <= t).map(([k]) => k.slice(8));
      const started = mine.filter(([, v]) => v.first === t).length;
      const fresh = Object.keys(srs).filter((k) => srs[k].g >= 3 && !recall[`produce|${k}`]).slice(0, Math.max(0, 10 - started));
      return { due, fresh };
    },
  };

  // ---- palette
  const PAGES = [            // in the order of the menu
    ["家", "홈 · Home", "index.html"], ["根", "한자 · Browse roots", `${R}#/`], ["字", "단어 카드 · Flashcards", `${R}#/cards`], ["復", "복습 · Cards due today", `${R}#/cards?deck=due`],
    ["憶", "떠올리기 · Active recall", `${R}#/recall`], ["文", "문법 · Grammar", "grammar.html"], ["讀", "글 읽기 · Read anything in Korean", "read.html"], ["初", "첫걸음 · Beginner path", "lessons.html"],
    ["試", "시험 · TOPIK practice", "practice.html"], ["話", "1:1 대화 · Role-play", "roleplay.html"], ["群", "단체 대화 · Group scenes", "scenes.html"],
    ["計", "주간 계획 · Weekly plan", "plan.html"], ["力", "내 실력 · My skills", "skills.html"], ["人", "계정 · Account", "account.html"], ["案", "이용 안내 · Services and guide", "guide.html"], ["私", "개인정보 · Privacy", "privacy.html"],
  ];
  const bg = document.createElement("div");
  bg.className = "pal-bg";
  bg.innerHTML = `<div class="pal" role="dialog" aria-modal="true" aria-label="Search">
    <input type="search" placeholder="Search 學 · 학교 · ㅎㄱ · school, or a page" aria-label="Search" autocomplete="off" spellcheck="false">
    <div class="res" role="listbox"></div>
    <div class="tip"><span>↑↓ move</span><span>Enter open</span><span>Esc close</span></div></div>`;
  document.body.appendChild(bg);
  const input = bg.querySelector("input"), res = bg.querySelector(".res");
  let data = null, signedOut = false, sel = 0, links = [];

  const load = () => data || (data = Promise.all(["/api/roots", "/api/cards"].map((u) => fetch(u).then((r) => { if (r.status === 401) signedOut = true; return r.json(); })))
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
      if (words.length) html += `<div class="grp">단어</div>` + words.map((c) =>
        `<a href="${R}#/w/${enc(c.id)}"><b>${esc((c.hanja || "")[0] || "·")}</b>${esc(c.hangul)} · ${esc(c.meaning)}<em>${esc(c.hanja || "")}${c.level ? ` · TOPIK ${esc(c.level)}` : ""}</em></a>`).join("");
      if (roots.length) html += `<div class="grp">어근</div>` + roots.map((r) =>
        `<a href="${R}#/r/${enc(r.id)}"><b>${esc(r.hanja || r.hangul)}</b>${esc(r.hangul)} · ${esc(r.gloss)}<em>${(r.words || []).length} words</em></a>`).join("");
      if (signedOut) html += `<div class="grp">찾기</div><a href="account.html?next=${enc(`/roots.html#/s/${enc(q)}`)}"><b>尋</b>Sign in to search words for “${esc(q)}”</a>`;
      else html += `<div class="grp">찾기</div><a href="${R}#/s/${enc(q)}"><b>尋</b>All results for “${esc(q)}”</a>`;
    }
    if (pages.length) html += `<div class="grp">페이지</div>` + pages.map((p) => `<a href="${p[2]}"><b>${p[0]}</b>${esc(p[1])}</a>`).join("");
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
