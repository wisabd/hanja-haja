// Home for signed-in learners. It asks one thing, how many minutes you have, and lays out that much study from your own
// reviews; beside it are the week, this week's plan, the character you were reading and your numbers. Visitors keep the
// landing page. Reviews and study days come from the database (via js/shell.js); the last root opened and the chosen
// minutes are kept in this browser.
(async () => {
  "use strict";
  const box = document.getElementById("today");
  if (!box) return;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const json = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const ls = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const day = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  const me = await json("/api/auth/me");
  const user = me && me.user;
  if (!user || !user.hasAccess) return;
  const [prog, mine, gsum, week] = await Promise.all([json(`/api/learners/${user.learnerId}/progress`), json("/api/my-words"), json("/api/grammar-summary"), json("/api/plan")]);

  // local review data
  const synced = window.HHSync && await window.HHSync.ready();       // from the database, merged with this browser's copy
  const srs = synced ? synced.cards : ls("hh-srs", {});
  const t = day(new Date());
  const ids = Object.keys(srs);
  const due = ids.filter((k) => srs[k].due <= t).length;
  const known = ids.filter((k) => srs[k].g >= 3).length;
  const recall = synced ? synced.recall : ls("hh-recall", {});
  const plan = window.HHSync ? window.HHSync.producePlan(srs, recall) : { due: [], fresh: [] };
  const nWrite = plan.due.length + plan.fresh.length;
  const rootDone = Object.keys(recall).some((k) => k.startsWith("root|") && recall[k].last === t);
  const days = new Set(synced ? synced.days : ls("hh-days", []));
  let streak = 0;
  for (const d = new Date(); days.has(day(d)); d.setDate(d.getDate() - 1)) streak++;
  const last = ls("hh-last-root", null);

  // heatmap: 26 weeks, Monday-first columns, ending this week
  const end = new Date(), start = new Date(end); start.setDate(end.getDate() - 7 * 25 - ((end.getDay() + 6) % 7));
  let cells = "", studied = 0;
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const on = days.has(day(d)); if (on) studied++;
    cells += `<i class="${on ? "on" : ""}" title="${day(d)}${on ? " · studied" : ""}"></i>`;
  }

  const ps = (prog && prog.practiceStats) || { marked: 0, correct: 0 };
  const pct = ps.marked ? Math.round((ps.correct / ps.marked) * 100) : null;
  const nGrammar = prog ? Object.keys(prog.grammar || {}).length : 0;
  const gTotal = Array.isArray(gsum) ? gsum.reduce((n, x) => n + x.n, 0) : 324;
  const lastKnown = last && Array.isArray(last.words) ? last.words.filter((k) => srs[k] && srs[k].g >= 3).length : 0;
  const s = (n) => (n === 1 ? "" : "s");

  // ---- what fits in the time, in order of what helps most: reviews first, then today's root, writing, TOPIK, talking, grammar.
  // Rough pace: 4 cards or 2 written words a minute.
  const KEY = "hh-minutes", TIMES = [5, 10, 20];
  let minutes = TIMES.includes(Number(ls(KEY, 10))) ? Number(ls(KEY, 10)) : 10;
  function fit(time) {
    const out = [];
    let left = time;
    const add = (m, han, ko, en, href) => { if (m > 0 && m <= left) { out.push({ m, han, ko, en, href }); left -= m; } };
    if (due) {
      const m = Math.min(Math.ceil(due / 4), time === 5 ? 3 : time === 10 ? 4 : 6), n = Math.min(due, m * 4);
      add(m, "習", `카드 ${n}장 복습하기`, n < due ? `Review ${n} of your ${due} due cards` : `Review ${n} due card${s(n)}`, "roots.html#/cards?deck=due");
    } else add(3, "字", "새 카드 12장 만나기", "Learn 12 new cards", "roots.html#/cards");
    if (!rootDone) add(2, "根", "오늘의 한자 떠올리기", "Character of the day, from memory", "roots.html#/recall?mode=root");
    if (nWrite) { const m = Math.min(Math.ceil(nWrite / 2), time === 20 ? 3 : 4, left), n = Math.min(nWrite, m * 2); add(m, "書", `단어 ${n}개 써 보기`, `Write ${n} word${s(n)} from the meaning`, "roots.html#/recall"); }
    add(5, "試", "TOPIK 읽기 다섯 문제", "Five TOPIK reading questions", "practice.html");
    add(5, "話", "1:1 대화 한 장면", "One role-play conversation", "roleplay.html");
    add(2, "文", "문법 한 개 읽기", "Read one grammar pattern", "grammar.html");
    return out;
  }
  const row = (href, mark, title, sub, end, cls = "") => `<li><a class="row2 ${cls}" href="${href}">${mark ? `<span class="mark" aria-hidden="true">${mark}</span>` : ""}<span class="tx"><strong>${title}</strong><small lang="en">${sub}</small></span>${end ? `<em>${end}</em>` : ""}<i class="go-i" aria-hidden="true"></i></a></li>`;
  function study() {
    const steps = fit(minutes);
    return `<ol class="rows2" aria-live="polite">${steps.map((x) => row(x.href, x.han, x.ko, x.en, `${x.m}분`)).join("")}</ol>
      <a class="btn ink" href="${steps[0].href}">${minutes}분 학습 시작하기 <small lang="en">Start</small></a>`;
  }

  // ---- the last seven days, today last
  let week7 = 0, dots = "";
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const on = days.has(day(d)); if (on) week7++;
    dots += `<li class="${on ? "on" : ""}"><i></i>${i ? "일월화수목금토"[d.getDay()] : "오늘"}</li>`;
  }

  // ---- this week's plan: the goal and the next open tasks, or an invitation to start one
  const wp = week && week.settings && week.settings.auto && week.plan;
  const wOpen = wp ? wp.tasks.filter((x) => x.status === "active") : [], wDone = wOpen.filter((x) => x.finished).length;
  const planTitle = '<h2>주간 계획 <small lang="en">Weekly plan</small></h2>';
  const planPanel = !week ? "" : `<section class="pnl wplan">${planTitle}${
    week.running ? '<p class="wgoal">Your next plan is being made.</p><a class="btn" href="plan.html">계획 보기 <small lang="en">Open it</small></a>'
      : wp ? `<p class="wgoal">${esc(wp.goal.headline)}</p><div class="meter" role="img" aria-label="${wDone} of ${wOpen.length} tasks done"><i style="width:${wOpen.length ? Math.round((wDone / wOpen.length) * 100) : 0}%"></i></div>
        <p class="cap">${wOpen.length}개 중 ${wDone}개 끝냈어요 <span lang="en">· ${wDone} of ${wOpen.length} done</span></p>
        <ul class="rows2">${wOpen.filter((x) => !x.finished).slice(0, 3).map((x) => row("plan.html", "", esc(x.title), `${x.minutes} min`, `${Math.min(x.done, x.target)}/${x.target}`)).join("")}</ul>`
      : '<p class="wgoal">Get one goal a week, and exercises for it chosen from your own results.</p><a class="btn" href="plan.html">첫 계획 만들기 <small lang="en">Make my first plan</small></a>'}</section>`;

  const contPanel = last && Array.isArray(last.words) ? `<section class="pnl contr"><h2>이어서 보기 <small lang="en">Continue</small></h2>
      <ul class="rows2" style="margin-top:6px">${row(`roots.html#/r/${encodeURIComponent(last.id)}`, esc(last.hanja || last.hangul), `${esc(last.hangul)} <small lang="en">${esc((last.gloss || "").split(/[,;]/)[0])}</small>`, `${lastKnown} of ${last.words.length} words known`, "")}</ul>
      <div class="meter" aria-hidden="true"><i style="width:${last.words.length ? Math.round((lastKnown / last.words.length) * 100) : 0}%"></i></div></section>` : "";

  box.innerHTML = `
    <header class="hello"><h1>${user.name ? `${esc(user.name)}님, ` : ""}${streak > 1 ? `<span data-n>${streak}</span>일째 함께하고 있어요` : "오늘도 한 걸음 해요"}</h1>
      <p lang="en">${due ? `${due} card${due === 1 ? " is" : "s are"} ready to review today.` : ids.length ? "Nothing is due today. Meet some new cards, or practise TOPIK." : "Grade a few flashcards and they come back here when it's time to review them."}</p></header>
    <div class="col">
      <section class="pnl plan10"><div class="top10"><h2>오늘은 몇 분 공부할까요? <small lang="en">How many minutes today?</small></h2>
        <div class="t10" role="group" aria-label="How many minutes do you have?">${TIMES.map((x) => `<button type="button" data-t="${x}" aria-pressed="${x === minutes}">${x}분</button>`).join("")}</div></div>
        <div id="study">${study()}</div></section>
      ${planPanel}
      ${contPanel}
    </div>
    <div class="col">
      <section class="pnl week"><h2>이번 주 <b data-n>${week7}</b>일 공부했어요</h2>
        <ul aria-label="${week7} of the last 7 days studied">${dots}</ul>
        <div class="heat" role="img" aria-label="${studied} study days in the last 26 weeks">${cells}</div><p class="cap">지난 6개월 동안 ${studied}일 <span lang="en">· last 6 months</span></p></section>
      <section class="pnl stats"><h2>내 기록 <small lang="en">My numbers</small></h2><div class="nums3">
        <a href="skills.html"><span>외운 단어 <span lang="en">Words known</span></span><b data-n>${known}</b></a>
        <a href="grammar.html"><span>익힌 문법 <span lang="en">Grammar</span></span><b><span data-n>${nGrammar}</span><small>/${gTotal}</small></b></a>
        <a href="practice.html"><span>TOPIK 정답률 <span lang="en">Right</span></span><b>${pct === null ? "–" : `<span data-n>${pct}</span><small>%</small>`}</b></a>
        <a href="roots.html#/cards?deck=mine"><span>내 단어장 <span lang="en">My words</span></span><b data-n>${Array.isArray(mine) ? mine.length : 0}</b></a></div></section>
    </div>`;
  box.addEventListener("click", (e) => {
    const b = e.target.closest("[data-t]");
    if (!b) return;
    minutes = Number(b.dataset.t);
    try { localStorage.setItem(KEY, minutes); } catch { /* private mode */ }
    box.querySelectorAll("[data-t]").forEach((x) => x.setAttribute("aria-pressed", x === b));
    document.getElementById("study").innerHTML = study();
  });
  box.hidden = false;
  document.body.classList.add("signed-in");
})();
