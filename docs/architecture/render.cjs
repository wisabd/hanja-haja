// Renders architecture.html to architecture.png with Playwright: node docs/architecture/render.cjs
const { chromium } = require("playwright");
const path = require("path");
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1640, height: 1080 }, deviceScaleFactor: 2 });
  await p.goto("file://" + path.join(__dirname, "architecture.html"));
  await p.waitForTimeout(300);
  await p.locator("#c").screenshot({ path: path.join(__dirname, "architecture.png") });
  await b.close();
})();
