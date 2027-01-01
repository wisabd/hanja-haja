// Top right of every page: "Sign in / Join free", or a round link to the account (signing out is on that page).
// Also: the back button that replaces the menu on phones while one task fills the screen (window.HHFocus).
(() => {
  const box = document.getElementById("acts");
  if (!box) return;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const draw = () => fetch("/api/auth/me").then((r) => r.json()).then(({ user }) => {
    if (!user) { box.innerHTML = '<a class="o" href="account.html">Sign in</a><a class="r" href="account.html#signup">Join free</a>'; return; }
    // not on the privacy page, which the question links to
    if (user.askResearch && !/\/privacy(\.html)?$/.test(location.pathname) && !document.getElementById("ask-js"))
      document.head.append(Object.assign(document.createElement("script"), { id: "ask-js", src: "js/ask-research.js" }));
    box.innerHTML = `<a class="me" href="account.html" title="${esc(user.email)}" aria-label="My account">${esc([...(user.name || user.email)][0].toUpperCase())}</a>`;
  }).catch(() => {});
  draw();
  // a menu that scrolls keeps the page you are on in view
  const lnb = document.querySelector(".lnb-in");
  const keep = () => { const on = lnb && lnb.querySelector("[aria-current]"); if (on) lnb.scrollLeft = on.offsetLeft - lnb.offsetLeft - (lnb.clientWidth - on.offsetWidth) / 2; };
  keep(); addEventListener("hashchange", () => setTimeout(keep));
  const back = document.querySelector(".gnb-back");
  window.HHFocus = (title, href) => {            // HHFocus() gives the menu back
    document.body.classList.toggle("focus", !!title);
    if (title) { back.href = href; back.querySelector("b").textContent = title; back.setAttribute("aria-label", `뒤로 Back: ${title}`); }
  };
  document.dispatchEvent(new Event("hh-nav"));
  document.addEventListener("hh-auth", draw);
  // in-page navigation (roots.html#/r/…) for the activity log; the server ignores it for signed-out visitors
  addEventListener("hashchange", () => {
    fetch("/api/events", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "view", page: location.pathname, hash: location.hash.slice(0, 200) }) }).catch(() => {});
  });   // account.html fires this after sign-in
})();
