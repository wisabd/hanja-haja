// Saves the signed-in learner's progress to Postgres through the API. Pages keep their own
// localStorage copy too, so they still work offline or if the server is down.
// window.Learner.progress() → { grammar: { "I|이/가": 1 }, practice: { "35R5": {...} } } or null
(() => {
  let id = null;
  const call = (method, path, body) => fetch(`/api/learners/${id}${path}`, {
    method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined,
  });

  const ready = (async () => {
    try {
      const me = await fetch("/api/auth/me").then((r) => r.json());
      if (!me.user?.hasAccess) { location.href = "account.html?next=" + encodeURIComponent(location.pathname + location.search + location.hash); return null; }
      id = me.user.learnerId;
      const r = await call("GET", "/progress");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      console.warn("Progress will stay on this device only:", e.message);
      return null;
    }
  })();

  const send = (method, path, body) => ready.then((p) => p && call(method, path, body)).catch((e) => console.warn("Could not save progress:", e.message));

  window.Learner = {
    progress: () => ready,
    setGrammar: (level, pattern, learned) => send("PUT", "/grammar", { level, pattern, learned }),
    setAnswer: (qid, state) => send("PUT", `/practice/${encodeURIComponent(qid)}`, state),
    clearAnswers: (ids) => send("POST", "/practice/clear", { ids }),
  };
})();
