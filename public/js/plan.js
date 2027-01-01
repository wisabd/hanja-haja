// Weekly plan page. The server (server/plan/) makes the plan and measures progress; this file only shows it and
// links each task to the page where the work is done.
(() => {
  "use strict";
  const view = document.getElementById("view");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const enc = encodeURIComponent;
  let S = null, editing = false, error = "", timer = 0;

  async function api(method, path, body) {
    const r = await fetch(`/api/plan${path}`, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
    if (r.status === 401) { location.href = "account.html?next=" + enc("/plan.html"); throw new Error("Sign in first."); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || j.error || "Something went wrong. Try again.");
    return j;
  }

  // ------------------------------------------------------------ one task
  const KANJI = { new_words: "字", review_words: "復", questions: "試", grammar: "文", roleplay: "話", root: "憶" };
  const left = (t) => t.items.filter((i) => !i.done);
  function link(t) {                                      // where the work is done: only what is still open
    const open = (left(t).length ? left(t) : t.items).map((i) => i.key);
    if (t.kind === "new_words" || t.kind === "review_words") return `roots.html#/cards?words=${open.map(enc).join(",")}`;
    if (t.kind === "questions") return `practice.html?ids=${open.map(enc).join(",")}`;
    if (t.kind === "roleplay") return `roleplay.html?scenario=${enc(open[0])}`;
    if (t.kind === "root") return `roots.html#/recall?mode=root&root=${enc(open[0])}`;
    return grammarLink(open[0]);
  }
  const grammarLink = (key) => { const i = key.indexOf("|"); return `grammar.html?lv=${key.slice(0, i)}&p=${enc(key.slice(i + 1))}`; };
  const itemLink = (t, i) => t.kind === "grammar" ? grammarLink(i.key) : t.kind.endsWith("_words") ? `roots.html#/w/${enc(i.key)}` : null;
  const HOW = { grammar: "Mark each pattern as learned when you know it.", roleplay: "Press 끝내기 (Finish & review) at the end so it counts." };

  function task(t) {
    const off = t.status === "skipped";
    const items = t.items.map((i) => {
      const inner = esc(i.label);
      const url = itemLink(t, i), cls = i.done ? "d" : "", tip = [i.meaning, i.done ? "done" : ""].filter(Boolean).join(" · ");
      return url ? `<a class="${cls}" href="${url}" title="${esc(tip)}" lang="ko">${inner}</a>` : `<span class="${cls}" title="${esc(tip)}">${inner}${i.score ? ` · manners ${i.score}/5` : ""}</span>`;
    }).join("");
    const right = t.kind === "questions" && t.done ? ` · ${t.correct} right` : "";
    return `<li class="task ${t.finished ? "fin" : ""} ${off ? "off" : ""}">
      <div class="k" aria-hidden="true">${KANJI[t.kind]}</div>
      <div><h3>${esc(t.title)}</h3><p class="why">${esc(t.why)}</p>
        <div class="bar"><div class="meter"><i style="width:${Math.min(100, Math.round((t.done / t.target) * 100))}%"></i></div>
          <span>${t.finished ? "Done" : `${Math.min(t.done, t.target)} of ${t.target}`}${right} · ${t.minutes} min</span></div>
        ${HOW[t.kind] && !t.finished ? `<p class="muted small" style="margin:8px 0 0">${HOW[t.kind]}</p>` : ""}
        ${t.kind === "grammar" ? `<div class="items">${items}</div>` : `<details style="margin-top:8px"><summary>${t.items.length === 1 ? "What's in it" : `See all ${t.items.length}`}</summary><div class="items">${items}</div></details>`}
      </div>
      <div class="do">${off ? "" : `<a class="btn ${t.finished ? "" : "ink"}" href="${link(t)}">${t.finished ? "Open" : t.done ? "Continue" : "Start"}</a>`}
        ${t.finished ? "" : `<button class="link" type="button" data-skip="${t.id}" data-to="${!off}">${off ? "Put it back" : "Skip"}</button>`}</div>
    </li>`;
  }

  // ------------------------------------------------------------ the goal
  const UNIT = { accuracy: "%", words_known: "", slips: "", study_days: "" };
  const MEASURE = {
    accuracy: (g) => `Percent right on ${g.skill_name || "this question type"} this week`,
    words_known: () => "Words you've graded Good or Easy, in total",
    slips: () => "Slips per 10 role-play messages this week. Lower is better",
    study_days: () => "Days you've opened the app this week",
  };
  const num = (g, v) => (v == null ? "–" : `${v}${UNIT[g.metric] || ""}`);
  function goal(p) {
    const g = p.goal, few = g.now.n != null && g.now.n < 5;
    const state = g.now.met ? "Goal reached." : few ? `${g.now.n ? `Only ${g.now.n} so far. ` : ""}It needs at least 5 ${g.metric === "slips" ? "messages" : "answers"} to count.` : "";
    return `<section class="pnl goal"><div><span class="lab">이번 주 목표 <small lang="en">This week's goal</small></span><h2>${esc(g.headline)}</h2><p>${esc(g.why)}</p></div>
      <div><div class="nums"><div><span class="lab">Before</span><b>${num(g, g.baseline)}</b></div><div class="${g.now.met ? "met" : "now"}"><span class="lab">Now</span><b>${num(g, g.now.value)}</b></div><div><span class="lab">Target</span><b>${num(g, g.target)}</b></div></div>
      <p class="muted small" style="margin-top:8px">${esc(MEASURE[g.metric](g))}. ${state}</p></div></section>`;
  }

  // ------------------------------------------------------------- the page
  const day = (d) => new Date(d).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  const SEEN = { find_new_words: "new words", find_grammar: "grammar", list_scenarios: "role-play scenarios" };

  function planView() {
    const p = S.plan, open = p.tasks.filter((t) => t.status === "active"), done = open.filter((t) => t.finished).length;
    const daysLeft = Math.max(0, Math.ceil((new Date(p.ends_at) - Date.now()) / 86400e3));
    const check = p.checks[p.checks.length - 1];
    const seen = [...new Set(p.lookups.map((l) => SEEN[l]).filter(Boolean))];
    return `<div class="head"><div><h1>${p.week}주차 계획 <small lang="en">Week ${p.week}</small></h1>
        <p class="muted" style="margin:0">${day(p.starts_at)} to ${day(p.ends_at)} · ${daysLeft} day${daysLeft === 1 ? "" : "s"} left · ${done} of ${open.length} tasks done</p></div></div>
      ${error ? `<div class="err" role="alert">${esc(error)}</div>` : ""}
      ${goal(p)}
      <div class="two"><section><h2>할 일 <small lang="en">To do</small></h2><ul class="tasks">${p.tasks.map(task).join("")}</ul></section>
      <div class="side2">
        ${p.note ? `<div class="pnl"><h3>For you</h3><p>${esc(p.note)}</p></div>` : ""}
        ${check && (check.note || check.changes.length) ? `<div class="pnl"><h3>Mid-week check · ${day(check.at)}</h3><p>${esc(check.note)}</p>${check.changes.length ? `<ul class="pl small">${check.changes.map((c) => `<li>${esc(c.what)}. <span class="muted">${esc(c.why)}</span></li>`).join("")}</ul>` : ""}</div>` : ""}
        ${p.review || p.changes.length ? `<div class="pnl"><h3>What changed from last week</h3>${p.review ? `<p>${esc(p.review)}</p>` : ""}${p.changes.length ? `<ul class="pl small">${p.changes.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}</div>` : ""}
        <div class="pnl"><h3>How this plan was made</h3><p class="small">${p.planner === "claude"
          ? `Claude read your cards, TOPIK answers, grammar, role-play notes and past plans${seen.length ? `, then searched the app for ${seen.length > 1 ? `${seen.slice(0, -1).join(", ")} and ${seen[seen.length - 1]}` : seen[0]}` : ""}. The app checked every task and measures your results.`
          : "The app's own rules made this plan from your cards, answers and past weeks, without AI."} It fits about ${p.budget} minutes. ${p.checks.length ? "" : "It's checked once mid-week, and "}${p.checks.length ? "T" : "t"}he next one is made on ${day(p.ends_at)}.</p>
          <div class="acts"><button class="link" type="button" data-act="edit">Change settings</button><button class="link" type="button" data-act="again">Make a new plan now</button><button class="link" type="button" data-act="stop">Stop weekly plans</button></div></div>
      </div></div>${history()}`;
  }

  function history() {
    if (!S.history.length) return "";
    return `<section><h2>지난 주 <small lang="en">Past weeks</small></h2><div class="pnl" style="overflow-x:auto"><table class="weeks"><thead><tr><th>Week</th><th>Goal</th><th>Before</th><th>Result</th><th>Plan done</th></tr></thead><tbody>
      ${S.history.map((h) => { const r = h.result?.goal || {}; return `<tr><td class="n">${h.week_no}</td><td>${esc(h.goal.headline)}</td><td class="n">${num(h.goal, h.goal.baseline)}</td>
        <td class="n">${num(h.goal, r.value)} ${r.met === true ? "· reached" : r.met === false ? "· not yet" : "· too little practice to tell"}</td><td class="n">${Math.round((h.result?.completion || 0) * 100)}%</td></tr>`; }).join("")}</tbody></table></div></section>`;
  }

  function form() {
    const s = S.settings || { minutes: 20, level: Number((() => { try { return localStorage.getItem("hr-rp-level"); } catch { return 0; } })()) || 3, aim: "" };
    const radio = (name, v, label) => `<label><input type="radio" name="${name}" value="${v}" ${s[name] === v ? "checked" : ""}> ${label}</label>`;
    const on = S.plan && S.settings?.auto;
    return `<h1>${on ? '계획 설정 <small lang="en">Plan settings</small>' : '이번 주 계획 <small lang="en">Weekly plan</small>'}</h1>
      ${on ? '<p class="lede">These apply from your next plan. To use them this week, save and then choose “Make a new plan now”.</p>'
        : `<p class="lede">Each week the app reads your cards, TOPIK answers and role-play notes, sets one goal, and picks the exercises for it. Halfway through it checks how you're doing. The next week's plan is built on your results.</p>
           <p class="lede">It adds new words to your My words deck and moves hard words up in your reviews. You can skip any task or stop at any time.</p>`}
      ${error ? `<div class="err" role="alert">${esc(error)}</div>` : ""}
      <form class="set gap" id="set">
        <fieldset><legend>Time a day</legend><div class="seg">${[10, 20, 40, 60].map((m) => radio("minutes", m, `${m} minutes`)).join("")}</div></fieldset>
        <fieldset><legend>Your level</legend><div class="seg">${[2, 3, 4].map((l) => radio("level", l, `TOPIK ${l}`)).join("")}</div></fieldset>
        <div><label class="t" for="aim">What are you working towards? <span class="muted" style="font-weight:400">(optional)</span></label><input type="text" id="aim" maxlength="200" value="${esc(s.aim || "")}" placeholder="For example: TOPIK 4 in April, or talking with my in-laws"></div>
        <div class="acts"><button class="btn ink" type="submit">${on ? "Save settings" : S.history.length || S.settings ? "Make my plan" : "Make my first plan"}</button>${on ? '<button class="link" type="button" data-act="cancel">Cancel</button>' : ""}</div>
      </form>${history()}`;
  }

  function draw() {
    if (S.running) view.innerHTML = `<h1>계획을 세우는 중 <small lang="en">Working on your plan</small></h1><div class="pnl wait"><span class="dot"></span><p style="margin:0">Reading your cards, answers and conversations, and choosing this week's exercises. This can take a minute or two. You can leave this page and come back.</p></div>${history()}`;
    else if (editing || !S.settings?.auto) view.innerHTML = form();
    else if (S.plan) view.innerHTML = planView();
    else view.innerHTML = `<h1>이번 주 계획 <small lang="en">Weekly plan</small></h1><div class="err" role="alert">Your plan couldn't be made just now.</div><button class="btn ink" type="button" data-act="again">Try again</button>`;
  }

  async function load() {
    clearTimeout(timer);
    try { S = await api("GET", "/"); draw(); }
    catch (e) { if (!S) view.innerHTML = `<div class="err" role="alert">${esc(e.message)}</div>`; }
    if (!S || S.running) timer = setTimeout(load, 3000);
  }
  async function act(fn) {
    error = "";
    try { await fn(); } catch (e) { error = e.message; }
    await load();
  }

  view.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = new FormData(e.target), body = { minutes: Number(f.get("minutes")), level: Number(f.get("level")), aim: document.getElementById("aim").value };
    act(async () => { await api("POST", "/start", body); editing = false; });
  });
  view.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.skip) return act(() => api("POST", `/tasks/${b.dataset.skip}/skip`, { skipped: b.dataset.to === "true" }));
    const a = b.dataset.act;
    if (a === "edit") { editing = true; error = ""; draw(); }
    else if (a === "cancel") { editing = false; draw(); }
    else if (a === "again" || a === "stop") {
      if (S.plan && b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = a === "stop" ? "Click again to stop" : "Click again to replace this plan"; return; }
      act(() => api("POST", `/${a}`, {}));
    }
  });
  addEventListener("pageshow", (e) => { if (e.persisted) load(); });       // back from an exercise: show the new progress
  load();
})();
