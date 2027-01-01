// Home page "Today" dashboard for signed-in learners: cards due, streak + study heatmap, the root
// they were last reading, TOPIK practice score and grammar learned. Visitors keep the landing page.
// Card reviews and study days come from the database (via js/shell.js); the last root opened is kept in this browser.
(async () => {
  "use strict";
  const box = document.getElementById("today");
  if (!box) return;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const json = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const ls = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const day = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  // Accounts from before the research box at sign-up are asked once. Either answer is saved and ends it; until then
  // nothing is assumed, and their conversations stay out of research.
  function askResearch() {
    const el = document.createElement("section");
    el.className = "askres"; el.setAttribute("aria-labelledby", "askresH");
    el.innerHTML = `<div><h2 id="askresH">대화를 연구에 써도 될까요? <small lang="en">May we use your conversations for research?</small></h2>
      <p lang="en">The developer would read your role-play conversations, including earlier ones, without your name or email, and use them to test the AI characters and the coach. It's optional: the app works the same either way, and you can change your answer on the <a href="account.html">account page</a>. <a href="privacy.html#research">More about this</a></p>
      <p lang="ko">지난 대화를 포함한 역할극 대화를 이름과 이메일 없이 연구에 씁니다. 선택 사항이며, 어떻게 답해도 앱은 똑같이 쓸 수 있어요. <a href="privacy.html#research-ko">자세히 보기</a></p></div>
      <div class="racts"><button type="button" class="btn" data-on="1">네 <small lang="en">Yes, you may</small></button><button type="button" class="btn" data-on="">아니요 <small lang="en">No</small></button></div>
      <p class="say" role="status" tabindex="-1"></p>`;
    box.querySelector(".thead").after(el);          // js/cosy.js puts the day's plan above it
    el.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-on]");
      if (!b) return;
      const on = !!b.dataset.on, all = el.querySelectorAll("button"), say = el.querySelector(".say");
      all.forEach((x) => { x.disabled = true; }); say.textContent = "";
      const r = await fetch("/api/auth/research", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on }) }).catch(() => null);
      if (!r || !r.ok) { all.forEach((x) => { x.disabled = false; }); say.textContent = "Your answer could not be saved. Try again."; return; }
      say.innerHTML = `${on ? "고맙습니다. Thank you, your answer is saved." : "알겠습니다. Saved. Your conversations stay out of research."} You can change it on the <a href="account.html">account page</a>.`;
      el.replaceChildren(say); say.focus();
    });
  }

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
  const newToday = ids.filter((k) => srs[k].n === 1 && srs[k].due > t).length;
  const recall = synced ? synced.recall : ls("hh-recall", {});
  const plan = window.HHSync ? window.HHSync.producePlan(srs, recall) : { due: [], fresh: [] };
  const nWrite = plan.due.length + plan.fresh.length;
  const rootDone = Object.keys(recall).some((k) => k.startsWith("root|") && recall[k].last === t);
  const days = new Set(synced ? synced.days : ls("hh-days", []));
  let streak = 0;
  for (const d = new Date(); days.has(day(d)); d.setDate(d.getDate() - 1)) streak++;
  const last = ls("hh-last-root", null);

  // heatmap: 26 weeks, Monday-first columns, ending this week
  const end = new Date(); const start = new Date(end); start.setDate(end.getDate() - 7 * 25 - ((end.getDay() + 6) % 7));
  let cells = "", studied = 0;
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const on = days.has(day(d)); if (on) studied++;
    cells += `<i class="${on ? "on" : ""}" title="${day(d)}${on ? " · studied" : ""}"></i>`;
  }

  const ps = (prog && prog.practiceStats) || { marked: 0, correct: 0 };
  const pct = ps.marked ? Math.round((ps.correct / ps.marked) * 100) : null;
  const gl = prog ? Object.keys(prog.grammar || {}) : [];
  const gTotal = Array.isArray(gsum) ? gsum.reduce((n, x) => n + x.n, 0) : 324;
  const lastKnown = last && Array.isArray(last.words) ? last.words.filter((k) => srs[k] && srs[k].g >= 3).length : 0;
  const hour = new Date().getHours();
  const hello = hour < 12 ? "좋은 아침이에요" : hour < 18 ? "안녕하세요" : "좋은 저녁이에요";
  const name = user.name ? `, ${esc(user.name)} 님` : "";

  // this week's plan: the goal and the next open tasks, or an invitation to start one
  const wp = week && week.settings && week.settings.auto && week.plan;
  const wOpen = wp ? wp.tasks.filter((x) => x.status === "active") : [];
  const wNext = wOpen.filter((x) => !x.finished).slice(0, 3);
  const planPanel = !week ? "" : `<div class="pnl recall wplan"><h3><span>계획 <small lang="en">Weekly plan</small></span>${wp ? `<span>${wOpen.length - wOpen.filter((x) => !x.finished).length}/${wOpen.length} tasks</span>` : ""}</h3>
    ${week.running ? `<p style="margin:10px 0 0">Your next plan is being made. <a href="plan.html">Open it</a></p>`
      : wp ? `<p style="margin:10px 0 0"><strong>${esc(wp.goal.headline)}</strong></p>${wNext.length ? `<div class="rsteps">${wNext.map((x) => `<a href="plan.html"><b>${Math.min(x.done, x.target)}/${x.target}</b><span><strong>${esc(x.title)}</strong><small>${x.minutes} min</small></span></a>`).join("")}</div>` : `<p class="muted" style="margin:6px 0 0">Everything is done for this week.</p>`}`
      : `<p style="margin:10px 0 12px">Get one goal a week and the exercises for it, chosen from your own results.</p><a class="btn" href="plan.html">Make my first plan</a>`}</div>`;

  box.innerHTML = `
    <div class="thead"><div><h1>${hello}${name}.</h1>
      <p class="muted">${due ? `${due} card${due === 1 ? " is" : "s are"} due for review today.` : ids.length ? "Nothing is due today. Learn a new root, or practise TOPIK." : "Grade a few flashcards and they come back here when it's time to review them."}</p></div>
      <div class="chiprow"><span class="chipx r">${streak}-day streak</span><span class="chipx">${known} cards known</span></div></div>
    <div class="tgrid">
      <div class="pnl due"><h3><span>복습 <small lang="en">Due now</small></span></h3>
        <div class="big">${due} <small>cards${newToday ? ` · ${newToday} new today` : ""}</small></div>
        <div class="racts"><a class="btn ink" href="roots.html#/cards?deck=due">Start review</a><a class="btn" href="roots.html#/cards">Learn new cards</a></div></div>
      <div class="pnl"><h3><span>이어서 <small lang="en">Continue root</small></span>${last ? `<span>${lastKnown}/${last.words.length}</span>` : ""}</h3>
        ${last ? `<a class="cont" href="roots.html#/r/${encodeURIComponent(last.id)}"><b class="han">${esc(last.hanja || last.hangul)}</b><span><strong>${esc(last.hangul)} · ${esc((last.gloss || "").split(/[,;]/)[0])}</strong><small class="muted">${last.words.length} words in the family</small></span></a>
          <div class="meter"><i style="width:${last.words.length ? Math.round((lastKnown / last.words.length) * 100) : 0}%"></i></div>`
          : `<p class="muted">Open any root and it shows up here.</p><a class="btn" href="roots.html">Browse roots</a>`}</div>
      <div class="pnl"><h3><span>시험 <small lang="en">TOPIK practice</small></span></h3>
        ${pct === null ? `<p class="muted">No answers marked yet.</p><a class="btn" href="practice.html">Start practising</a>`
          : `<div class="big">${pct}<small>%</small></div><p class="muted">${ps.correct} of ${ps.marked} answers right · <a href="practice.html">keep going</a></p>`}</div>
    </div>
    ${planPanel}
    <div class="pnl recall"><h3><span>회상 <small lang="en">Active recall</small></span></h3><div class="rsteps">
      <a href="roots.html#/recall"><b>${nWrite || "–"}</b><span><strong>Meaning → Korean</strong><small>${nWrite ? "words to write today" : known ? "nothing to write today" : "opens once you know some cards"}</small></span></a>
      <a href="roots.html#/recall?mode=guess"><b>10</b><span><strong>Guess from roots</strong><small>new words to work out</small></span></a>
      <a href="roots.html#/recall?mode=root"><b>${rootDone ? "✓" : "1"}</b><span><strong>Root of the day</strong><small>${rootDone ? "done for today" : "write its words from memory"}</small></span></a>
    </div></div>
    <div class="tgrid two">
      <div class="pnl"><h3><span>공부한 날 <small lang="en">Study days, last 6 months</small></span><span>${studied} day${studied === 1 ? "" : "s"}</span></h3><div class="heat" aria-label="${studied} study days in the last 26 weeks">${cells}</div></div>
      <div class="pnl"><h3><span>문법 <small lang="en">Grammar learned</small></span><span>${gl.length}/${gTotal}</span></h3>
        <div class="big">${gl.length} <small>patterns</small></div><div class="meter"><i style="width:${Math.round((gl.length / gTotal) * 100)}%"></i></div>
        <p class="muted">${Array.isArray(mine) && mine.length ? `${mine.length} words in My words · <a href="roots.html#/cards?deck=mine">study them</a>` : `<a href="grammar.html">Open the grammar</a>`}</p></div>
    </div>`;
  box.hidden = false;
  if (user.askResearch) askResearch();
  document.body.classList.add("signed-in");
  // the numbers above, for looks that lay the page out differently (js/cosy.js)
  window.HHToday = { due, write: nWrite, rootDone, days, pct, last };
  document.dispatchEvent(new Event("hh-today"));
})();
