# 한자하자 Let's Learn Hanja

A TOPIK study app that teaches Korean vocabulary through the Hanja roots words share, with two Claude-powered features: **Explain my mistake**, a retrieval-augmented explainer for wrong answers on TOPIK II questions, and **Role-play**, a conversation agent that plays a Korean character while a separate critic coaches etiquette and grammar.

Node.js + Express, Postgres (Neon), plain JavaScript pages, Anthropic Claude API, deployed on Render.

- [Screenshots](#screenshots)
- [Architecture](#architecture)
- [Why it is built this way](#why-it-is-built-this-way)
- [Run it locally](#run-it-locally)
- [Deploy it (Render + Neon)](#deploy-it-render--neon)
- [Full guide](docs/GUIDE.md): step-by-step setup for Windows and Mac, every setting, payments, admin commands, tables and API

---

## Screenshots

| | |
|---|---|
| ![Home page](docs/screenshots/home.webp) **Today.** Signed-in learners land on a dashboard: cards due, study streak, the root they were reading, TOPIK score and grammar learned. | ![Root page for 學](docs/screenshots/root.webp) **A root page.** Every TOPIK word that uses 學, with its Hanja, example and the other roots in it, plus a family graph. |
| ![Picture flashcard](docs/screenshots/cards.webp) **Picture flashcards** for all 4,333 words: the Hanja breakdown on the back, and Again / Hard / Good / Easy spaced review. | ![Grammar page](docs/screenshots/grammar.webp) **Grammar.** 324 TOPIK I and II patterns with examples; mark them as learned. |
| ![Explain my mistake](docs/screenshots/practice-explain.webp) **✦ Explain my mistake.** After a wrong answer, Claude explains it from retrieved grammar patterns and words, which link back to their pages. | ![Role-play picker](docs/screenshots/roleplay-picker.webp) **Role-play scenarios.** 25 scenes from TOPIK 2 to 4. One is free for 5 messages; the rest are premium. |
| ![Role-play chat with a Culture & Nuance Note](docs/screenshots/roleplay-chat.webp) **Role-play turn.** The character answers in Korean; the critic's **Culture & Nuance Note** says what was too direct and what a Korean would say. | ![Role-play wrap-up](docs/screenshots/roleplay-wrapup.webp) **Wrap-up.** Scores, goals met, focus points and a TOPIK "true intent" quiz. |

The screenshots were taken from a local run against `tools/mock-claude.js`, a stand-in for the Claude API, so the AI text in them is canned sample output rather than a live model answer.

---

## Architecture

![Architecture of 한자하자: browser, Express service on Render, Neon Postgres, Claude API, Ko-fi, Resend, Umami, and the offline content build](docs/architecture/architecture.png)

The diagram's source is [`docs/architecture/architecture.html`](docs/architecture/architecture.html); `node docs/architecture/render.cjs` redraws the PNG.

### A request, end to end

**Explain my mistake** (`POST /api/explain`, `server/explain.js`)
1. The learner picks a wrong option. If an explanation for this question and option is already in the `explanations` table, it is returned at once.
2. Otherwise the server retrieves context from Postgres: grammar patterns whose surface forms (including conjugated forms) appear in the question or options, TOPIK words that appear in it, and one or two past questions of the same type with their answers.
3. One Claude call gets the question, the official answer, the learner's choice, the retrieved material and the question's picture, and returns a short explanation.
4. The explanation is saved, so the same question and option are never paid for twice. Two learners asking at the same moment share one call.

**A role-play turn** (`POST /api/roleplay/sessions/:id/turn`, `server/roleplay/agent.js`)
1. Access and budget check: the learner's free or paid messages, plus daily and monthly caps.
2. **Rule pre-check** (`korean.js`, no model): flags likely slips such as 당신 or 너 to a superior, 반말 endings where 해요체 is required, a missing -(으)시- for an honoured subject, or a scene's forbidden phrases.
3. **Persona and critic run in parallel**, both with JSON-schema structured output. The persona writes the character's next line and reacts to real slips the way a person would (a pause, a cooler tone). The critic writes the Culture & Nuance Note: grammatical or not, socially appropriate or not, typed issues, a natural alternative, and a 1–5 눈치 score. The pre-check flags go to both as hints.
4. **Level guard**: the reply is measured against the app's TOPIK word lists for the learner's level. If too much of it is above that level, the persona rewrites it once, and the rewrite is kept only if it scores at least as well.
5. **Memory and logging**: the note's issue types are saved per account, and recurring slips are fed to the critic in later sessions. Each turn's tokens, estimated cost, latency and models are logged, with the learner's 👍/👎 on the note.
6. At the end, a wrap-up call scores the scene and writes focus points and a TOPIK II "true intent" listening quiz.

---

## Why it is built this way

**One Express service, plain JavaScript pages, no build step.** The app is built and run by one person. A single Node process serves the pages and the API from one origin, so there is one thing to deploy, no CORS, and the session cookie never has to be readable by JavaScript. The pages started as static HTML and stayed that way: they load fast, and there is no bundler or framework upgrade to keep up with.

**Postgres for everything.** The content is relational (a word is made of several roots, and a root appears in many words), payments need transactions, and the AI outputs fit in JSONB columns next to the rows they describe. Keeping content, accounts, progress and AI logs in one database means one backup and one connection string. Neon's free plan is enough (the data is about 15 MB) and its Singapore region is the closest to both Korea and Pakistan, where the learners are. Postgres also has pgvector, so vector search can be added without a new service ([open PR #7](#retrieval-keyword-first-measured-against-vectors)).

**Content is built offline from Excel and committed as JSON.** The word lists, picture sheets and grammar are edited by a person in Excel. `tools/build_seed.py` turns them into `seed/*.json` once, so the web server never needs Python. On start, `db/prepare.js` applies the schema and reloads content only when the hash of `seed/` changes, so every deploy is safe to repeat and never touches learner data. Content API responses are built once and kept in memory, because they only change on a reseed.

**Explain my mistake is RAG grounded in the app's own lists.** Retrieving from the app's grammar and word tables (rather than letting the model answer from memory) keeps explanations tied to patterns the learner can open, and lets the page link each one back to its card. The answer space is finite (each question has three wrong options), so caching by question and option bounds the cost: every explanation is generated once.

<a id="retrieval-keyword-first-measured-against-vectors"></a>
**Retrieval: keyword first, measured against vectors.** The query is a closed set (an exam question and its four options), and TOPIK grammar patterns have exact surface forms such as -는 바람에, so matching their forms is precise and needs no extra infrastructure. That choice was then tested: on 180 labelled exam queries, Recall@5 was 0.76 for keyword, 0.60 for vector search alone and 0.82 for a hybrid of the two. The hybrid version with pgvector is in open PR #7; its embeddings are precomputed offline so the small Render instance never loads the model. `main` still uses keyword retrieval.

**The role-play agent is an orchestrator in plain code, not a framework.** Each step (pre-check, persona, critic, level guard, memory) is an ordinary function, so it is easy to read, test with a mock, and log step by step. A framework such as LangGraph would have meant a second, Python, service for a flow that is a fixed sequence.

**A deterministic pre-check before the models.** Rules cost nothing and run instantly. They catch the high-precision etiquette slips, give both models a hint about what to react to, and give the learner a rule-based note if the critic call fails. The critic has the final word, because rules alone miss context (the critic eval on PR #6 measured the rules at 57% recall).

**Separate persona and critic, in parallel.** Staying in character and judging the learner are different jobs: one prompt that does both tends to break character or soften the feedback. Running the two calls at the same time keeps the learner's wait close to the slower of the two, not their sum.

**Structured JSON output.** Both calls return JSON that matches a schema, so the page renders fields (issues, natural alternative, score) without parsing prose, and the issue types can be counted for the learner's recurring slips and for evaluation.

**A level guard with one rewrite.** Whether the character's line is too hard is measured, not asked: the reply is checked against the TOPIK word lists. A reflection step runs only when that check fails, at most once, so it adds cost and latency only when it is needed.

**One Claude client for the whole app** (`server/claude.js`). Model choice, prompt caching of the long system prompts (they repeat every turn), the server-side fallback and error handling live in one place. API errors become one sentence the owner can act on (no key, no credit, rate limit). Setting `ANTHROPIC_BASE_URL` points the app at `tools/mock-claude.js`, so everything can be run and tested without a key or credit.

**Models.** Claude Sonnet 5.5 is the default, for Korean nuance in both the character and the critic. Each role has its own setting (`ROLEPLAY_MODEL`, `ROLEPLAY_CRITIC_MODEL`), so the character can move to Haiku 5.5 to cut cost while the critic stays on Sonnet. PR #6 adds an eval that compares rules, Haiku and Sonnet as the critic.

**Telemetry and cost guards from day one.** Each role-play turn stores tokens, estimated cost, latency, models and the learner's 👍/👎. That data sets the price (an estimated 1–2 US cents per message on Sonnet against $3 for 100 messages), shows where latency goes, and becomes an evaluation set. Daily and monthly caps per account stop a single account from running up the API bill.

**Role-play is premium.** It is the only feature with a per-use cost, so with `ROLEPLAY_BETA=off` one scenario is free for 5 messages and the rest are sold in packs of 100 messages for $3. The rest of the app needs only an account and the one-time access payment.

**Small, dependency-free auth.** Passwords are hashed with scrypt from Node's own `crypto`. Session tokens are random, sent in an HttpOnly cookie, and stored only as SHA-256 hashes, so a copy of the database contains no usable sessions. Sign-in and sign-up are rate-limited. The needs are small (email and password, one role), so a hosted auth service would add a vendor without adding much.

**Payments that work without a registered business.** Korean payment gateways require a business registration. Ko-fi takes cards and PayPal and confirms each payment by webhook, verified with a token and matched to the account by a code in the payment message. Toss (Korea) and Raast (Pakistan) transfers are claimed by the learner and approved by the owner, using single-use links in an email sent through Resend's HTTPS API (no SMTP server to run).

**Privacy-friendly analytics, off by default.** Umami counts visits without cookies. The server adds its script to pages only when `UMAMI_*` is set, so the pages themselves don't change.

**Hosting.** Render Starter ($7 a month) never sleeps, unlike the free plan, and runs in Singapore next to the database. `render.yaml` describes the service as code; secrets are marked `sync: false`, so they are typed into Render and never committed. `/api/health` checks the database, so Render only switches to a new deploy that can reach it.

---

## Run it locally

You need **Node.js 22** and **Postgres 13 or newer**. (Python is only needed to rebuild the content from the Excel files.)

```bash
git clone https://github.com/wisabd/hanja-haja.git
cd hanja-haja
npm install
createdb hanja_roots                 # or create it in pgAdmin
cp .env.example .env                 # Windows: copy .env.example .env
```

Edit `.env`:

```ini
DATABASE_URL=postgres://postgres:YOUR_PASSWORD@localhost:5432/hanja_roots
REQUIRE_PAYMENT=false                # sign-in only, no payment step, for local use
```

Start it:

```bash
npm start
```

`npm start` creates the tables, loads the content on the first run, and serves the app at <http://localhost:3000>. Sign up with any email and password. `http://localhost:3000/api/health` returns `{"ok":true}` when the database is reachable.

**AI features with a real key:** add `ANTHROPIC_API_KEY=sk-ant-...` to `.env` (a key from <https://platform.claude.com>, with API credit) and restart.

**AI features without a key:** run the mock API in a second terminal, then start the app pointed at it:

```bash
node tools/mock-claude.js            # listens on http://localhost:4010
```

```ini
ANTHROPIC_BASE_URL=http://localhost:4010
ANTHROPIC_API_KEY=mock
```

To use every role-play scenario without limits, put your account's email in `FREE_EMAILS`.

Step-by-step instructions for installing Node and Postgres on Windows and Mac, troubleshooting, and rebuilding the content from Excel are in the [full guide](docs/GUIDE.md).

---

## Deploy it (Render + Neon)

1. **Neon**: create a project in region **AWS Asia Pacific (Singapore)** and copy its connection string (`postgresql://...?sslmode=require`). The app creates the tables itself.
2. **Render**: New → **Blueprint**, pick this repository. Render reads [`render.yaml`](render.yaml): a Node 22 web service on the Starter plan in Singapore, build `npm ci`, start `npm start`, health check `/api/health`, auto-deploy on every push.
3. Fill in the secrets Render asks for (at least `DATABASE_URL`), wait for the log line `Let's Learn Hanja is running`, then point the Ko-fi webhook at `https://<your-app>.onrender.com/api/kofi/webhook`.

Settings are changed later under Render → the service → **Environment**. Admin commands (grant access, approve transfers, reset a password, export role-play data) run in Render's **Shell** tab: `npm run admin -- help`.

### Environment variables

| Variable | Needed | What it does |
|---|---|---|
| `DATABASE_URL` | **yes** | Postgres connection string (Neon in production) |
| `NODE_ENV`, `TRUST_PROXY` | set by `render.yaml` | `production`, and `1` so secure cookies and client IPs work behind Render's proxy |
| `REQUIRE_PAYMENT` | | `true` (default): the app opens after the one-time payment. `false`: an account is enough |
| `PAYMENT_AMOUNT`, `PAYMENT_CURRENCY` | | smallest Ko-fi payment that unlocks an account (default `1.00` `USD`) |
| `KOFI_PAGE_URL`, `KOFI_VERIFICATION_TOKEN` | for Ko-fi | your Ko-fi page, and the token that verifies its webhook |
| `TOSS_ID_URL`, `TOSS_AMOUNT_KRW` | optional | Toss transfer option for learners in Korea (hidden while empty) |
| `RAAST_ID`, `RAAST_NAME`, `RAAST_AMOUNT_PKR` | optional | Raast transfer option for learners in Pakistan (hidden while empty) |
| `RESEND_API_KEY`, `ADMIN_EMAIL` | optional | email the owner each transfer claim and pack request, with Approve / Reject links |
| `ADMIN_TIMEZONE`, `APP_URL`, `MAIL_FROM`, `NOTIFY_KOFI` | optional | time zone in emails, link base (Render fills it), sender, `false` = no Ko-fi FYI email |
| `ANTHROPIC_API_KEY` | for AI | turns on Explain my mistake and Role-play |
| `CLAUDE_MODEL` | optional | default model, `claude-sonnet-5-5` |
| `ROLEPLAY_MODEL`, `ROLEPLAY_CRITIC_MODEL` | optional | character and critic models (each defaults to the one before) |
| `ROLEPLAY_BETA` | | `off` (production): premium role-play. `on`: free beta, every scenario open |
| `ROLEPLAY_FREE_MESSAGES`, `ROLEPLAY_FREE_SCENARIO` | | free messages per account (`5`) in the free scenario (`kiip-bank-account`) |
| `ROLEPLAY_PACK_MESSAGES`, `ROLEPLAY_PACK_USD`, `ROLEPLAY_PACK_KRW`, `ROLEPLAY_PACK_PKR` | | the message pack: 100 messages for $3 / ₩4,000 / Rs 850 |
| `ROLEPLAY_DAILY_TURNS`, `ROLEPLAY_MONTHLY_TURNS` | | per-account cost caps (40 a day, 400 a month) |
| `FREE_EMAILS` | optional | comma-separated owner accounts that skip the payment and all limits |
| `UMAMI_WEBSITE_ID`, `UMAMI_SCRIPT_URL` | optional | visitor analytics |

Costs: Render Starter $7 a month; Neon free plan; Claude API billed per use (each explanation is generated once and then served from the database).
