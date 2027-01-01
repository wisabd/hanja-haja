// Active recall (roots.html#/recall): answer from memory first, then check. Loaded before app.js and uses its
// helpers (D, SRS, esc, resolve, nextReview, grade, GRADES …) once the page renders.
//   produce  see the meaning, write the Korean word         own schedule, RECALL["produce|<word>"]
//   guess    work out a new word from its Hanja roots       the grade starts the word as a normal flashcard
//   root     write every word you know from one root        own schedule, RECALL["root|<root>"]
"use strict";

const RECALL_KEY = "hh-recall";
let RECALL = (() => { try { return JSON.parse(localStorage.getItem(RECALL_KEY) || "{}"); } catch { return {}; } })();
// detail: how it went before the learner graded it, for the learner model (server/skills/evidence.js)
function saveRecall(name, g, minDays, detail) {
  const old = RECALL[name], t = dayStr();
  RECALL[name] = { ...nextReview(old, g, minDays), first: (old && old.first) || t, last: t };
  try { localStorage.setItem(RECALL_KEY, JSON.stringify(RECALL)); } catch { /* storage off */ }
  if (window.HHSync) window.HHSync.saveRecall(name, RECALL[name], detail);
}

const rc = { key: "", list: [], i: 0, shown: false, typed: "", hint: false, missed: [], skip: new Set() };
const RC_BATCH = 10;

const tidy = (s) => String(s).normalize("NFC").replace(/[\s.,!?~*]/g, "");
const glosses = (s) => String(s || "").toLowerCase().replace(/\([^)]*\)|~/g, "").split(/[,;/]/).map((x) => x.replace(/^\s*(to|a|an|the)\s+/, "").trim()).filter(Boolean);
const wordRoots = (c) => [...new Set((c.roots || []).map(resolve).filter((r) => r && r.hanja && r.gloss))];
function shuffled(a) {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
  return b;
}
function family(r) {                      // every word of a root, derived words included
  const keys = new Set();
  for (const w of r.words || []) { keys.add(w.id); (w.sub || []).forEach((s) => keys.add(s.id)); }
  return [...keys].map((k) => D.cards.get(k)).filter(Boolean);
}
// "공부하다" is as good as "공부" for the words the dictionary marks with * (they take 하다)
function takesHada(c) {
  if (!D.hada) {
    D.hada = new Set();
    for (const r of D.rootList) for (const w of r.words || []) for (const x of [w, ...(w.sub || [])]) if (x.hada) D.hada.add(x.id);
  }
  return D.hada.has(c.id);
}
const sameWord = (c, typed) => { const a = tidy(typed), h = tidy(c.hangul); return a === h || (takesHada(c) && a === `${h}하다`); };

// ------------------------------------------------------------- what to ask
function produceList() {
  const p = window.HHSync ? window.HHSync.producePlan(SRS, RECALL) : { due: [], fresh: [] };
  return [...shuffled(p.due), ...shuffled(p.fresh)].map((k) => D.cards.get(k)).filter(Boolean);
}
// New words made only of Hanja roots. Words whose roots the learner has already met come first, then TOPIK I,
// then words from big root families.
function guessList() {
  const met = new Set();
  for (const k of Object.keys(SRS)) { const c = D.cards.get(k); if (c) wordRoots(c).forEach((r) => met.add(r.id)); }
  return D.cardList.filter((c) => !SRS[c.id] && /^\p{Script=Han}{2,}(하다|되다)?$/u.test(c.hanja || ""))
    .map((c) => ({ c, rs: wordRoots(c) })).filter((x) => x.rs.length >= 2)
    .map(({ c, rs }) => ({ c, rs, score: Math.min(2, rs.filter((r) => met.has(r.id)).length) * 1000 + (c.level === "I" ? 500 : 0)
      + rs.reduce((n, r) => n + (r.words || []).length, 0) / rs.length - c.hangul.length }))
    .sort((a, b) => b.score - a.score)
    .filter((() => { const used = {}; return ({ rs }) => {       // at most 4 words per root, so one family doesn't fill the set
      if (rs.some((r) => used[r.id] >= 4)) return false;
      rs.forEach((r) => { used[r.id] = (used[r.id] || 0) + 1; }); return true;
    }; })()).slice(0, RC_BATCH).map((x) => x.c);
}
// Root of the day: one that is due again, else the not-yet-recalled root with the most studied words,
// else (nothing studied yet) the biggest families.
function pickRoot() {
  const t = dayStr();
  const all = D.rootList.filter((r) => !r.see && r.hanja && r.gloss && (r.words || []).length >= 3 && !rc.skip.has(r.id));
  const rec = (r) => RECALL[`root|${r.id}`];
  const due = all.filter((r) => rec(r) && rec(r).due <= t && rec(r).last !== t).sort((a, b) => rec(a).due.localeCompare(rec(b).due));
  if (due.length) return due[0];
  const studied = (r) => family(r).filter((c) => SRS[c.id]).length;
  return all.filter((r) => !rec(r)).map((r) => ({ r, s: studied(r), n: r.words.length }))
    .sort((a, b) => (b.s >= 3 ? b.s : 0) - (a.s >= 3 ? a.s : 0) || b.n - a.n)[0]?.r;
}
const rootDoneToday = () => Object.keys(RECALL).find((k) => k.startsWith("root|") && RECALL[k].last === dayStr());

// ------------------------------------------------------------------- page
function recallPage(params) {
  const mode = ["guess", "root"].includes(params.get("mode")) ? params.get("mode") : "produce";
  const missed = mode === "produce" && params.get("list") === "missed" && rc.missed.length > 0;
  const key = `${dayStr()}|${mode}|${params.get("root") || ""}|${missed ? rc.missed.map((c) => c.id).join() : ""}`;
  if (rc.key !== key) {
    Object.assign(rc, { key, mode, i: 0, shown: false, typed: "", hint: false, known: 0, again: 0 });
    if (mode === "root") startRoot(params.get("root") ? resolve(params.get("root")) : rootDoneToday() ? null : pickRoot());
    else rc.list = missed ? shuffled(rc.missed) : mode === "guess" ? guessList() : produceList();
  }
  const tabs = [["produce", "뜻 보고 쓰기", "Meaning to Korean"], ["guess", "한자로 짐작하기", "Guess from roots"], ["root", "오늘의 한자", "Character of the day"]]
    .map(([m, ko, en]) => `<a href="#/recall${m === "produce" ? "" : `?mode=${m}`}" ${m === mode ? 'class="on" aria-current="page"' : ""}><b>${ko}</b><span>${en}</span></a>`).join("");
  return `<nav class="rctabs" aria-label="Recall exercises">${tabs}</nav>${mode === "root" ? rootRecall() : wordRecall()}`;
}

const TIPS = {
  produce: "Write the word before you look. Producing a word is harder than recognising it, so these have their own review dates, separate from your flashcards.",
  guess: "Guess first, even if you're unsure. Your grade adds the word to your flashcards, and it comes back when it's due.",
};

function wordRecall() {
  const { mode } = rc, c = rc.list[rc.i];
  if (!c) return wordRecallEnd();
  const rs = wordRoots(c), ex = (c.examples || [])[0];
  const parts = `<div class="parts">${rs.map((r) => {
    const inner = `<b class="han">${esc(r.hanja)}</b><span>${esc(r.hangul)} · ${esc(r.gloss.split(/[,;]/)[0])}</span>`;
    return rc.shown ? `<a class="part" href="#/r/${enc(r.id)}/${enc(c.id)}">${inner}</a>` : `<div class="part">${inner}</div>`;
  }).join("")}</div>`;
  const sentence = ex ? `<p class="sent">${esc(ex.ko)}<small>${esc(ex.en)}</small></p>` : "";
  let face, suggest = 0;
  if (mode === "produce") {
    const right = rc.shown && sameWord(c, rc.typed);
    suggest = !rc.shown ? 0 : right ? (rc.hint ? 2 : 3) : 1;
    face = rc.shown
      ? `<p class="rcv ${right ? "ok" : "no"}" role="status">${right ? "맞아요! · Correct" : rc.typed ? `You wrote <s>${esc(rc.typed)}</s>` : "The answer is"}</p>
         <div class="hjr han">${esc(c.hanja || "")}</div><div class="w han">${esc(c.hangul)}</div><div class="mn">${esc(c.meaning)}</div>${rs.length ? parts : ""}${sentence}`
      : `<div class="hint">How do you say this in Korean?</div><div class="rcq">${esc(c.meaning)}</div>
         <form class="rcf" id="rcform"><input id="rcin" lang="ko" value="${esc(rc.typed)}" placeholder="한국어로 쓰세요" aria-label="Write the Korean word" autocomplete="off" autocapitalize="off" spellcheck="false">
         <button class="ink" type="submit">Check</button></form>
         <p class="rcmsg" id="rcmsg" role="status">${rc.hint ? hintText(c) : ""}</p>
         <div class="rcx">${rc.hint ? "" : '<button type="button" id="rchint">Hint</button>'}<button type="button" id="rcshow">I don't know</button></div>`;
  } else {
    const g = new Set(glosses(rc.typed));
    const right = rc.shown && glosses(c.meaning).some((m) => g.has(m));
    suggest = right ? 3 : 0;
    face = `<div class="hint">${rc.shown ? "" : "Here are its roots. What does the word mean?"}</div><div class="w han">${esc(c.hangul)}</div>${parts}${rc.shown
      ? `<div class="rcq">${esc(c.meaning)}</div>${rc.typed ? `<p class="rcv ${right ? "ok" : ""}">${right ? "맞아요! " : ""}Your guess: ${esc(rc.typed)}</p>` : ""}${sentence}`
      : `<form class="rcf" id="rcform"><input id="rcin" value="${esc(rc.typed)}" placeholder="Your guess in English" aria-label="Your guess in English" autocomplete="off" spellcheck="false">
         <button class="ink" type="submit">Check</button></form>`}`;
  }
  const prev = mode === "produce" ? RECALL[`produce|${c.id}`] : SRS[c.id];
  const grades = rc.shown ? `<div class="grades" role="group" aria-label="How well did you know it?">${GRADES.map(([g, ko, en, ivl]) =>
    `<button type="button" class="g${g}${g === suggest ? " sug" : ""}" data-g="${g}">${ko} <span lang="en">${en}</span><small>${ivl((prev && prev.ivl) || 0)}</small></button>`).join("")}</div>` : "";
  return `<div class="rcwrap"><div>
      <div class="deckbar"><div class="meter grow" aria-hidden="true"><i style="width:${Math.round((rc.i / rc.list.length) * 100)}%"></i></div><span class="muted">${rc.i + 1} / ${rc.list.length}</span></div>
      <div class="card back rc ${c.level === "II" ? "II" : ""}">${face}</div>${grades}
    </div>
    <aside class="pnl sess rcside"><h3>이번 학습 <small lang="en">Session</small></h3>
      <div class="kv"><span>외운 단어</span><b>${rc.known}</b></div><div class="kv"><span>다시 볼 단어</span><b class="red">${rc.again}</b></div>
      <div class="kv"><span>Check, or accept the marked grade</span><kbd>Enter</kbd></div><div class="kv"><span>Grade</span><kbd>1–4</kbd></div>
      <p class="muted">${TIPS[mode]}</p></aside></div>`;
}

function wordRecallEnd() {
  const guess = `<a class="btn" href="#/recall?mode=guess">Guess new words</a>`, root = `<a class="btn" href="#/recall?mode=root">Root of the day</a>`;
  if (rc.list.length) return `<div class="pnl rcend"><h2>잘했어요! <small lang="en">Done</small></h2><p>${rc.known} known, ${rc.again} to see again.</p>
    <div class="racts">${rc.mode === "guess" ? `<button type="button" id="rcmore" class="btn ink">10 more words</button>${root}` : `${guess}${root}`}</div></div>`;
  if (rc.mode === "guess") return `<div class="pnl rcend"><h2>No new words left to guess</h2><p>You have started every word made of Hanja roots.</p><div class="racts">${root}</div></div>`;
  const any = Object.keys(SRS).some((k) => SRS[k].g >= 3);
  return `<div class="pnl rcend"><h2>${any ? "Nothing to write today" : "Learn a few cards first"}</h2>
    <p>${any ? "You're up to date. Words come back here when they're due, and words you newly know join them, up to 10 a day."
      : "Words you grade Good or Easy on your flashcards come here next, and you write them from their meaning."}</p>
    <div class="racts">${any ? "" : '<a class="btn ink" href="#/cards">Open flashcards</a>'}${guess}${root}</div></div>`;
}

const hintText = (c) => `${c.hangul.replace(/\s/g, "").length} syllables · <b>${esc(choseong(c.hangul))}</b>`;

// ------------------------------------------------------- write a root's words
function startRoot(r) { Object.assign(rc, { r, found: [], shown: false, result: null }); }

function rootRecall() {
  const { r } = rc;
  if (!r) {
    const done = rootDoneToday(), d = done && D.roots.get(done.slice(5));
    return `<div class="pnl rcend"><h2>${d ? "오늘은 끝! · Done for today" : "No root to recall"}</h2>
      <p>${d ? `You recalled <a href="#/r/${enc(d.id)}"><span class="han">${esc(d.hanja)}</span> ${esc(d.hangul)}</a> today. It comes back on ${esc(RECALL[done].due)}.` : "You have recalled every root. They come back when they're due."}</p>
      <div class="racts"><button type="button" id="rcroot" class="btn ink">Do another root</button><a class="btn" href="#/recall">Meaning → Korean</a></div></div>`;
  }
  const fam = family(r), studied = fam.filter((c) => SRS[c.id]);
  const head = `<div class="rhead"><div class="glyph han" aria-hidden="true">${esc(r.hanja)}</div><div class="rinfo"><h1><span class="s">${esc(r.hangul)}</span> ${esc(r.gloss)}</h1>
    <div class="chiprow"><span class="chipx">${fam.length} words</span><span class="chipx r">${studied.length} you've studied</span></div></div></div>`;
  if (!rc.shown) return `${head}<div class="pnl rcroot"><p>Write every word you remember that uses <b class="han">${esc(r.hanja)}</b>. ${studied.length ? "" : "You haven't studied this family yet, so any word you know counts."}</p>
      <form class="rcf" id="rcform"><input id="rcin" lang="ko" placeholder="단어를 쓰고 Enter" aria-label="Write a word" autocomplete="off" autocapitalize="off" spellcheck="false"><button type="submit">Add</button></form>
      <p class="rcmsg" id="rcmsg" role="status"></p><div class="chips" id="rcfound">${foundChips()}</div>
      <div class="racts"><button type="button" id="rcdone" class="btn ink">Check my list</button><button type="button" id="rcskip" class="btn">Different root</button></div></div>`;
  const row = (c) => `<li><a class="k" href="#/w/${enc(c.id)}">${esc(c.hangul)}</a><span class="hj">${esc(c.hanja || "")}</span><span>${esc(c.meaning)}</span>${lvl(c.level)}</li>`;
  const { missed, fresh, due } = rc.result, few = fresh.slice(0, 8);
  return `${head}<div class="pnl rcend"><h2>You wrote ${rc.found.length} word${rc.found.length === 1 ? "" : "s"}${missed.length ? `, and missed ${missed.length} you've studied` : ""}</h2>
      <p>This root comes back on ${esc(due)}.</p>
      <div class="racts">${missed.length ? `<a class="btn ink" href="#/recall?list=missed">Practise the ${missed.length} you missed</a>` : ""}<button type="button" id="rcroot" class="btn">Do another root</button><a class="btn" href="#/r/${enc(r.id)}">Open the root page</a></div></div>
    ${missed.length ? `<h2>놓친 단어 <small lang="en">Missed</small></h2><ul class="hits">${missed.map(row).join("")}</ul>` : ""}
    ${rc.found.length ? `<h2>쓴 단어 <small lang="en">You wrote</small></h2><ul class="hits">${rc.found.map(row).join("")}</ul>` : ""}
    ${few.length ? `<h2>새 단어 <small lang="en">Not studied yet</small></h2><ul class="hits">${few.map(row).join("")}</ul>${fresh.length > few.length ? `<p class="muted">and ${fresh.length - few.length} more on the <a href="#/r/${enc(r.id)}"><u>root page</u></a></p>` : ""}` : ""}`;
}
const foundChips = () => rc.found.map((c) => `<span class="chip">${esc(c.hangul)}</span>`).join("");

function addWords(text) {                 // one word, or several separated by spaces or commas
  const fam = family(rc.r), whole = fam.find((c) => sameWord(c, text));
  const notes = [];
  for (const w of whole ? [text] : text.split(/[\s,]+/).filter(Boolean)) {
    const c = fam.find((x) => sameWord(x, w));
    if (c && rc.found.includes(c)) notes.push(`${w} is already on your list.`);
    else if (c) rc.found.push(c);
    else notes.push(D.cardList.some((x) => sameWord(x, w)) ? `${w} doesn't use ${rc.r.hanja}.` : `${w} isn't in the word list for ${rc.r.hanja}.`);
  }
  return notes.join(" ");
}
function checkRoot() {
  const fam = family(rc.r), rest = fam.filter((c) => !rc.found.includes(c));
  const studied = fam.filter((c) => SRS[c.id]).length;
  const share = rc.found.length / Math.max(studied, Math.min(5, fam.length));
  const name = `root|${rc.r.id}`;
  rc.missed = rest.filter((c) => SRS[c.id]);
  saveRecall(name, share >= 0.9 ? 4 : share >= 0.6 ? 3 : share >= 0.3 ? 2 : 1, 1,       // never twice on the same day
    { share: Math.min(1, share), found: rc.found.map((c) => c.id), missed: rc.missed.map((c) => c.id) });
  rc.result = { missed: rc.missed, fresh: rest.filter((c) => !SRS[c.id]).sort(byLevel), due: RECALL[name].due };
  rc.shown = true; render();
}

// ----------------------------------------------------------------- wiring
function wireRecall() {
  const $ = (id) => document.getElementById(id);
  const input = $("rcin");
  const on = (id, fn) => $(id)?.addEventListener("click", fn);
  // a phone's keyboard would cover the card, so only computers get the cursor in the box straight away
  if (input && matchMedia("(hover:hover)").matches) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  document.querySelector(".grades .sug")?.focus();
  $("rcform")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (rc.mode === "root") {
      if (!text) return;
      $("rcmsg").textContent = addWords(text);
      $("rcfound").innerHTML = foundChips();
      input.value = ""; input.focus();
      return;
    }
    if (!text && rc.mode === "produce") return;
    rc.typed = text;
    const c = rc.list[rc.i];
    if (rc.mode === "produce" && !sameWord(c, text)) {      // another word with the same meaning is not a mistake
      const want = new Set(glosses(c.meaning));
      if (D.cardList.some((x) => sameWord(x, text) && glosses(x.meaning).some((m) => want.has(m)))) {
        rc.hint = true; render();
        $("rcmsg").innerHTML = `${esc(text)} has that meaning too. This card wants another word: ${hintText(c)}`;
        return;
      }
    }
    rc.shown = true; render();
  });
  on("rchint", () => { rc.typed = input.value; rc.hint = true; render(); });
  on("rcshow", () => { rc.typed = ""; rc.shown = true; render(); });
  on("rcmore", () => { rc.key = ""; render(); });
  on("rcdone", () => { if (input.value.trim()) addWords(input.value.trim()); checkRoot(); });
  on("rcskip", () => { rc.skip.add(rc.r.id); nextRoot(); });
  on("rcroot", nextRoot);
  document.querySelectorAll(".rcwrap .grades [data-g]").forEach((b) => b.addEventListener("click", () => gradeRecall(+b.dataset.g)));
}
function nextRoot() {
  if (location.hash.includes("root=")) {            // came from a root page: drop that root from the address
    history.replaceState(null, "", "#/recall?mode=root");
    rc.key = `${dayStr()}|root||`;
  }
  startRoot(pickRoot()); render();
}
function gradeRecall(g) {
  const c = rc.list[rc.i];
  if (!c || !rc.shown) return;
  if (rc.mode === "produce") saveRecall(`produce|${c.id}`, g, 0, { right: sameWord(c, rc.typed), hint: rc.hint }); else grade(c.id, g);
  if (g === 1) { rc.again++; rc.list.splice(Math.min(rc.i + 4, rc.list.length), 0, c); }
  else if (g >= 3) rc.known++;
  Object.assign(rc, { i: rc.i + 1, shown: false, typed: "", hint: false });
  render();
}
document.addEventListener("keydown", (e) => {
  if (!location.hash.startsWith("#/recall") || rc.mode === "root" || !rc.shown || e.ctrlKey || e.metaKey || e.altKey) return;
  if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
  if (e.repeat && e.key === "Enter") e.preventDefault();        // a held Enter must not grade the card it just opened
  else if (/^[1-4]$/.test(e.key)) gradeRecall(+e.key);
});
