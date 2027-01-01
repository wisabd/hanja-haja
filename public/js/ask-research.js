// The pop-up that asks, once, whether a learner's conversations may be used for research. js/nav.js loads it on every
// page for a signed-in learner who hasn't answered. It waits for an answer, so Yes and No must stay equally easy, and
// nothing else in the app may depend on which one they choose.
(() => {
  "use strict";
  const box = document.createElement("dialog");
  box.className = "askres";
  box.setAttribute("aria-labelledby", "askresH"); box.setAttribute("aria-describedby", "askresP");
  box.innerHTML = `<h2 id="askresH" tabindex="-1" autofocus>대화를 연구에 써도 될까요? <small lang="en">May we use your conversations for research?</small></h2>
    <p lang="en" id="askresP">The developer would read your role-play conversations, including earlier ones, without your name or email, and use them to test the AI characters and the coach. The app works the same whether you say yes or no, and you can change your answer on your account page.</p>
    <p lang="ko">지난 대화를 포함한 역할극 대화를 이름과 이메일 없이 연구에 씁니다. 어떻게 답해도 앱은 똑같이 쓸 수 있고, 답은 계정 페이지에서 바꿀 수 있어요.</p>
    <p><a href="privacy.html#research" target="_blank" rel="noopener">More about this</a> · <a href="privacy.html#research-ko" target="_blank" rel="noopener" lang="ko">자세히 보기</a></p>
    <div class="racts"><button type="button" class="btn" data-on="1">네 <small lang="en">Yes</small></button><button type="button" class="btn" data-on="">아니요 <small lang="en">No</small></button></div>
    <p class="say" role="alert"></p>`;
  let done = false;
  const finish = () => { done = true; box.close(); box.remove(); };
  // Escape doesn't answer. Some browsers close a dialog on a second Escape whatever the page says, so open it again.
  box.addEventListener("cancel", (e) => e.preventDefault());
  box.addEventListener("close", () => { if (!done) box.showModal(); });
  box.addEventListener("click", async (e) => {
    if (e.target.closest(".later")) return finish();
    const b = e.target.closest("[data-on]");
    if (!b) return;
    const on = !!b.dataset.on, all = box.querySelectorAll("[data-on]"), say = box.querySelector(".say");
    all.forEach((x) => { x.disabled = true; }); say.textContent = "";
    const r = await fetch("/api/auth/research", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on }) }).catch(() => null);
    if (r && r.ok) {
      const same = document.getElementById("resOn"); if (same) same.checked = on;      // the box on the account page
      return finish();
    }
    all.forEach((x) => { x.disabled = false; });
    // a server problem must not lock anyone out of the app
    say.innerHTML = 'Your answer could not be saved. Try again, or <button type="button" class="later">carry on and answer later</button>.';
  });
  document.body.append(box);
  box.showModal();
})();
