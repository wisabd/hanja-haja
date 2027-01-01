// My skills: shows the learner model's scores (GET /api/skills, server/skills/). Nothing is computed here.
(() => {
  "use strict";
  const view = document.getElementById("view");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const enc = encodeURIComponent;
  const TYPES = [
    { id: "word", title: '단어 <small lang="en">Words</small>', link: (x) => `roots.html#/w/${enc(x.key)}`, empty: 'Grade a few <a href="roots.html#/cards">flashcards</a> to see your words here.',
      act: (w) => `<a class="btn ink" href="roots.html#/cards?words=${w.map((x) => enc(x.key)).join(",")}">Review ${w.length > 1 ? `these ${w.length} words` : "this word"}</a>` },
    { id: "root", title: '한자 <small lang="en">Hanja roots</small>', link: (x) => `roots.html#/r/${enc(x.key)}`, empty: "Every word you answer also counts a little for its roots.",
      act: (w) => `<a class="btn" href="roots.html#/recall?mode=root&root=${enc(w[0].key)}">Recall the ${esc(w[0].hanja)} words</a>` },
    { id: "grammar", title: '문법 <small lang="en">Grammar</small>', link: (x) => { const i = x.key.indexOf("|"); return `grammar.html?lv=${x.key.slice(0, i)}&p=${enc(x.key.slice(i + 1))}`; },
      empty: 'Grammar is scored from questions 1 to 4 of <a href="practice.html">TOPIK reading</a> and from what you write in <a href="roleplay.html">role-play</a>.', act: () => '<a class="btn" href="practice.html">Practise TOPIK questions</a>' },
    { id: "politeness", title: '높임말 <small lang="en">Politeness levels</small>', link: () => null, empty: 'The coach in <a href="roleplay.html">role-play</a> and <a href="scenes.html">real-life scenarios</a> checks these.', act: () => '<a class="btn" href="roleplay.html">Practise in role-play</a>' },
  ];
  const NAMES = { strong: "strong", learning: "getting there", weak: "weak", unsure: "not sure yet" };

  const pct = (x) => Math.round(x.mastery * 100);
  function row(t, x) {
    const url = t.link(x), name = `${x.hanja ? `<span class="han">${esc(x.hanja)}</span> ` : ""}${esc(x.label)}`;
    const text = `<span class="n" title="${esc(x.meaning)}">${url ? `<a href="${url}" lang="ko">${name}</a>` : `<b lang="ko">${name}</b>`}<span class="m">${esc(x.meaning)}</span></span>`;
    return x.status === "unsure" ? `<li class="unsure">${text}<span class="p">not sure yet</span></li>`
      : `<li class="${x.status}">${text}<span class="meter" aria-hidden="true"><i style="width:${pct(x)}%"></i></span><span class="p">${pct(x)}%</span></li>`;
  }
  const list = (t, title, items) => (items.length ? `<div><h3>${title}</h3><ul class="rows">${items.map((x) => row(t, x)).join("")}</ul></div>` : "");

  function subject(t, d) {
    const total = Object.values(d.count).reduce((a, b) => a + b, 0);
    const tally = Object.keys(NAMES).filter((k) => d.count[k]).map((k) => `<span class="${k}"><b>${d.count[k]}</b>${NAMES[k]}</span>`).join("");
    let body;
    if (!total) body = `<p class="muted" style="margin:0">${t.empty}</p>`;
    else if (d.all) body = `<div class="cols one">${list(t, "", d.all).replace("<h3></h3>", "")}</div><div class="acts">${t.act(d.all)}</div>`;
    else {
      const lists = [list(t, "Work on these first", d.weakest), list(t, "Your strongest", d.strongest)].filter(Boolean);
      body = lists.length ? `<div class="cols${lists.length === 1 ? " one" : ""}">${lists.join("")}</div>` : `<p class="muted" style="margin:0">There isn't enough recent practice yet to score any of these.</p>`;
      if (d.weakest.length) body += `<div class="acts">${t.act(d.weakest)}</div>`;
    }
    return `<section class="pnl subj"><header><h2>${t.title}</h2><div class="tally">${tally}</div></header>${body}</section>`;
  }

  const HOW = `<details><summary>How are these scored?</summary><ul class="small">
    <li>The percentage is the app's estimate of how likely you are to get it right next time. It comes from your answers, counted by simple rules, with no AI in the score itself.</li>
    <li>Typing a word from memory counts double a flashcard you grade yourself, or a TOPIK answer, which could be a guess.</li>
    <li>Each word also counts a little for its Hanja roots, so knowing 학생 and 학교 raises 學.</li>
    <li>In role-play, the coach's notes count against you and correct use counts for you. Lines from “Help me say it” don't count.</li>
    <li>Old answers count for less: half after 30 days. When too little recent practice is left, it says “not sure yet”.</li></ul></details>`;

  async function load() {
    try {
      const r = await fetch("/api/skills");
      if (r.status === 401) { location.href = "account.html?next=" + enc("/skills.html"); return; }
      if (!r.ok) throw new Error();
      const d = await r.json();
      view.innerHTML = `<h1>내 실력 <small lang="en">My skills</small></h1><p class="lede">What you know now, worked out from your flashcards, Recall, TOPIK answers and conversations.</p>
        ${TYPES.map((t) => subject(t, d[t.id])).join("")}${HOW}`;
    } catch { view.innerHTML = '<h1>내 실력 <small lang="en">My skills</small></h1><div class="err" role="alert">Your skills could not be loaded. Reload the page to try again.</div>'; }
  }
  addEventListener("pageshow", (e) => { if (e.persisted) load(); });
  load();
})();
