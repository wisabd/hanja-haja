// Beginner path (GET /api/lessons, server/lessons/): #/ lists the units, #/u1/words … #/u1/chat are a unit's six steps.
(() => {
  "use strict";
  const view = document.getElementById("view");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const enc = encodeURIComponent;
  const STEPS = [["words", "단어", "Words"], ["grammar", "문법", "Grammar"], ["talk", "대화", "Conversation"], ["root", "한자", "Hanja root"], ["quiz", "퀴즈", "Quiz"], ["chat", "말하기", "Chat"]];
  const NEXT = { words: "Next: grammar", grammar: "Next: conversation", talk: "Next: Hanja root", root: "Next: quiz", quiz: "Next: chat" };
  let D = null, quiz = null, hideEn = false;

  const api = async (method, url, body) => {
    const r = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401) { location.href = "account.html?next=" + enc(location.pathname + location.hash); throw new Error("Sign in to continue."); }
    if (!r.ok) throw new Error(d.message || "Something went wrong. Try again in a moment.");
    return d;
  };

  // ---- Korean read aloud by the browser's own voice
  const synth = window.speechSynthesis;
  let slow = false, playing = 0;
  const hush = () => { playing++; synth?.cancel(); view.querySelectorAll(".on").forEach((x) => x.classList.remove("on")); };
  const speak = (text) => new Promise((done) => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "ko-KR"; u.rate = slow ? 0.6 : 0.9;
    const v = synth.getVoices().find((x) => /^ko/i.test(x.lang)); if (v) u.voice = v;
    u.onend = u.onerror = done; synth.speak(u);
  });
  const sayBtn = (text) => (synth ? `<button class="say" type="button" data-say="${esc(text)}" aria-label="Listen: ${esc(text)}"><i class="say-i"></i></button>` : "");
  const switches = () => `<div>${synth ? `<label class="sw"><input type="checkbox" data-slow ${slow ? "checked" : ""}> Speak slowly</label> &nbsp; ` : ""}<label class="sw"><input type="checkbox" data-hide ${hideEn ? "checked" : ""}> Hide English</label></div>`;
  const line = (x, extra = "") => `${sayBtn(x.ko)}<span><span class="ko" lang="ko">${esc(x.ko)}${extra}</span><span class="en">${esc(x.en)}</span></span>`;

  // ---- the unit list
  const finished = (u) => u.progress.passed;
  function home() {
    window.HHFocus?.("");
    const next = D.units.find((u) => !finished(u));
    view.innerHTML = `<h1>첫걸음 <small lang="en">Beginner path</small></h1>
      <p class="lede">Short first lessons in everyday Korean. Each unit has 15 words, two grammar points, a conversation, one Hanja root, a quiz and an easy chat. You need to be able to read Hangul.</p>
      <ol class="units">${D.units.map((u) => {
        const p = u.progress;
        const state = finished(u) ? `✓ Quiz ${p.best}/${p.total}${p.chatDone ? "<br>✓ Chat" : ""}` : p.best !== null ? `Quiz ${p.best}/${p.total}<br>Try again` : u === next ? "Start here" : "";
        return `<li><a class="unit ${finished(u) ? "done" : ""} ${u === next ? "next" : ""}" href="#/${u.id}/words"><b class="han" aria-hidden="true">${esc(u.icon)}</b><span><strong>${u.n}. ${esc(u.title)} <span lang="ko">${esc(u.title_ko)}</span></strong><small>${esc(u.can)}</small></span><em>${state}</em></a></li>`;
      }).join("")}</ol>
      ${next ? "" : `<div class="acts"><a class="btn ink" href="roleplay.html">Try the TOPIK 2 role-plays</a><a class="btn" href="roots.html#/cards">Learn TOPIK I cards</a></div>`}`;
  }

  // ---- one unit
  const BODY = {
    words: (u) => `<div class="bar"><h2>${u.words.length} words</h2>${switches()}</div>
      <ul class="words">${u.words.map((w) => `<li>${line(w, `${w.form ? `<span class="f">${esc(w.form)}</span>` : ""}${w.hanja ? `<span class="hj">${esc(w.hanja)}</span>` : ""}`)}</li>`).join("")}</ul>
      ${u.words.some((w) => w.form) ? '<p class="muted" style="margin-top:12px">The red form is what you say in a sentence.</p>' : ""}
      <section class="part"><h2>Useful phrases</h2><p class="muted">Learn these whole for now.</p><ul class="words">${u.phrases.map((p) => `<li>${line(p)}</li>`).join("")}</ul></section>
      <div class="acts" id="save">${saved(u)}</div>`,
    grammar: (u) => `${switches()}${u.grammar.map((g) => `<article class="pnl gp"><h2><span lang="ko">${esc(g.ko)}</span>${esc(g.title)}</h2><p>${esc(g.use)}</p>
      <table class="gt">${g.table.map((r) => `<tr><td>${esc(r[0])}</td><td lang="ko">${esc(r[1])}</td><td lang="ko">${esc(r[2])}</td></tr>`).join("")}</table>
      <ul class="ex">${g.examples.map((e) => `<li>${line(e)}</li>`).join("")}</ul><p class="tip">${esc(g.note)}</p>
      <p class="more">More examples: ${g.refs.map((r) => `<a href="grammar.html?lv=${r.level}&p=${enc(r.pattern)}" lang="ko">${esc(r.pattern)}</a>`).join(" · ")}</p></article>`).join("")}`,
    talk: (u) => `<div class="bar"><div><h2>Conversation</h2><p class="muted">${esc(u.dialogue.place)}</p></div>${switches()}</div>
      ${synth ? '<p><button class="btn" type="button" data-play>Play the conversation</button></p>' : ""}
      <ul class="talk">${u.dialogue.lines.map((l) => `<li class="${l.who === "아담" ? "me" : ""}">${sayBtn(l.ko)}<div class="b"><i lang="ko">${esc(l.who)}</i><span class="ko" lang="ko">${esc(l.ko)}</span><span class="en">${esc(l.en)}</span>${(l.gloss || []).map((g) => `<span class="gl"><span lang="ko">${esc(g.ko)}</span> = ${esc(g.en)}</span>`).join("")}</div></li>`).join("")}</ul>`,
    root: (u) => { const r = u.root; return `<div class="root1"><div class="glyph han" lang="ko">${esc(r.hanja)}</div><div><h2><span lang="ko">${esc(r.read)}</span> means “${esc(r.means)}”</h2><p>${esc(r.text)}</p></div></div>
      <ul class="words">${r.words.map((w) => `<li>${sayBtn(w.ko)}<span><a class="ko" lang="ko" style="color:inherit" href="roots.html#/w/${enc(w.ko)}">${esc(w.ko)}</a><span class="en">${esc(w.how)} = <b>${esc(w.en)}</b></span></span></li>`).join("")}</ul>
      <p class="more" style="margin-top:14px"><a href="roots.html#/r/${enc(r.key)}">See every word with ${esc(r.hanja)}</a></p>`; },
    quiz: () => '<div class="qz" id="qz" aria-live="polite"></div>',
    chat: (u) => { const c = u.chat; return `<div class="pnl gp"><h2>${esc(c.title)}</h2><p>${esc(c.setting)}</p><p><b>Your goal:</b> ${esc(c.task)}</p>
      <p style="margin-top:16px"><b>Say things like</b></p><ul class="ex">${c.targets.map((t) => `<li>${line(t)}</li>`).join("")}</ul>
      <p class="tip">You write or speak, and the character answers in the Korean from your lessons, with English underneath. About five messages is enough. They count towards your free role-play messages for the month.</p>
      <div id="cerr"></div>
      <div class="acts">${D.chatOn ? `<button class="btn ink" type="button" data-chat>${u.progress.chatDone ? "Chat again" : "Start the chat"}</button>${u.progress.chatId ? `<a class="btn" href="roleplay.html#/s/${u.progress.chatId}">Continue your last chat</a>` : ""}` : '<p class="muted">The chat is switched off right now. You can still finish the unit with the quiz.</p>'}</div></div>`; },
  };
  const saved = (u) => (u.progress.saved ? '<span>✓ These words are in your cards.</span> <a class="btn" href="roots.html#/cards?deck=mine">Review them</a>'
    : `<button class="btn" type="button" data-save>Add ${u.words.filter((w) => w.key).length} words to my cards</button>`);

  function unit(u, step) {
    window.HHFocus?.(`${u.n}. ${u.title_ko}`, "#/");
    const i = STEPS.findIndex((s) => s[0] === step), after = D.units[D.units.indexOf(u) + 1];
    view.innerHTML = `<a class="back" href="#/">All units</a>
      <div class="uhead"><h1>${u.n}. ${esc(u.title)} <span lang="ko">${esc(u.title_ko)}</span></h1></div>
      <nav aria-label="Steps in this unit"><ol class="steps">${STEPS.map((s) => `<li><a href="#/${u.id}/${s[0]}" ${s[0] === step ? 'aria-current="step"' : ""}><span lang="ko">${s[1]}</span><small>${s[2]}</small></a></li>`).join("")}</ol></nav>
      <div id="body" class="${hideEn ? "noEn" : ""}">${BODY[step](u)}</div>
      ${step === "quiz" ? "" : `<div class="acts">${NEXT[step] ? `<a class="btn ink" href="#/${u.id}/${STEPS[i + 1][0]}">${NEXT[step]}</a>` : after ? `<a class="btn" href="#/${after.id}/words">Go to unit ${after.n}: ${esc(after.title)}</a>` : '<a class="btn" href="#/">Back to all units</a>'}</div>`}`;
    if (step === "quiz") { quiz = { u, i: 0, picks: [], order: [] }; ask(); }
  }

  // ---- the quiz: one question at a time, the reason after each answer, marked again on the server at the end
  const isRight = (q, pick) => (q.type === "order" ? [q.tokens, ...(q.also || [])].some((t) => t.length === pick.length && t.every((x, j) => x === pick[j])) : pick === q.answer);
  const mix = (a) => { const b = a.map((x, i) => [x, i]); do { for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } } while (b.every((x, i) => x[1] === i)); return b.map((x) => x[1]); };
  function ask() {
    const box = document.getElementById("qz"), q = quiz.u.quiz[quiz.i];
    if (q.type === "order" && !quiz.mixed) { quiz.mixed = mix(q.tokens); quiz.order = []; }
    const head = `<p class="n">Question ${quiz.i + 1} of ${quiz.u.quiz.length}</p>`;
    box.innerHTML = q.type === "choice"
      ? `${head}<h2>${esc(q.q)}</h2>${q.ko ? `<p class="big" lang="ko">${esc(q.ko)}</p>` : ""}<div class="opts">${q.options.map((o, j) => `<button type="button" data-pick="${j}">${esc(o)}</button>`).join("")}</div><div id="fb"></div>`
      : `${head}<h2>${esc(q.q)}</h2><p>${esc(q.en)}</p><div class="tok line" lang="ko" aria-label="Your sentence">${quiz.order.map((j, at) => `<button type="button" data-undo="${at}">${esc(q.tokens[j])}</button>`).join("")}</div>
        <div class="tok" lang="ko" aria-label="Words to use">${quiz.mixed.filter((j) => !quiz.order.includes(j)).map((j) => `<button type="button" data-tok="${j}">${esc(q.tokens[j])}</button>`).join("")}</div><div id="fb"></div>`;
  }
  function answer(pick) {
    const q = quiz.u.quiz[quiz.i], ok = isRight(q, pick);
    quiz.picks.push(pick);
    view.querySelectorAll("#qz [data-pick],#qz [data-undo]").forEach((b) => { b.disabled = true; const j = Number(b.dataset.pick); if (b.dataset.pick && j === q.answer) b.classList.add("right"); else if (b.dataset.pick && j === pick) b.classList.add("wrong"); });
    const last = quiz.i === quiz.u.quiz.length - 1;
    document.getElementById("fb").innerHTML = `<div class="fb ${ok ? "" : "no"}"><b>${ok ? "✓ Right" : q.type === "order" ? `Not quite: <span lang="ko">${esc(q.tokens.join(" "))}.</span>` : "Not quite"}</b>${esc(q.why)}</div><button class="btn ink" type="button" data-on>${last ? "See my result" : "Next question"}</button>`;
    view.querySelector("[data-on]").focus();
  }
  async function result() {
    const { u, picks } = quiz, box = document.getElementById("qz");
    const wrong = u.quiz.filter((q, i) => !isRight(q, picks[i])), score = u.quiz.length - wrong.length, need = Math.ceil(D.pass * u.quiz.length);
    let note = "";
    try { const r = await api("POST", `/api/lessons/${u.id}/quiz`, { picks }); Object.assign(u.progress, { best: r.best, total: r.total, passed: r.unitPassed }); }
    catch { note = '<p class="err">Your result couldn\'t be saved. Check your connection and take the quiz again.</p>'; }
    if (quiz?.u !== u || !box.isConnected) return;
    box.innerHTML = `<h2>${score} of ${u.quiz.length} right</h2><p>${score >= need ? "Unit finished. Now use it in a short chat." : `You need ${need} to finish the unit. Look at the ones below, then try again.`}</p>${note}
      ${wrong.length ? `<ul class="miss">${wrong.map((q) => `<li>${q.ko && !q.why.startsWith(q.ko) ? `<b lang="ko">${esc(q.ko)}</b> ` : q.type === "order" ? `<b lang="ko">${esc(q.tokens.join(" "))}.</b> ` : ""}${esc(q.why)}</li>`).join("")}</ul>` : ""}
      <div class="acts">${score >= need ? `<a class="btn ink" href="#/${u.id}/chat">${NEXT.quiz}</a><button class="btn" type="button" data-again>Take the quiz again</button>` : `<button class="btn ink" type="button" data-again>Take the quiz again</button><a class="btn" href="#/${u.id}/grammar">Read the grammar again</a>`}</div>`;
  }

  // ---- clicks
  const here = () => { const m = location.hash.match(/^#\/(u\d+)\/(\w+)/); return m && D?.units.find((u) => u.id === m[1]); };
  view.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const d = b.dataset, u = here();
    if ("say" in d) { hush(); speak(d.say); }
    else if ("play" in d) {
      if (d.play === "on") { hush(); b.textContent = "Play the conversation"; d.play = ""; return; }
      hush(); const run = playing; d.play = "on"; b.textContent = "Stop";
      const rows = [...view.querySelectorAll(".talk li")];
      for (const [i, l] of u.dialogue.lines.entries()) { if (run !== playing) break; rows[i].classList.add("on"); await speak(l.ko); rows[i].classList.remove("on"); }
      d.play = ""; b.textContent = "Play the conversation";
    } else if ("save" in d) {
      b.disabled = true;
      try { await api("POST", "/api/my-words", { keys: u.words.filter((w) => w.key).map((w) => w.key), source: `lesson:${u.id}` }); u.progress.saved = true; document.getElementById("save").innerHTML = saved(u); }
      catch (err) { b.disabled = false; b.textContent = err.message; }
    } else if ("pick" in d) answer(Number(d.pick));
    else if ("tok" in d) { quiz.order.push(Number(d.tok)); ask(); const q = u.quiz[quiz.i]; if (quiz.order.length === q.tokens.length) answer(quiz.order.map((j) => q.tokens[j])); }
    else if ("undo" in d) { quiz.order.splice(Number(d.undo), 1); ask(); }
    else if ("on" in d) { quiz.i++; quiz.mixed = null; if (quiz.i < u.quiz.length) ask(); else { b.disabled = true; result(); } }
    else if ("again" in d) { quiz = { u, i: 0, picks: [], order: [] }; ask(); }
    else if ("chat" in d) {
      b.disabled = true;
      try { const r = await api("POST", "/api/roleplay/sessions", { scenarioId: u.chat.id }); location.href = `roleplay.html#/s/${r.session.id}`; }
      catch (err) { b.disabled = false; document.getElementById("cerr").innerHTML = `<p class="err">${esc(err.message)}</p>`; }
    }
  });
  view.addEventListener("change", (e) => {
    if ("slow" in e.target.dataset) slow = e.target.checked;
    if ("hide" in e.target.dataset) { hideEn = e.target.checked; document.getElementById("body").classList.toggle("noEn", hideEn); }
  });

  function route() {
    hush();
    const m = location.hash.match(/^#\/(u\d+)\/(\w+)/), u = m && D.units.find((x) => x.id === m[1]);
    if (u && BODY[m[2]]) unit(u, m[2]); else home();
    window.scrollTo(0, 0);
  }
  const load = () => api("GET", "/api/lessons").then((d) => { D = d; route(); }).catch((e) => { view.innerHTML = `<p class="err">${esc(e.message)}</p>`; });
  addEventListener("hashchange", () => D && route());
  addEventListener("pageshow", (e) => { if (e.persisted) load(); });          // back from a chat: show it as done
  load();
})();
