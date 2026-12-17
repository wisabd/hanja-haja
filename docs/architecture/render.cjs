// Renders the architecture diagrams to PNG with Playwright: node docs/architecture/render.cjs
//   architecture.html    -> architecture.png    (system design: pages, server, database, accounts, hosting)
//   ai-architecture.html -> ai-architecture.png (AI system design: RAG, role-play agent, group scenes, models, evals)
const { chromium } = require("playwright");
const path = require("path");
(async () => {
  const b = await chromium.launch();
  for (const name of ["architecture", "ai-architecture"]) {
    const p = await b.newPage({ viewport: { width: 1640, height: 1400 }, deviceScaleFactor: 2 });
    await p.goto("file://" + path.join(__dirname, name + ".html"));
    await p.waitForTimeout(300);
    await p.locator("#c").screenshot({ path: path.join(__dirname, name + ".png") });
    await p.close();
  }
  await b.close();
})();
