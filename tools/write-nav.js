// The header of every page: the five tabs and, under them, the pages of the tab you are in.
// The pages are plain files with no build step, so the menu lives here once: change it, then run
//   node tools/write-nav.js
import fs from "node:fs";

const PAGES = {          // page: [tab, page in the second row]
  "index.html": ["home"], "roots.html": ["learn", "roots"], "grammar.html": ["learn", "grammar"], "read.html": ["learn", "read"], "lessons.html": ["learn", "lessons"],
  "practice.html": ["topik"], "roleplay.html": ["talk", "roleplay"], "scenes.html": ["talk", "scenes"],
  "plan.html": ["my", "plan"], "skills.html": ["my", "skills"], "account.html": ["my", "account"], "guide.html": ["my", "guide"], "privacy.html": [],
};
const TABS = [["home", "홈", "Home", "index.html"], ["learn", "학습", "Learn", "roots.html"], ["topik", "시험", "TOPIK", "practice.html"], ["talk", "회화", "Speak", "roleplay.html"], ["my", "MY", "Me", "plan.html"]];
const SUB = {
  learn: [["roots", "한자", "Roots", "roots.html#/"], ["cards", "단어 카드", "Cards", "roots.html#/cards"], ["recall", "떠올리기", "Recall", "roots.html#/recall"], ["grammar", "문법", "Grammar", "grammar.html"], ["read", "글 읽기", "Read", "read.html"], ["lessons", "첫걸음", "Beginner path", "lessons.html"]],
  talk: [["roleplay", "1:1 대화", "Role-play", "roleplay.html"], ["scenes", "단체 대화", "Group scenes", "scenes.html"]],
  my: [["plan", "주간 계획", "Weekly plan", "plan.html"], ["skills", "내 실력", "My skills", "skills.html"], ["account", "계정", "Account", "account.html"], ["guide", "이용 안내", "Guide", "guide.html"]],
};
const label = (ko, en) => `${ko} <span lang="en">${en}</span>`;

const html = (tab, sub) => `<aside class="side" aria-label="Header">
<a class="brand" href="index.html"><span class="seal" aria-hidden="true">漢</span><span><b>한자하자</b><small>Let's Learn Hanja</small></span></a>
<nav class="tabs5" aria-label="Main">
${TABS.map(([id, ko, en, href]) => `<a class="t-${id}" href="${href}"${id === tab ? ` aria-current="${sub ? "true" : "page"}"` : ""}><i aria-hidden="true"></i>${label(ko, en)}</a>`).join("\n")}
</nav>
<button class="cmdk" type="button" data-cmdk aria-label="Search roots, words and pages"><span class="t">찾기 <small lang="en">Search</small></span><kbd>Ctrl K</kbd></button>
${SUB[tab] ? `<nav class="snav" aria-label="Pages in this section">
${SUB[tab].map(([id, ko, en, href]) => `<a href="${href}" data-sec="${id}"${id === sub ? ' aria-current="page"' : ""}>${label(ko, en)}</a>`).join("\n")}
</nav>
` : ""}<div class="foot"><div id="acts"><a class="pill out" href="account.html">Sign in</a><a class="pill red" href="account.html#signup">Join free</a></div><div class="sfoot"><a href="index.html#pricing">Free to use</a> · © 한자하자</div></div>
</aside>`;

for (const [file, [tab, sub]] of Object.entries(PAGES)) {
  const url = new URL(`../public/${file}`, import.meta.url), before = fs.readFileSync(url, "utf8");
  if (!/<aside class="side"[\s\S]*?<\/aside>/.test(before)) throw new Error(`${file} has no <aside class="side">`);
  const after = before.replace(/<aside class="side"[\s\S]*?<\/aside>/, () => html(tab, sub));
  if (after !== before) { fs.writeFileSync(url, after); console.log("updated", file); }
}
