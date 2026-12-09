// Top-right of every page: "Sign in / Join free", or the account link and "Sign out".
// Also shows [data-paid] blocks and hides [data-free] ones when the server asks for the $1 payment (REQUIRE_PAYMENT=true),
// and logs in-page views (roots.html#/r/...) for signed-in learners, which the server can't see on its own.
(() => {
  const box = document.getElementById("acts");
  if (!box) return;
  if (!document.getElementById("acts-css")) {
    const st = document.createElement("style"); st.id = "acts-css";
    st.textContent = `#acts{display:flex;gap:10px;align-items:center;margin-left:auto}
#acts a,#acts button{display:inline-flex;align-items:center;min-height:40px;padding:8px 16px;border-radius:999px;font:500 14px "Noto Sans KR",system-ui,sans-serif;text-decoration:none;cursor:pointer}
#acts .o{border:1.5px solid var(--ink,#2B2520);color:var(--ink,#2B2520);background:none}
#acts .r{background:var(--red,#C8343B);color:#fff;border:0;font-weight:700}
#acts button.o{border-color:var(--line,#EADFC8);color:var(--mute,#6B5E4F)}`;
    document.head.appendChild(st);
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let signedIn = false;
  const draw = () => fetch("/api/auth/me").then((r) => r.json()).then(({ user, paymentRequired, payment }) => {
    const price = payment && payment.currency === "USD" ? `$${Number(payment.amount)}` : payment ? `${payment.amount} ${payment.currency}` : "$1";
    document.querySelectorAll("[data-paid]").forEach((e) => { e.hidden = !paymentRequired; });
    document.querySelectorAll("[data-free]").forEach((e) => { e.hidden = !!paymentRequired; });
    signedIn = !!user;
    if (!user) { box.innerHTML = `<a class="o" href="account.html">Sign in</a><a class="r" href="account.html#signup">${paymentRequired ? `Join for ${price}` : "Join free"}</a>`; return; }
    box.innerHTML = (user.hasAccess ? `<a class="o" href="account.html" title="${esc(user.email)}">${esc(user.name || "Account")}</a>` : `<a class="r" href="account.html">Finish: contribute ${price}</a>`)
      + '<button class="o" type="button" id="signout">Sign out</button>';
    document.getElementById("signout").onclick = () =>
      fetch("/api/auth/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).finally(() => { location.href = "index.html"; });
  }).catch(() => {});
  draw();
  document.addEventListener("hh-auth", draw);
  // in-page navigation (hash routes) for the research log
  addEventListener("hashchange", () => {
    if (!signedIn) return;
    fetch("/api/events", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "view", page: location.pathname, hash: location.hash.slice(0, 200) }) }).catch(() => {});
  });   // account.html fires this after sign-in
})();
