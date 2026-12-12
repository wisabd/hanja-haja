// Visitor analytics with Umami (https://umami.is). Optional.
// When UMAMI_WEBSITE_ID and UMAMI_SCRIPT_URL are both set in .env, every HTML page
// gets the Umami tracking script added just before </head>. When either is empty,
// pages are served exactly as they are and nothing extra loads in the browser.
import { readFile } from "node:fs/promises";
import path from "node:path";

const attr = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export function umamiSnippet(env = process.env) {
  const id = (env.UMAMI_WEBSITE_ID || "").trim();
  const src = (env.UMAMI_SCRIPT_URL || "").trim();
  if (!id || !src) return "";
  const domains = (env.UMAMI_DOMAINS || "").trim();
  return `<script defer src="${attr(src)}" data-website-id="${attr(id)}"${domains ? ` data-domains="${attr(domains)}"` : ""}></script>
<script>/* count hash-link pages (roots.html#/r/…) as page views too */addEventListener("hashchange",function(){window.umami&&umami.track()})</script>
`;
}

// Express middleware: serves public/*.html with the snippet added. Put it before express.static.
export function analyticsPages(publicDir, env = process.env) {
  const snippet = umamiSnippet(env);
  if (!snippet) return (req, res, next) => next();
  const root = path.resolve(publicDir);
  return async (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    let p;
    try { p = decodeURIComponent(req.path); } catch { return next(); }
    if (p.endsWith("/")) p += "index.html";
    else if (!path.extname(p)) p += ".html";
    if (path.extname(p) !== ".html") return next();
    const file = path.resolve(root, "." + p);
    if (!file.startsWith(root + path.sep)) return next();
    let html;
    try { html = await readFile(file, "utf8"); } catch { return next(); }
    const i = html.search(/<\/head>/i);
    html = i < 0 ? snippet + html : html.slice(0, i) + snippet + html.slice(i);
    res.set("Cache-Control", "private, no-cache");   // see express.static in index.js
    res.type("html").send(html);
  };
}
