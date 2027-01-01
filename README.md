# 한자하자 Let's Learn Hanja

A TOPIK study app that teaches Korean vocabulary through the Hanja roots words share, with four Claude-powered features: **Weekly plan**, a teaching agent that reads a learner's results, sets a goal, assigns the exercises and changes the plan from what happened; **Explain my mistake**, a retrieval-augmented explainer for wrong answers on TOPIK II questions; **Role-play**, a conversation agent that plays a Korean character while a separate critic coaches etiquette and grammar; and **Real-life scenarios**, a small multi-agent system where several characters with their own personas talk with the learner, and with each other, in a group setting such as a team dinner.

Node.js + Express, Postgres (Neon), plain JavaScript pages, Anthropic Claude API, deployed on Render.

- [Screenshots](#screenshots)
- [Architecture](#architecture)
- [Why it is built this way](#why-it-is-built-this-way)
- [Run it locally](#run-it-locally)
- [Deploy it (Render + Neon)](#deploy-it-render--neon)
- [Full guide](docs/GUIDE.md): step-by-step setup for Windows and Mac, every setting, admin commands, tables and API

---

## Screenshots

| | |
|---|---|
| ![Home page](docs/screenshots/home.webp) **Today.** Signed-in learners land on a dashboard: cards due, study streak, the root they were reading, TOPIK score and grammar learned. | ![Root page for 學](docs/screenshots/root.webp) **A root page.** Every TOPIK word that uses 學, with its Hanja, example and the other roots in it, plus a family graph. |
| ![Picture flashcard](docs/screenshots/cards.webp) **Picture flashcards** for all 4,333 words: the Hanja breakdown on the back, and Again / Hard / Good / Easy spaced review. **Active recall** adds typed practice: meaning to Korean, guessing new words from their roots, and writing a root's words from memory. | ![Grammar page](docs/screenshots/grammar.webp) **Grammar.** 324 TOPIK I and II patterns with examples; mark them as learned. |
| ![Explain my mistake](docs/screenshots/practice-explain.webp) **✦ Explain my mistake.** After a wrong answer, Claude explains it from retrieved grammar patterns and words, which link back to their pages. | ![Role-play picker](docs/screenshots/roleplay-picker.webp) **Role-play scenarios.** 25 scenes from TOPIK 2 to 4. One is free for 5 messages; the rest are premium. |
| ![Role-play chat with a Culture & Nuance Note](docs/screenshots/roleplay-chat.webp) **Role-play turn.** The character answers in Korean; the critic's **Culture & Nuance Note** says what was too direct and what a Korean would say. | ![Role-play wrap-up](docs/screenshots/roleplay-wrapup.webp) **Wrap-up.** Scores, goals met, focus points and a TOPIK "true intent" quiz. |
| ![Real-life scenarios picker](docs/screenshots/scenes-picker.webp) **Real-life scenarios.** Group scenes (team dinner, cafe with a friend's friend, group project, 추석 with a friend's family), each with 3 AI characters. | ![Group conversation at a team dinner](docs/screenshots/scenes-chat.webp) **A group round.** Two characters answer in turn; the note judges the learner's line against the person addressed (반말 to the department head). |
| ![Weekly plan](docs/screenshots/weekly-plan.webp) **Weekly plan.** One measured goal, the exercises for it, the mid-week check, and what changed from last week. | ![My skills](docs/screenshots/skills.webp) **My skills.** What the learner model knows about each word, root, pattern and politeness level, weakest first (sample data). |

The screenshots were taken from a local run against `tools/mock-claude.js`, a stand-in for the Claude API, so the AI text in them is canned sample output rather than a live model answer.

---

## Architecture

![Architecture of 한자하자: browser, Express service on Render, Neon Postgres, Claude API, Resend, Umami, and the offline content build](docs/architecture/architecture.png)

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
3. **Persona and critic run in parallel**, both with JSON-schema structured output. The persona writes the character's next line and reacts to real slips the way a person would (a pause, a cooler tone). The critic writes the Culture & Nuance Note: grammatical or not, socially appropriate or not, typed issues, a natural alternative, and a 1–5 눈치 score. The pre-check flags go to both as hints. The critic isn't called when there is nothing to judge, such as a plain 네 or 감사합니다 where it fits (`routine.js`, a short closed list; anything else goes to the critic).
4. **Level guard**: the reply is measured against the app's TOPIK word lists for the learner's level. If too much of it is above that level, the persona rewrites it once, and the rewrite is kept only if it scores at least as well.
5. **Memory and logging**: the note's issue types are saved per account, and recurring slips are fed to the critic in later sessions. Each turn's tokens, estimated cost, latency and models are logged, with the learner's 👍/👎 on the note.
6. At the end, a wrap-up call scores the scene and writes focus points and a TOPIK II "true intent" listening quiz.

**A group round in Real-life scenarios** (`POST /api/scenes/sessions/:id/turn`, `server/scenes/swarm.js`)

```
learner message ──► addressee (JS: a name/title in the text, or the "Talking to" pick, else the last speaker)
                 ──► rule pre-check against THAT person's speech level
                 ├─► coach (role-play critic, Sonnet) ─────────────────────────────┐
                 └─► director (Haiku): plan = [{speaker, intent}] × 1–3, beat, done │  in parallel
                        └─► character A (Haiku) ─► character B ─► character C ─────┤
                                                                                   ▼
                                          one learner message logged, counted once against the monthly cap
```
1. **Addressee.** Code, not a model, decides who the learner is talking to: the learner's pick in the "Talking to" row, else the earliest name or title in the message (부장님, 지수야), else whoever spoke last. Being deterministic lets the coach start at once.
2. **Pre-check and coach for that person.** The same rules and critic as 1:1 role-play, but given the addressee as the partner plus a table of how to speak to everyone present. 반말 to your friend passes; the same ending to the grandmother is flagged.
3. **Director.** One small Haiku call plans the round and writes no dialogue: who speaks (1 to 3 people, in order), each speaker's intent ("tease 민준 about singing, then ask the learner if they like 노래방"), whether to bring in the next scene beat (a toast request, a personal question, an invitation to 2차), and whether the scene is done. Code then cleans the plan (known speakers only, nobody twice in a row, at most 3).
4. **Characters.** Each speaker is its own agent: its own system prompt (persona, age, how it speaks to the learner), cached per character. They run in order, and each one gets the shared transcript including the lines just said this round, so B can answer A. They never see each other's prompts.
5. **Failure handling.** If the director fails, the addressed character answers alone. If a later character fails, the round ends with the lines already written. If the coach fails, the rule-based note is shown. Only "nobody could answer" fails the message, and a failed message isn't counted.
6. **Voices.** In the browser, each character reads its line aloud with free Web Speech text-to-speech, in a Korean voice matched to the character's gender with pitch and speed for age (`voice` in `scenarios.json`), one after another; the speaking character's avatar pulses. No audio goes through the server.
7. **Storage.** Group scenes reuse `roleplay_sessions` / `roleplay_turns` (ids start with `group-`), so the monthly allowance, 👍/👎, the owner's CSV/JSON export and `/admin/usage` work unchanged. `roleplay_turns.round` keeps the director's plan and the steps run, for later evals (e.g. does the director spread turns fairly, do characters stay in their speech level).

**The weekly teaching agent** (`server/plan/`)

```
week over ─► measure goal and tasks (SQL) ─► Claude tool loop: look up ─► set_goal ─► add tasks ─► finish_plan
                    ▲                                    │ each call checked by code; refusals go back to Claude
                    │                                    ▼
         learner studies ◄── one transaction: My words, due cards, question set, role-play focus, plan
                    └─ day 3: on track → no model call · behind → shrink or drop · done early → add
```
1. **Read.** SQL builds an overview: accuracy per question type, weak and due cards, grammar, role-play slips, and how the last plans turned out.
2. **Decide.** Claude works through a set of tools: look up unstudied words, grammar or scenarios, set one measurable goal, add tasks, finish.
3. **Check.** Code validates each call. Unknown words, answered questions or more minutes than the week has are refused with a reason, and Claude corrects itself.
4. **Act.** Nothing is written until the plan is finished. Then one transaction adds words to the learner's deck, makes cards due, sets the question group and gives the role-play character its focus.
5. **Measure and adapt.** Progress is read from the learner's real activity, never reported by the model. The result, and how much of the plan was done, shape the next week.
6. **Fall back.** If Claude fails or a learner's weekly allowance of runs is used, a rule-based planner writes the plan with the same checks.

**The learner model** (`server/skills/`, no AI)

1. **Evidence.** Each flashcard grade, typed recall, TOPIK answer and role-play message becomes rows of (skill, outcome 0 to 1, weight). A word's result passes a share on to its Hanja roots. Rows are append-only and named after the answer, so a resend never counts twice.
2. **Score.** `(good + 1) / (good + bad + 2)`, a Beta estimate whose evidence halves every 30 days. The fading doesn't depend on arrival order, so offline answers and a full rebuild give exactly the same score.
3. **Proof.** The score before each answer is saved. `/admin/usage/skills` replays all answers and reports calibration and squared error against the learner's own average, per exercise and for other half-lives.

---

## Why it is built this way

**One Express service, plain JavaScript pages, no build step.** The app is built and run by one person. A single Node process serves the pages and the API from one origin, so there is one thing to deploy, no CORS, and the session cookie never has to be readable by JavaScript. The pages started as static HTML and stayed that way: they load fast, and there is no bundler or framework upgrade to keep up with.

**Postgres for everything.** The content is relational (a word is made of several roots, and a root appears in many words), progress and logs belong to accounts, and the AI outputs fit in JSONB columns next to the rows they describe. Keeping content, accounts, progress and AI logs in one database means one backup and one connection string. Neon's free plan is enough (the data is about 15 MB) and its Singapore region is the closest to both Korea and Pakistan, where the learners are. Postgres also has pgvector, so vector search can be added without a new service ([open PR #7](#retrieval-keyword-first-measured-against-vectors)).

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

**Real-life scenarios: a director plus one agent per character.** One prompt that writes three characters at once tends to blur their voices and speech levels, and nothing records why a character spoke. Splitting the round into a planner (who speaks and why) and per-character writers keeps each persona's prompt small and stable (so it caches), makes the turn-taking a logged, inspectable decision, and lets each role use the cheapest model that does it well. Haiku 5.5 runs the director and the characters (short, frequent calls of a few hundred tokens); the coach stays on the role-play critic model, because its judgement is what the learner learns from. Characters run in sequence rather than in parallel so they can react to each other; the coach runs in parallel with the whole chain. One learner message counts as one message against the monthly allowance however many characters answer, so a group scene never costs the learner more than 1:1 role-play.

**Weekly plan: the model decides, code measures.** Choosing what a learner needs next is a judgement across many weak signals, which suits a model with tools. Whether the goal was reached is a fact, so SQL answers it. Keeping them apart means the agent can't grade its own work. The rule-based planner is both the fallback and a baseline to compare Claude's plans with, and `plan_runs` keeps every tool call for that comparison. The mid-week check calls Claude only when a learner is off track, so a steady week costs one run.

**Models.** Claude Sonnet 5.5 is the default, for Korean nuance in both the character and the critic. Each role has its own setting (`ROLEPLAY_MODEL`, `ROLEPLAY_CRITIC_MODEL`), so the character can move to Haiku 5.5 to cut cost while the critic stays on Sonnet. PR #6 adds an eval that compares rules, Haiku and Sonnet as the critic.

**Telemetry and cost guards from day one.** Each role-play turn stores tokens, estimated cost, latency, models and the learner's 👍/👎. That data shows what the app costs to run (an estimated 1–2 US cents per message on Sonnet), shows where latency goes, and becomes an evaluation set. A monthly allowance per account stops a single account from running up the API bill.

**Free, with an account.** Everything is free. An account is required so progress, answers and role-play conversations are kept per learner (for the learner, and for evals). Role-play is the only feature with a per-use cost, so each account gets 30 role-play messages per calendar month in any scenario (`ROLEPLAY_MONTHLY_MESSAGES`); the owner's accounts have no limit.

**Small, dependency-free auth.** Passwords are hashed with scrypt from Node's own `crypto`. Session tokens are random, sent in an HttpOnly cookie, and stored only as SHA-256 hashes, so a copy of the database contains no usable sessions. Sign-in and sign-up are rate-limited. The needs are small (email and password, one role), so a hosted auth service would add a vendor without adding much.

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

To use role-play without the monthly limit, put your account's email in `FREE_EMAILS` (or `ADMIN_EMAIL`).

**Before you push:** `npm run check` runs everything a pull request must pass (syntax, pages, database setup, start-up and all tests) in a database of its own. GitHub Actions runs the same command on every pull request. See [Checks before merging](docs/GUIDE.md#18-checks-before-merging).

Step-by-step instructions for installing Node and Postgres on Windows and Mac, troubleshooting, and rebuilding the content from Excel are in the [full guide](docs/GUIDE.md).

---

## Deploy it (Render + Neon)

1. **Neon**: create a project in region **AWS Asia Pacific (Singapore)** and copy its connection string (`postgresql://...?sslmode=require`). The app creates the tables itself.
2. **Render**: New → **Blueprint**, pick this repository. Render reads [`render.yaml`](render.yaml): a Node 22 web service on the Starter plan in Singapore, build `npm ci`, start `npm start`, health check `/api/health`, auto-deploy on every push.
3. Fill in the secrets Render asks for (at least `DATABASE_URL`), then wait for the log line `Let's Learn Hanja is running`.

Settings are changed later under Render → the service → **Environment**. Admin commands (reset a password, role-play usage, export role-play data) run in Render's **Shell** tab: `npm run admin -- help`.

### Environment variables

| Variable | Needed | What it does |
|---|---|---|
| `DATABASE_URL` | **yes** | Postgres connection string (Neon in production) |
| `NODE_ENV`, `TRUST_PROXY` | set by `render.yaml` | `production`, and `1` so secure cookies and client IPs work behind Render's proxy |
| `RESEND_API_KEY`, `ADMIN_EMAIL` | optional | email the owner about each new sign-up (`NOTIFY_SIGNUPS=false` stops it) |
| `MAIL_FROM` | for password reset | sender on a domain verified in Resend; with `RESEND_API_KEY` it turns on "Forgot your password?" |
| `BACKUP_BUCKET_URL`, `BACKUP_ACCESS_KEY_ID`, `BACKUP_SECRET_ACCESS_KEY`, `BACKUP_PASSPHRASE` | for backups | all four turn on the daily encrypted backup to a private Cloudflare R2 bucket, kept 14 days ([guide, section 19](docs/GUIDE.md#19-daily-backup-and-restoring-it)) |
| `ADMIN_TIMEZONE`, `APP_URL` | optional | time zone in emails, link base |
| `ANTHROPIC_API_KEY` | for AI | turns on Explain my mistake, Role-play and Claude's weekly plans |
| `CLAUDE_MODEL` | optional | default model, `claude-sonnet-5-5` |
| `ROLEPLAY_MODEL`, `ROLEPLAY_CRITIC_MODEL` | optional | character and critic models (each defaults to the one before) |
| `ROLEPLAY_MONTHLY_MESSAGES` | | free messages per account per calendar month, shared by Role-play and Real-life scenarios (default `30`; "Help me say it" counts, the wrap-up doesn't) |
| `SCENES_DIRECTOR_MODEL`, `SCENES_CHARACTER_MODEL` | optional | Real-life scenarios director and characters (default `claude-haiku-5-5`); the coach uses `ROLEPLAY_CRITIC_MODEL` |
| `SCENES_MAX_SPEAKERS` | optional | most characters who answer one learner message (1–3, default `3`) |
| `PLAN_MODEL`, `PLAN_EFFORT` | optional | weekly plan model (default `CLAUDE_MODEL`) and effort (default `medium`) |
| `PLAN_AI_RUNS_PER_WEEK`, `PLAN_SCHEDULER` | optional | Claude runs per learner in 7 days (default `4`, then the rules plan); `off` plans only when the learner opens the app |
| `FREE_EMAILS` | optional | comma-separated owner accounts with no role-play limit (the `ADMIN_EMAIL` account counts too) |
| `UMAMI_WEBSITE_ID`, `UMAMI_SCRIPT_URL` | optional | visitor analytics |

Costs: Render Starter $7 a month; Neon free plan; Claude API billed per use (each explanation is generated once and then served from the database).
