// Read anything: paste a text, see it marked, tap a word, make cards. The marks come from POST /api/read
// (server/read/). The pasted text stays in this page's memory; nothing here writes it to storage.
(() => {
  "use strict";
  const view = document.getElementById("view"), $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const enc = encodeURIComponent, first = (s) => String(s || "").split(/[,;]/)[0];
  const MAX = 5000, PICKED = 20;
  const LEVELS = [["none", "Only words I've practised here"], ["I", "TOPIK I words"], ["II", "TOPIK I and II words"]];
  const store = { get: () => { try { return localStorage.getItem("hh-read-level"); } catch { return null; } }, set: (v) => { try { localStorage.setItem("hh-read-level", v); } catch { /* storage off */ } } };
  const SAMPLES = {
    "Rental contract": "임차인은 계약 기간이 끝나면 보증금을 돌려받을 수 있다. 월세는 매달 5일에 임대인의 계좌로 입금한다. 관리비는 임차인이 부담하며 수도 요금은 별도로 납부한다.\n퇴실할 때는 한 달 전에 임대인에게 알려야 한다. 임차인이 시설을 파손한 경우에는 수리 비용을 부담한다.",
    "News": "정부는 내년부터 대중교통 요금을 인상하기로 결정했다고 밝혔다. 물가 상승으로 운영 비용이 크게 늘었기 때문이다. 시민들은 요금 인상에 반대하는 의견을 내고 있다.\n전문가들은 저소득층에 대한 지원 대책이 함께 마련되어야 한다고 지적했다.",
    "KakaoTalk chat": "민지야 오늘 저녁에 시간 있어? 😊\n회사 근처에 새로 생긴 식당 예약했는데 같이 가자!\n7시까지 도착할 수 있으면 답장 줘ㅋㅋ\n아 그리고 지난번에 빌린 우산도 가져갈게. 늦으면 미리 연락해~",
  };
  const S = { text: "", data: null, sel: null, shown: new Set(), pick: new Set(), touched: false, made: null, busy: false, asking: null };

  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }).catch(() => null);
    if (r && r.status === 401) { location.href = "account.html?next=" + enc("/read.html"); return new Promise(() => {}); }
    const d = r && await r.json().catch(() => null);
    if (!r || !r.ok) throw new Error((d && d.message) || "Something went wrong. Check your connection and try again.");
    return d;
  }
  const word = (id) => S.data.words.find((w) => w.id === id);
  const ready = (w) => w.mark !== "know" && !!w.meaning && !w.off;                  // can become a card
  const missing = () => S.data.words.filter((w) => !w.meaning && !w.off);

  // ---------------------------------------------------------------- paste
  function form(msg) {
    view.innerHTML = `<form id="f"><label class="small" for="t"><b>Korean text</b> <span class="muted">(up to ${MAX.toLocaleString("en-US")} characters)</span></label>
      <textarea id="t" lang="ko" autocomplete="off" spellcheck="false" placeholder="여기에 붙여 넣으세요">${esc(S.text)}</textarea>
      <div class="row"><span class="lv"><label for="lv">I already know</label><select id="lv">${LEVELS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></span>
        <button class="btn ink end" id="go">Mark my words</button></div>
      <p class="muted small">The text is read on our own server and not saved. Nothing goes to an AI service unless you ask for it.</p>
      <div id="msg" role="alert">${msg ? `<div class="err">${esc(msg)}</div>` : ""}</div>
      <div class="row"><span class="muted">No text at hand? Try a sample:</span>${Object.keys(SAMPLES).map((k) => `<button type="button" class="link" data-s="${k}">${k}</button>`).join("")}</div></form><div id="saved"></div>`;
    $("lv").value = store.get() || (S.data && S.data.level) || "none";
    let chosen = !!(store.get() || S.data);
    $("lv").onchange = () => { chosen = true; store.set($("lv").value); };
    view.querySelectorAll("[data-s]").forEach((b) => { b.onclick = () => { $("t").value = SAMPLES[b.dataset.s]; $("t").focus(); }; });
    $("f").onsubmit = (e) => { e.preventDefault(); S.text = $("t").value; read(chosen ? $("lv").value : undefined); };
    saved();
  }

  async function read(level) {
    const b = $("go"); if (b) { b.disabled = true; b.textContent = "Reading…"; }
    try {
      const text = S.text.normalize("NFC").replace(/\r\n?/g, "\n");
      S.data = await api("POST", "/api/read", { text, ...(level ? { level } : {}) });
      Object.assign(S, { text, sel: null, shown: new Set(), touched: false, made: null, asking: null });
      choose(); result(); scrollTo(0, 0);
    } catch (e) { S.data ? note(e.message) : form(e.message); }
  }
  // The most frequent words first, 20 at most, until the learner changes the choice themselves
  function choose() {
    if (S.touched) return;
    S.pick = new Set(S.data.words.filter((w) => ready(w) && !w.carded).sort((a, b) => b.n - a.n).slice(0, PICKED).map((w) => w.id));
  }

  // --------------------------------------------------------------- result
  function marked() {
    let html = "", at = 0;
    for (const s of S.data.spans) {
      if (s.start < at) continue;
      const w = word(s.word);
      html += esc(S.text.slice(at, s.start));
      const t = esc(S.text.slice(s.start, s.end));
      html += w.off ? t : `<button type="button" class="w ${w.mark}" data-w="${esc(w.id)}" aria-label="${t}, ${w.mark === "know" ? "you know this" : w.mark === "guess" ? "guess from roots" : "to learn"}">${t}</button>`;
      at = s.end;
    }
    return html + esc(S.text.slice(at));
  }
  function result() {
    const c = { know: 0, guess: 0, learn: 0 };
    S.data.words.forEach((w) => { if (!w.off) c[w.mark]++; });
    view.innerHTML = `<div class="row"><button type="button" class="btn" id="back">Paste another text</button>
        <span class="lv end"><label for="lv">I already know</label><select id="lv">${LEVELS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></span></div>
      <div class="legend"><span><span class="w know">You know</span><b>${c.know}</b></span><span><span class="w guess">Guess from roots</span><b>${c.guess}</b></span><span><span class="w learn">To learn</span><b>${c.learn}</b></span></div>
      <div id="msg" role="alert"></div>
      <div class="grid"><div class="pnl text" lang="ko" id="text">${marked()}</div><aside class="pnl one side2${S.sel ? "" : " idle"}" id="one" aria-live="polite"></aside></div>
      <div id="ask"></div><div id="cards"></div>`;
    $("lv").value = S.data.level;
    $("lv").onchange = () => { store.set($("lv").value); read($("lv").value); };
    $("back").onclick = () => { S.text = ""; form(); };
    $("text").onclick = (e) => { const b = e.target.closest("[data-w]"); if (!b) return;
      S.sel = b.dataset.w; one();
      if (matchMedia("(max-width:800px)").matches) { const over = b.getBoundingClientRect().bottom - $("one").getBoundingClientRect().top + 24; if (over > 0) scrollBy({ top: over }); }   // keep the word above the sheet
    };
    one(); ask(); cards();
  }
  const note = (m) => { const b = $("msg"); if (b) b.innerHTML = m ? `<div class="err">${esc(m)}</div>` : ""; };

  // ------------------------------------------------------------- one word
  const partRow = (p) => {
    const name = p.root ? `<a href="roots.html#/r/${enc(p.root)}"><b lang="ko">${esc(p.surface)}</b> ${esc(first(p.gloss))}</a>` : `<b lang="ko">${esc(p.surface)}</b> ${esc(first(p.gloss))}`;
    const why = p.known ? (p.via.length ? `You know it from <span lang="ko">${p.via.map(esc).join(", ")}</span>` : "You know this one") : "New to you";
    return `<li class="${p.known ? "yes" : "no"}"><span class="h">${esc(p.hanja || p.surface)}</span><span>${name}<br><span class="muted small">${why}</span></span></li>`;
  };
  function one() {
    const box = $("one"), w = S.sel && word(S.sel);
    document.querySelectorAll("#text .w").forEach((b) => b.classList.toggle("on", b.dataset.w === S.sel));
    document.body.classList.toggle("sheet", !!w); box.classList.toggle("idle", !w);
    if (!w) { box.innerHTML = '<p class="muted" style="margin:0">Tap a marked word to see its meaning and roots.</p>'; return; }
    const hidden = w.mark === "guess" && !S.shown.has(w.id), parts = w.parts.length > 1 || (w.parts[0] && w.parts[0].hanja) ? `<ul class="parts">${w.parts.map(partRow).join("")}</ul>` : "";
    const status = w.mark === "know" ? (w.why === "level" ? `Counted as known because it's on the TOPIK ${esc(w.level)} list.` : "You know this from your own practice.")
      : w.why === "practised" ? "You've practised this one, but it isn't solid yet." : "";
    const senses = w.kind === "dict" && /[,;]/.test(w.meaning || "") && S.data.lookups.on && !w.here;
    box.innerHTML = `<div class="row" style="margin:0"><p class="big" lang="ko">${esc(w.form)}${w.hanja ? `<small>${esc(w.hanja)}</small>` : ""}</p><button type="button" class="link end close" id="shut">Close</button></div>
      ${hidden ? `${parts}<p><b>What do you think it means?</b></p><button type="button" class="btn ink" id="show">${w.meaning ? "Show the meaning" : "Continue"}</button>`
        : `<p class="mean">${w.meaning ? esc(w.meaning) : '<span class="muted">Not in our dictionary yet.</span>'}</p>${w.here ? `<p><b>Here:</b> ${esc(w.here)}</p>` : ""}${parts}
           ${status ? `<p class="muted small">${status}</p>` : ""}
           ${w.kind === "new" && w.hanja && !w.meaning ? '<p class="muted small">The Hanja comes from a word list and wasn\'t checked for this sentence.</p>' : ""}
           ${w.carded ? '<p class="muted small">Already in your cards.</p>' : ""}
           <div class="row">${ready(w) ? `<button type="button" class="btn" id="tog">${S.pick.has(w.id) ? "Leave out of cards" : "Add to cards"}</button>` : ""}
           ${!w.meaning && S.data.lookups.on ? '<button type="button" class="btn ink" id="look">Look it up with Claude</button>' : ""}
           ${senses ? '<button type="button" class="link" id="sense">Which meaning is it here?</button>' : ""}</div>`}`;
    const on = (id, f) => { const b = $(id); if (b) b.onclick = f; };
    on("shut", () => { S.sel = null; one(); });
    on("show", () => { S.shown.add(w.id); one(); });
    on("tog", () => { S.touched = true; S.pick.has(w.id) ? S.pick.delete(w.id) : S.pick.add(w.id); one(); cards(); });
    on("look", () => open([w.id]));
    on("sense", () => open([w.id]));
  }

  // -------------------------------------------------------- ask Claude
  function open(ids) { S.asking = ids; ask(); $("ask").scrollIntoView({ block: "center" }); const b = $("send"); if (b) b.focus({ preventScroll: true }); }
  function ask() {
    const box = $("ask"), L = S.data.lookups, gone = missing();
    if (!L.on || (!S.asking && !gone.length)) { box.innerHTML = ""; return; }
    if (!S.asking) {
      box.innerHTML = `<section class="pnl ask"><h2>${gone.length} word${gone.length === 1 ? " isn't" : "s aren't"} in our dictionary</h2>
        <p>Claude, an AI service by Anthropic, can look ${gone.length === 1 ? "it" : "them"} up. You'll see what is sent first.</p>
        <button type="button" class="btn" id="prep">See what would be sent</button></section>`;
      $("prep").onclick = () => open(missing().slice(0, L.max).map((w) => w.id));
      return;
    }
    const ws = S.asking.map(word), out = L.left === 0;
    box.innerHTML = `<section class="pnl ask"><h2>Send this to Claude?</h2>
      <p>These sentences would go to Anthropic, the company behind Claude. We replaced numbers, links and the names we recognised with ○○, but a name can slip through, so check first.</p>
      <ul class="sent2" tabindex="0" aria-label="What would be sent">${ws.map((w) => `<li><b lang="ko">${esc(w.form)}</b><br><span lang="ko">${esc(w.sentence)}</span></li>`).join("")}</ul>
      ${missing().length > L.max && ws.length === L.max ? `<p class="muted small">The first ${L.max} words. You can send the rest afterwards.</p>` : ""}
      <div class="row"><button type="button" class="btn ink" id="send"${out ? " disabled" : ""}>Send ${ws.length === 1 ? "this word" : `these ${ws.length} words`}</button><button type="button" class="btn" id="no">Don't send</button>
      ${L.left === null ? "" : `<span class="muted small">${out ? "No look-ups left today. They start again tomorrow." : `${L.left} look-up${L.left === 1 ? "" : "s"} left today`}</span>`}</div><div id="askmsg" role="alert"></div></section>`;
    $("no").onclick = () => { S.asking = null; ask(); };
    $("send").onclick = () => send(ws);
  }
  async function send(ws) {
    $("send").disabled = true; $("send").textContent = "Asking…";
    try {
      const d = await api("POST", "/api/read/lookup", { level: S.data.level, items: ws.map((w) => ({ form: w.form, sentence: w.sentence, ...(w.kind === "dict" ? { key: w.key } : {}) })) });
      ws.forEach((w, i) => {
        const r = d.words[i];
        if (!r || r.kind !== "word") { if (w.kind === "new") w.off = true; return; }                // a name, or not a word: leave it unmarked
        if (w.kind === "dict") { w.here = r.meaning; return; }
        const { meaning, mark, parts, why } = r;
        Object.assign(w, { meaning, hanja: r.hanja || null, mark, parts, why });
      });
      S.data.lookups.left = d.left; S.asking = null;
      if (S.sel && word(S.sel).off) S.sel = null;
      choose(); result();
    } catch (e) { ask(); $("askmsg").innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  }

  // --------------------------------------------------------------- cards
  function cards() {
    const box = $("cards");
    if (S.made) {
      box.innerHTML = `<section class="pnl cards" role="status"><h2>${S.made.length} card${S.made.length === 1 ? "" : "s"} added to My words</h2><div class="row"><a class="btn ink" href="roots.html#/cards?from=reading&words=${S.made.map(enc).join(",")}">Study them now</a></div></section>`;
      return;
    }
    const list = S.data.words.filter((w) => ready(w) && !w.carded).sort((a, b) => b.n - a.n), n = list.filter((w) => S.pick.has(w.id)).length;
    if (!list.length) { box.innerHTML = ""; return; }
    box.innerHTML = `<section class="pnl cards"><h2>Make cards from this text</h2><p class="muted">Meanings stay hidden for words you could guess until you've tried them.</p>
      <ul class="pick">${list.map((w) => `<li><label><input type="checkbox" data-c="${esc(w.id)}"${S.pick.has(w.id) ? " checked" : ""}><span><b lang="ko">${esc(w.form)}</b><em>${w.mark === "guess" && !S.shown.has(w.id) ? "guess it first" : esc(w.meaning)}</em></span></label></li>`).join("")}</ul>
      <label class="keep"><input type="checkbox" id="keep"${S.keep ? " checked" : ""}><span>Save the sentence on each card too. <span class="muted">Leave this off for private texts. Numbers and names we recognise are hidden.</span></span></label>
      <button type="button" class="btn ink" id="make"${n ? "" : " disabled"}>Make ${n} card${n === 1 ? "" : "s"}</button></section>`;
    box.querySelectorAll("[data-c]").forEach((c) => { c.onchange = () => {
      S.touched = true; c.checked ? S.pick.add(c.dataset.c) : S.pick.delete(c.dataset.c);
      const k = list.filter((w) => S.pick.has(w.id)).length; $("make").textContent = `Make ${k} card${k === 1 ? "" : "s"}`; $("make").disabled = !k; if (S.sel) one();
    }; });
    $("keep").onchange = () => { S.keep = $("keep").checked; };
    $("make").onclick = async () => {
      $("make").disabled = true;
      try {
        const d = await api("POST", "/api/read/cards", { keep: !!S.keep, items: list.filter((w) => S.pick.has(w.id)).map((w) => ({ key: w.key, form: w.form, ...(w.kind === "new" ? { meaning: w.meaning, hanja: w.hanja } : {}), ...(S.keep ? { sentence: w.sentence } : {}) })) });
        S.made = d.keys; S.keep = false; cards(); $("cards").scrollIntoView({ block: "center" });
      } catch (e) { note(e.message); $("make").disabled = false; $("msg").scrollIntoView({ block: "center" }); }
    };
  }

  // ------------------------------------- what earlier readings left behind
  async function saved() {
    const list = await api("GET", "/api/read/cards").catch(() => []), box = $("saved");
    if (!box || !list.length) return;
    box.innerHTML = `<details class="saved"><summary>Saved from your reading (${list.length})</summary><p class="muted small">New words and the sentences you chose to keep. Deleting removes the sentence, and the card too if the word isn't in our dictionary.</p>
      <ul>${list.map((c, i) => `<li><span><b lang="ko">${esc(c.form)}</b> <span class="muted">${esc(c.meaning)}</span>${c.sentence ? `<br><span class="small" lang="ko">${esc(c.sentence)}</span>` : ""}</span><button type="button" class="link" data-d="${i}" aria-label="Delete ${esc(c.form)}">Delete</button></li>`).join("")}</ul></details>`;
    box.querySelectorAll("[data-d]").forEach((b) => { b.onclick = async () => {
      const c = list[b.dataset.d]; b.disabled = true;
      try {
        await api("DELETE", `/api/read/cards/${enc(c.key)}`, {});
        if (c.own) for (const [k, name] of [["hh-srs", c.key], ["hh-recall", `produce|${c.key}`]]) try { const v = JSON.parse(localStorage.getItem(k) || "{}"); delete v[name]; localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage off */ }
        b.closest("li").remove();
      } catch (e) { b.disabled = false; note(e.message); }
    }; });
  }
  form();
})();
