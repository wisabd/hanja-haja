// The top bar, the five tabs and each section's sub-menu, written into every page between <!-- nav --> and <!-- /nav -->.
// The pages are plain files with no build step, so the menu lives here once: change it, then run
//   node tools/write-nav.js
import fs from "node:fs";

const PAGES = {          // page: [tab, sub-menu item]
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

const html = (tab, sub) => `<!-- nav -->
<header class="gnb"><div class="gnb-in">
<a class="gnb-back" href="index.html"><i aria-hidden="true"></i><b></b></a>
<a class="brand" href="index.html"><span class="seal" aria-hidden="true">漢</span><b>한자하자</b></a>
<nav class="tabbar" aria-label="Main">
${TABS.map(([id, ko, en, href]) => `<a class="t-${id}" href="${href}"${id === tab ? (sub ? ' aria-current="true"' : ' aria-current="page"') : ""}><i aria-hidden="true"></i>${label(ko, en)}</a>`).join("\n")}
</nav>
<button class="cmdk" type="button" data-cmdk aria-label="Search roots, words and pages"><i aria-hidden="true"></i><span class="t">단어나 한자 검색 <small lang="en">Search</small></span><kbd>Ctrl K</kbd></button>
<div id="acts"></div>
</div></header>
${SUB[tab] ? `<nav class="lnb" aria-label="Section"><div class="lnb-in">
${SUB[tab].map(([id, ko, en, href]) => `<a href="${href}" data-sec="${id}"${id === sub ? ' aria-current="page"' : ""}>${label(ko, en)}</a>`).join("\n")}
</div></nav>
` : ""}<!-- /nav -->`;

for (const [file, [tab, sub]] of Object.entries(PAGES)) {
  const url = new URL(`../public/${file}`, import.meta.url), before = fs.readFileSync(url, "utf8");
  const after = before.replace(/<!-- nav -->[\s\S]*?<!-- \/nav -->/, () => html(tab, sub));
  if (!after.includes("<!-- nav -->")) throw new Error(`${file} has no <!-- nav --> marker`);
  if (after !== before) { fs.writeFileSync(url, after); console.log("updated", file); }
}
