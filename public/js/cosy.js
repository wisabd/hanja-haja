// 포근: the parts of the yellow look that CSS can't do.
// Home asks how many minutes you have (5, 10 or 20) and lays out that much study from your own reviews.
(() => {
  "use strict";
  const KEY = "hh-minutes", TIMES = [5, 10, 20];
  const COUNT = ["", "한", "두", "세", "네", "다섯", "여섯"];
  const day = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  let minutes = 10;
  try { const m = Number(localStorage.getItem(KEY)); if (TIMES.includes(m)) minutes = m; } catch { /* private mode */ }

  // What fits in the time, in order of what helps most: reviews first, then today's root, writing, TOPIK, talking, grammar.
  // Rough pace: 4 cards or 2 written words a minute.
  function fit(t, me) {
    const out = [];
    let left = t;
    const add = (m, han, ko, en, href) => { if (m > 0 && m <= left) { out.push({ m, han, ko, en, href }); left -= m; } };
    if (me.due) {
      const m = Math.min(Math.ceil(me.due / 4), t === 5 ? 3 : t === 10 ? 4 : 6), n = Math.min(me.due, m * 4);
      add(m, "習", `카드 ${n}장 복습하기`, n < me.due ? `Review ${n} of your ${me.due} due cards` : `Review ${n} due card${n === 1 ? "" : "s"}`, "roots.html#/cards?deck=due");
    } else add(3, "字", "새 카드 12장 만나기", "Learn 12 new cards", "roots.html#/cards");
    if (!me.rootDone) add(2, "根", "오늘의 어근 떠올리기", "Root of the day, from memory", "roots.html#/recall?mode=root");
    if (me.write) { const m = Math.min(Math.ceil(me.write / 2), t === 20 ? 3 : 4, left), n = Math.min(me.write, m * 2); add(m, "書", `단어 ${n}개 써 보기`, `Write ${n} word${n === 1 ? "" : "s"} from the meaning`, "roots.html#/recall"); }
    add(5, "試", "TOPIK 읽기 다섯 문제", "Five TOPIK reading questions", "practice.html");
    add(5, "話", "역할극 한 장면", "One role-play conversation", "roleplay.html");
    add(2, "文", "문법 한 개 읽기", "Read one grammar pattern", "grammar.html");
    return out;
  }

  // me: numbers from js/today.js, or null on the landing page, where every step leads to the sign-up form
  function planner(me) {
    const el = document.createElement("div");
    el.className = "cz";
    const draw = (focus) => {
      const steps = fit(minutes, me || { due: 12, write: 6, rootDone: false });
      const to = (s) => (me ? s.href : "account.html#signup");
      el.innerHTML = `<div class="cz-ask"><div class="q"><h1>오늘은 몇 분<br>공부할까요?</h1><p lang="en">How many minutes do you have today?</p></div>
          <div class="cz-mins" role="group" aria-label="공부 시간 · Study time">${TIMES.map((t) => `<button type="button" data-t="${t}" aria-pressed="${t === minutes}">${t}<small>분 <span lang="en">min</span></small></button>`).join("")}</div></div>
        <div class="cz-fit"><div class="cz-left"><h2>${minutes}분이면 ${COUNT[steps.length]} 가지를 해요</h2><p class="muted">${me ? "Change the time and the plan changes too. If you don't finish, carry on tomorrow." : "This is a sample. Join free and it is built from your own reviews."}</p>
            <a class="cz-go" href="${to(steps[0])}">${me ? '시작하기 <small lang="en">Start</small>' : '무료로 시작하기 <small lang="en">Join free</small>'}</a>${me ? week(me) : ""}</div>
          <div><div class="cz-bar" aria-hidden="true">${steps.map((s) => `<i style="flex:${s.m}"></i>`).join("")}</div><ol class="cz-steps" aria-live="polite">${steps.map((s) => `<li><a href="${to(s)}"><b class="han" aria-hidden="true">${s.han}</b><span><strong>${s.ko}</strong><small lang="en">${s.en}</small></span><em>${s.m}분</em></a></li>`).join("")}</ol></div></div>`;
      if (focus) el.querySelector(`[data-t="${minutes}"]`).focus();
    };
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-t]");
      if (!b) return;
      minutes = Number(b.dataset.t);
      try { localStorage.setItem(KEY, minutes); } catch { /* private mode */ }
      draw(true);
    });
    draw();
    return el;
  }

  // the last seven days, today last
  function week(me) {
    let n = 0, cells = "";
    for (let i = 6; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      const on = me.days.has(day(d)); if (on) n++;
      cells += `<li class="${on ? "on" : ""}"><i aria-hidden="true">${on ? "✓" : ""}</i>${"일월화수목금토"[d.getDay()]}</li>`;
    }
    const l = me.last;
    return `<div class="cz-week"><h3>지난 일주일, ${n}일 공부했어요</h3><ul aria-label="${n} of the last 7 days studied">${cells}</ul></div>
      ${l || me.pct !== null ? `<p class="cz-more">${l ? `<a href="roots.html#/r/${encodeURIComponent(l.id)}" class="cont-root"></a>` : ""}${me.pct === null ? "" : `<a href="practice.html">TOPIK 정답률 ${me.pct}%</a>`}</p>` : ""}`;
  }

  function home(me) {
    const box = document.getElementById("today");
    if (!box || box.querySelector(".cz-ask")) return;
    const p = planner(me);
    const name = () => p.querySelectorAll(".cont-root").forEach((a) => { a.textContent = `이어서 보기: ${me.last.hanja || ""} ${me.last.hangul}`; });
    name(); p.addEventListener("click", name);          // text, not markup: this comes from the browser's storage
    box.classList.add("cosy-home");
    box.querySelector(".thead").after(p);
  }

  // on a narrow screen the menu is one row that scrolls: keep the page you are on in view
  function menu() {
    const nav = document.querySelector(".snav"), here = nav && nav.querySelector("[aria-current]");
    if (here && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = here.offsetLeft - nav.offsetLeft - (nav.clientWidth - here.offsetWidth) / 2;
  }

  function start() {
    menu(); addEventListener("hashchange", () => setTimeout(menu));
    const hero = document.querySelector(".hero");
    if (hero) hero.after(Object.assign(document.createElement("section"), { className: "wrap cz-sample" }));
    const sample = document.querySelector(".cz-sample");
    if (sample) sample.append(planner(null));
    if (window.HHToday) home(window.HHToday);
    else document.addEventListener("hh-today", () => home(window.HHToday), { once: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
