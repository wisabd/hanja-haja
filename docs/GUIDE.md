# 한자하자 Let's Learn Hanja: the full guide

This is the detailed manual: step-by-step install for Windows and Mac, every feature's settings, payments, admin commands, the database tables and the API. The short version (how to run it, screenshots and the architecture) is the [README](../README.md).

TOPIK vocabulary by Hanja root, TOPIK I and II grammar, and TOPIK II past-paper practice, in one app backed by Postgres.

| Page | What it shows | Where its data comes from |
|---|---|---|
| `http://localhost:3000/` | Home page, live counts, most-used roots | `/api/stats`, `/api/grammar` |
| `http://localhost:3000/roots.html` | Browse roots, root and word pages, search, flashcards | `/api/roots`, `/api/cards`, `/api/hanja-index` |
| `http://localhost:3000/roots.html#/recall` | Active recall: write the Korean from its meaning, guess new words from their roots, write a root's words from memory | same, plus `/api/learners/:id/recall` |
| `http://localhost:3000/grammar.html` | 324 grammar patterns, mark as learned | `/api/grammar` |
| `http://localhost:3000/practice.html` | 832 official TOPIK II questions (35th–96th tests) plus 832 questions in 8 practice sets written for this app, with "Explain my mistake" | `/api/questions`, `/api/explain` |

---

## Contents

1. [What you need](#1-what-you-need)
2. [Install Node.js](#2-install-nodejs)
3. [Install Postgres](#3-install-postgres)
4. [Create the database](#4-create-the-database)
5. [Unzip the project and open a terminal in it](#5-unzip-the-project-and-open-a-terminal-in-it)
6. [Tell the app where your database is (.env)](#6-tell-the-app-where-your-database-is-env)
7. [Install the app's packages](#7-install-the-apps-packages)
8. [Create the tables and load the content](#8-create-the-tables-and-load-the-content)
9. [Start the app](#9-start-the-app)
9b. [Turn on "Explain my mistake" (optional)](#9b-turn-on-explain-my-mistake-optional)
9c. [Practice sets (new questions in the TOPIK II format)](#9c-practice-sets-new-questions-in-the-topik-ii-format)
9d. [See who visits the app with Umami (optional)](#9d-see-who-visits-the-app-with-umami-optional)
9e. [Accounts and the $1 payment (Ko-fi, Toss, Raast)](#9e-accounts-and-the-1-payment-ko-fi-toss-raast)
9f. [Email me to approve Toss / Raast payments (optional)](#9f-email-me-to-approve-toss--raast-payments-optional)
9f2. [Password reset by email, and account deletion](#9f2-password-reset-by-email-and-account-deletion)
9f3. [Privacy page and the research question](#9f3-privacy-page-and-the-research-question)
9g. [Role-play conversations with an etiquette coach](#9g-role-play-conversations-with-an-etiquette-coach)
9g2. [Real-life scenarios: group conversations](#9g2-real-life-scenarios-group-conversations)
9h. [Logs: sign-up emails, chat and activity logs, usage dashboard](#9h-logs-sign-up-emails-chat-and-activity-logs-usage-dashboard)
9i. [Weekly plan: a teaching agent](#9i-weekly-plan-a-teaching-agent)
9j. [My skills: the learner model](#9j-my-skills-the-learner-model)
9k. [Read anything in Korean](#9k-read-anything-in-korean)
9l. [Beginner path: first lessons](#9l-beginner-path-first-lessons)
10. [Every day after that](#10-every-day-after-that)
11. [All the scripts](#11-all-the-scripts)
12. [Changing the content (Excel → database)](#12-changing-the-content-excel--database)
13. [Troubleshooting](#13-troubleshooting)
14. [Project layout](#14-project-layout)
15. [Database tables](#15-database-tables)
16. [API reference](#16-api-reference)
17. [Put the app online (Render + Neon)](#17-put-the-app-online-render--neon)
18. [Checks before merging](#18-checks-before-merging)
19. [Daily backup, and restoring it](#19-daily-backup-and-restoring-it)

---

## 1. What you need

| Tool | Version | Needed for |
|---|---|---|
| Node.js | 18 or newer (20 or 22 LTS recommended) | running the app and the database scripts |
| PostgreSQL | 13 or newer (16 or 17 recommended) | the database |
| Python 3 + `openpyxl` | any recent Python 3 | **only** if you change the Excel files and want to rebuild the content (step 12) |

You do **not** need Python to run the app: the content is already converted and included in the `seed/` folder.

---

## 2. Install Node.js

**Windows and Mac:** download the **LTS** installer from <https://nodejs.org> and run it with the default options.

Check it worked. Open a **new** terminal (Windows: *PowerShell*; Mac: *Terminal*) and run:

```bash
node -v
npm -v
```

Both should print a version number, for example `v22.11.0` and `10.9.0`.

---

## 3. Install Postgres

### Windows

1. Download the installer from <https://www.postgresql.org/download/windows/> (the "EDB" installer).
2. Run it. Keep the defaults: port **5432**, superuser **postgres**.
3. **Write down the password you choose for the `postgres` user.** You will need it in step 6.
4. You can skip "Stack Builder" at the end.
5. Postgres now runs in the background as a Windows service and starts with Windows.

To use the `psql` command in PowerShell, add Postgres to your PATH (replace `16` with your version):

```powershell
setx PATH "$env:PATH;C:\Program Files\PostgreSQL\16\bin"
```

Close PowerShell and open a new one, then check: `psql --version`.

(If you'd rather not touch PATH, use **pgAdmin**, which the installer also adds, or open **SQL Shell (psql)** from the Start menu.)

### Mac

Pick **one**:

- **Postgres.app** (easiest): download from <https://postgresapp.com>, drag it to Applications, open it and click **Initialize**. Then add its tools to your PATH:
  ```bash
  sudo mkdir -p /etc/paths.d && echo /Applications/Postgres.app/Contents/Versions/latest/bin | sudo tee /etc/paths.d/postgresapp
  ```
  Close Terminal and open a new one. Postgres.app's user is your Mac username, with **no password**.
- **Homebrew:**
  ```bash
  brew install postgresql@16
  brew services start postgresql@16
  ```
  Homebrew's user is also your Mac username, with **no password**.

Check: `psql --version`.

---

## 4. Create the database

Run this **once**, in any folder.

**Windows (PowerShell):**

```powershell
psql -U postgres -c "CREATE DATABASE hanja_roots"
```

It asks for the `postgres` password from step 3.

**Mac:**

```bash
createdb hanja_roots
```

You should see `CREATE DATABASE` (Windows) or nothing at all (Mac); both mean it worked. If it says the database `already exists`, that's fine too.

*No command line?* In **pgAdmin**: right-click **Databases → Create → Database…**, name it `hanja_roots`, and click **Save**.

---

## 5. Unzip the project and open a terminal in it

1. Unzip `hanja-roots-app.zip` somewhere easy, for example:
   - Windows: `C:\Users\<you>\Documents\hanja-roots-app`
   - Mac: `~/Documents/hanja-roots-app`
2. Open a terminal **inside that folder**:
   - Windows: open the folder in File Explorer, click the address bar, type `powershell` and press Enter. Or open PowerShell and run `cd "C:\Users\<you>\Documents\hanja-roots-app"`.
   - Mac: open Terminal and run `cd ~/Documents/hanja-roots-app`. Or right-click the folder in Finder → **New Terminal at Folder**.
3. Check you're in the right place. Run `dir` (Windows) or `ls` (Mac): you should see `package.json`, `README.md`, `db`, `docs`, `public`, `seed`, `server` and `tools`.

> **Every command from here on runs in this folder** (the one that has `package.json` in it). If you run them anywhere else, npm will say it can't find `package.json`, or the app won't find your `.env` file.

---

## 6. Tell the app where your database is (.env)

The app reads its settings from a file named `.env` in the project folder. Make one from the example:

```bash
# Windows (PowerShell)
copy .env.example .env

# Mac
cp .env.example .env
```

Open `.env` in any text editor (Notepad, TextEdit, VS Code) and set `DATABASE_URL`:

```
DATABASE_URL=postgres://USER:PASSWORD@localhost:5432/hanja_roots
PORT=3000
```

| Your setup | What to write |
|---|---|
| Windows installer | `postgres://postgres:YOUR_PASSWORD@localhost:5432/hanja_roots` |
| Mac, Postgres.app or Homebrew | `postgres://YOUR_MAC_USERNAME@localhost:5432/hanja_roots` (no password; run `whoami` to see your username) |

If your password has special characters such as `@`, `#`, `/` or `:`, replace them: `@` → `%40`, `#` → `%23`, `/` → `%2F`, `:` → `%3A`.

`PORT` is the port the website runs on. Change it only if 3000 is already in use.

---

## 7. Install the app's packages

In the project folder:

```bash
npm install
```

This downloads Express (the web server), pg (the Postgres driver), dotenv (reads `.env`) and the Anthropic SDK (for "Explain my mistake") into a `node_modules` folder. It takes under a minute. You only do it once, or again if `package.json` changes.

---

## 8. Create the tables and load the content

In the project folder:

```bash
npm run db:setup
```

This does two things, in order:

1. **`db:schema`** runs `db/schema.sql` and creates all the tables. It prints `Schema is up to date.`
2. **`db:seed`** loads everything in `seed/` into those tables. It prints:

```
Seeded: { roots: 1239, words: 4333, picture_cards: 4333, grammar: 324, questions: 832, practice_questions: 832 }
```

If you see those numbers, the database is ready. If you see an error, check [Troubleshooting](#13-troubleshooting).

---

## 9. Start the app

In the project folder:

```bash
npm start
```

You'll see:

```
Let's Learn Hanja is running at http://localhost:3000
```

Open <http://localhost:3000> in your browser. Leave the terminal open while you use the app; it is the server.

To check the server can reach the database, open <http://localhost:3000/api/health>. It should show `{"ok":true}`.

To stop the app, click in the terminal and press **Ctrl + C**.

---

## 9b. Turn on "Explain my mistake" (optional)

On the practice page, when you pick a wrong answer, an **✦ Explain my mistake** button appears. Clicking it:

1. finds the grammar patterns and TOPIK words from this app's own lists that appear in the question and its options, plus 1–2 similar past questions of the same type (all from Postgres, no extra database needed);
2. sends the question, the official answer, your choice, that material and the question's picture (if it has one) to Claude;
3. shows a short explanation of why your answer is wrong, with links to the grammar cards and words it used;
4. saves the explanation in the `explanations` table, so the same question + wrong option is never paid for twice.

Everything else in the app works without this. Until it's set up, the button just says explanations are switched off.

**Set it up:**

1. Create a Claude Console account at <https://platform.claude.com> (separate from claude.ai), add billing, and create an API key under **API keys**. It starts with `sk-ant-`.
2. Open `.env` in the project folder and add the key on its own line:
   ```
   ANTHROPIC_API_KEY=sk-ant-...your key...
   ```
   Keep this key secret: it stays on the server and is never sent to the browser. Don't share `.env` or commit it to git (`.gitignore` already leaves it out).
3. If your tables were created before this feature, run `npm run db:schema` in the project folder once. It adds the `explanations` table and changes nothing else.
4. Restart the app (Ctrl + C, then `npm start`).

(Instead of a key in `.env` you can also sign in once with the Anthropic CLI, `ant auth login`; the server picks that up automatically.)

**Model and cost.** It uses Claude Sonnet 5.5 (`claude-sonnet-5-5`). To use a different model, add `CLAUDE_MODEL=<model id>` to `.env`, for example `CLAUDE_MODEL=claude-opus-5-5`. Each new explanation is a single request of roughly 2,000–4,000 tokens, which is roughly one or two US cents on Sonnet 5.5 at the current $2/$10 per million input/output tokens (an estimate; check your usage in the Console). Repeats come from the database for free.

**Re-generate explanations** (for example after changing the prompt in `server/explain.js`): delete the saved ones in `psql`: `DELETE FROM explanations;` (or `... WHERE question_id = '96R3'`).

| Message on the practice page | Meaning |
|---|---|
| "Explanations are switched off on this server" | No `ANTHROPIC_API_KEY` in `.env`, the key is wrong, or the server wasn't restarted after adding it |
| "The explanation could not be generated right now" | Network problem, rate limit or Claude was unavailable. Click **Try again**; the terminal running `npm start` shows the details |

---

## 9c. Practice sets (new questions in the TOPIK II format)

Besides the official past papers, the practice page has **8 practice sets (832 questions)**: new questions written for this app that follow the TOPIK II paper question for question (50 listening, 50 reading, 4 writing per set, same question types and order). They are **not official TOPIK questions** and are labelled that way on every question.

- Switch between them with **Past papers 기출 / Practice sets 모의** at the top of the practice page.
- **Listening** questions come with their script. **▶ Listen** reads it aloud with your device's Korean voice (two voices when your device has a male and a female Korean voice). **Show script** shows the text; it also appears once you answer. For a better voice, install a Korean voice in Windows (Settings → Time & language → Speech) or macOS (System Settings → Accessibility → Spoken Content).
- Picture questions 1–2 describe the four pictures in words; graph questions (listening 3, reading 10, writing 53) have drawn charts.
- After you answer, a short **"Why ① is right"** note explains the key. Writing questions 51–52 list several accepted answers, and 53–54 have model answers.
- Direct links work too: `practice.html?src=practice&s=L&ex=901&q=P1L3` (practice set 1, listening question 3).

They are stored in `seed/practice_questions.json` and loaded into `exam_questions` with `source = 'practice'`, `exam_no` 901 to 908 and ids like `P1L1`, `P1R10`, `P1W53`. Their chart pictures are SVG files in `public/assets/questions/practice/`. If you are upgrading from an earlier version, run `npm run db:setup` once: it adds the new columns and loads the sets, and keeps everyone's answers.

---

## 9d. See who visits the app with Umami (optional)

[Umami](https://umami.is) is a simple, privacy-friendly visitor counter. Once it's on, its dashboard shows **visitors, page views, which pages they open, countries, devices and browsers, and where they came from** (Google, Instagram, a link a friend shared, and so on). It uses no cookies and doesn't see learners' answers or progress.

The app adds Umami's script to every page by itself (home, roots, words, grammar, practice). You only put two values in `.env`. If they are empty, nothing is added and nothing extra loads.

Pick **one** of the two ways below. **Option A is the easiest.**

### Option A: Umami Cloud (free, nothing to install)

1. Go to <https://cloud.umami.is> and sign up. The **Hobby** plan is free (it keeps 6 months of data).
2. Click **Add website**. Name: `한자하자`. Domain: the web address the app will have (for now you can type `localhost`).
3. Open the website's **Edit** (or **Settings**) page and copy its **Website ID**, a long code like `4f9a1c2e-....`.
4. Open `.env` in the project folder and add:
   ```
   UMAMI_WEBSITE_ID=paste-your-website-id-here
   UMAMI_SCRIPT_URL=https://cloud.umami.is/script.js
   ```
5. Restart the app (Ctrl + C, then `npm start`). The terminal now says **Visitor analytics: on (Umami)**.
6. Open the app in your browser and click a few pages. Within a minute they show up on your Umami dashboard.

### Option B: Run Umami yourself, on the Postgres you already have

Only choose this if you'd rather keep the data on your own computer or server. You need **Node.js 20 or newer** (`node -v` to check) and **Git** (<https://git-scm.com>).

1. Make an empty database for Umami (keep it separate from the app's database):
   ```bash
   psql -U postgres -c "CREATE DATABASE umami;"
   ```
2. In a terminal, in a folder **outside** this project, download and install Umami:
   ```bash
   npm install -g pnpm
   git clone https://github.com/umami-software/umami.git
   cd umami
   pnpm install
   ```
3. In that `umami` folder, create a file named `.env` with these lines (use your Postgres password, and any long random text as the secret):
   ```
   DATABASE_URL=postgresql://postgres:YOUR_PASSWORD@localhost:5432/umami
   APP_SECRET=type-any-long-random-text-here
   PORT=3001
   ```
   `PORT=3001` keeps it from clashing with this app, which uses 3000.
4. Build it once (this also creates its tables and an admin account), then start it:
   ```bash
   pnpm build
   pnpm run start:env
   ```
5. Open <http://localhost:3001>, sign in with **admin** / **umami**, and set a new password when it asks.
6. Click **Add website**, then copy its **Website ID** as in Option A, step 3.
7. In **this app's** `.env`, add:
   ```
   UMAMI_WEBSITE_ID=paste-your-website-id-here
   UMAMI_SCRIPT_URL=http://localhost:3001/script.js
   ```
   When you put the app online later, Umami must be online too; use its public address here instead, for example `https://stats.your-domain.com/script.js`.
8. Restart the app. Umami has to be running (step 4, `pnpm run start:env` in the `umami` folder) whenever you want visits counted.

### Good to know

- **Only count real visitors.** While you test on your own computer, your clicks are counted too. Once the app is online, add its address to `.env` so local visits are ignored:
  ```
  UMAMI_DOMAINS=your-domain.com,www.your-domain.com
  ```
- **Roots and word pages** (`roots.html#/r/…`, `#/w/…`) each count as a page view, so you can see which roots people open.
- **Turn it off:** empty both `UMAMI_` lines in `.env` and restart.
- **Ad blockers** stop some visits from being counted, so the real number of visitors is a little higher than Umami shows.

---

## 9e. Accounts and the $1 payment (Ko-fi, Toss, Raast)

> **Retired (December 2026).** The app is now free: an account is all it takes, and every payment route, page and setting below was removed from the code. This section is kept only as a record of how the paid version worked.

Learners create an account (email + password) and pay **$1 once**: through Ko-fi (card or PayPal, unlocks automatically), or, if you turn them on, by sending ₩1,500 with Toss (for people in Korea) or Rs 300 by Raast (for people in Pakistan), both confirmed by you. Until the payment is confirmed, every page except the home page and `account.html` sends them to `account.html`, and the API answers `401` (not signed in) or `402` (not paid yet).

How it stays safe:

- **Passwords** are stored as scrypt hashes, never as text. Sign-in is limited to 10 tries per 15 minutes per email.
- **Sessions** are a random token in an HttpOnly, SameSite=Lax cookie (Secure when `NODE_ENV=production` or behind HTTPS with `TRUST_PROXY=1`). The database keeps only a SHA-256 of the token. Signing out deletes it; changing a password signs out other devices.
- **Money** never touches the app. Learners pay on your Ko-fi page with a card or PayPal; Ko-fi then tells the app about the payment through a webhook, checked against your secret verification token. No bank details live in the app or in `.env`.

### How a payment unlocks an account

1. After signing up, the learner sees a code like `HH-7KQ2M9`.
2. They pay $1 on your Ko-fi page and paste the code into the Ko-fi message box (they can make the message private).
3. Ko-fi calls `https://YOUR-SITE/api/kofi/webhook`. The app finds the account by that code, or by the payer's email if it matches the account email, and opens the app. The learner's page unlocks by itself within a few seconds.
4. Paid without the code and with another email? The learner pastes the Ko-fi transaction ID from their receipt under "Paid without the code?". Or you link it yourself (below).

Payments below `PAYMENT_AMOUNT` or in another currency are saved but don't unlock anything.

### Set it up

1. **Ko-fi account:** sign up at <https://ko-fi.com>. Under **Settings → Payments**, connect **PayPal**. Ko-fi sends money to your PayPal; from PayPal you withdraw to your Woori Bank account in won (PayPal Korea: minimum $10, 3 to 5 business days, no withdrawal fee from ₩150,000). Enter your bank details in PayPal only, never in the app.
2. **Price:** set the price of one "coffee" (or a donation) to $1 on your Ko-fi page if Ko-fi lets you. If supporters can choose any amount, the app still only accepts $1 or more.
3. **Webhook:** open Ko-fi's **Webhooks** page (from your Ko-fi settings, under API/Webhooks; at the time of writing `https://ko-fi.com/manage/webhooks`). Set the webhook URL to `https://YOUR-SITE/api/kofi/webhook` and copy the **Verification Token** (shown on the same page, sometimes under *Advanced*).
4. **.env:**
   ```
   REQUIRE_PAYMENT=true
   KOFI_PAGE_URL=https://ko-fi.com/yourname
   KOFI_VERIFICATION_TOKEN=paste-the-token-here
   PAYMENT_AMOUNT=1.00
   PAYMENT_CURRENCY=USD
   TRUST_PROXY=1            # only when hosted behind HTTPS (Render, Railway, nginx)
   ```
5. `npm run db:schema` (adds the `users`, `sessions` and `payments` tables), then restart with `npm start`.
6. On Ko-fi, press **Send Single Donation Test**. The server prints `Ko-fi Donation …: saved, not matched to an account yet`. `npm run admin -- unmatched` lists it.

**The webhook needs a public HTTPS address.** Ko-fi can't reach `localhost`, so automatic unlocking works once the app is hosted (Render, Railway, a VPS). GitHub Pages can't run it: accounts and payments need this Node server and Postgres. While you test on your own computer, either set `REQUIRE_PAYMENT=false` (sign-in still needed, no payment) or open accounts by hand with `npm run admin -- grant`.

### Optional: Toss for learners in Korea

Many people in Korea don't use PayPal, and Korean cards often fail on overseas payments. Toss transfers are free and go straight to your Woori account. Your account number stays hidden from the sender.

It stays **off** (the pay page shows Ko-fi only) until you set `TOSS_ID_URL`. You need the Toss app with a Korean phone number and your Woori account connected.

1. In the Toss app, create your Toss ID (전체 → 토스 아이디). Your link looks like `https://toss.me/yourid`.
2. In `.env`:
   ```
   TOSS_ID_URL=https://toss.me/yourid
   TOSS_AMOUNT_KRW=1500
   ```
3. Restart. The pay page now has a **Toss 토스 (Korea)** tab.

How it works: the learner opens your Toss link, sends ₩1,500 and types their `HH-` code as the sender name (보내는 분), then presses **I've sent it**. The server prints a line, and `npm run admin -- pending` lists everyone waiting. Check the transfer in your Toss or Woori app, then run `npm run admin -- approve their@email.com` (or `reject`). Their page unlocks within a few seconds.

Toss can't notify the app by itself, so this step is always done by hand. Fully automatic Korean checkouts (Toss Payments, KakaoPay, PortOne) need a Korean business registration and an online-sales report (통신판매업 신고).

### Optional: Raast for learners in Pakistan

Raast is the State Bank of Pakistan's free instant transfer system. Learners can pay from any Pakistani bank app, JazzCash or Easypaisa, which suits people who have no card for overseas payments.

It stays **off** until you set both `RAAST_ID` and `RAAST_NAME`.

1. In your bank, JazzCash or Easypaisa app, register a Raast ID (usually your mobile number) linked to the account you want paid into. An IBAN also works as the ID.
2. In `.env` (or Render → Environment):
   ```
   RAAST_ID=03001234567
   RAAST_NAME=Your Name As The Bank Shows It
   RAAST_AMOUNT_PKR=300
   ```
3. Restart. The pay page now has a **Raast (Pakistan)** tab showing the ID, the account name and the amount.

How it works: the learner sends the amount to your Raast ID, types their `HH-` code in the note/remarks box, optionally types the name on their own account, and presses **I've sent it**. Some apps don't pass the note on, so `npm run admin -- pending` lists the code and the sender name side by side. Check the transfer in your bank app, then run `npm run admin -- approve their@email.com` (or `reject`). Set `RAAST_AMOUNT_PKR` to about $1 in rupees, and raise it if the rupee falls.

The Raast ID and account name are shown to every signed-in learner who hasn't paid yet, so use an ID you're happy to share (a mobile number is the usual choice).

### Admin commands

Run on the server, in the project folder:

```bash
npm run admin -- grant someone@example.com        # open the app for this account (e.g. paid another way, or yourself)
npm run admin -- revoke someone@example.com       # close it again (e.g. after a refund)
npm run admin -- password someone@example.com     # forgotten password: prints a temporary one
npm run admin -- unmatched                        # Ko-fi payments not linked to an account yet
npm run admin -- link <transaction_id> someone@example.com   # link one of those to an account
npm run admin -- pending                          # Toss/Raast transfers learners say they sent
npm run admin -- approve someone@example.com      # you found their Toss/Raast transfer: open the app
npm run admin -- reject someone@example.com       # no transfer arrived: they're asked to check and resend
```

Learners reset a forgotten password themselves once email to learners is set up (section 9f2). Until then, use the `password` command above and give them the temporary password.

### Costs

On Ko-fi Free, Ko-fi takes 0% of one-off donations; PayPal still charges its usual fee (about 3% + 30¢, more for cross-border payments). On a $1 payment that leaves roughly 60–67¢. Check Ko-fi's and PayPal's current fee pages.

---

## 9f. Email me to approve Toss / Raast payments (optional)

> **Retired (December 2026).** The app is now free: an account is all it takes, and every payment route, page and setting below was removed from the code. This section is kept only as a record of how the paid version worked.

With this on, every time a learner presses **I've sent it** for Toss or Raast you get an email with the method, amount, their `HH-` code, the sender name they gave, their account email and the time. It has two buttons:

- **✓ I received it: open the app** — opens a page in your browser; press **Yes, I received it** and that learner's account opens at once (their account page unlocks within a few seconds, no restart).
- **✗ Not received: reject** — same, but they see a note asking them to check and contact you.

You also get a short FYI email for every Ko-fi payment (those unlock by themselves). Set `NOTIFY_KOFI=false` to stop those.

Safety: each email's links carry a long random secret (only its SHA-256 is stored), work **once**, expire after `ADMIN_LINK_DAYS` (default 14) days, and stop working when the claim is decided some other way (for example with `npm run admin -- approve`). Opening a link never changes anything by itself; only pressing the button on the page does, so email virus scanners that open links can't approve anyone. Don't forward these emails: anyone holding a link can press the button.

Emails are sent with **Resend** (<https://resend.com>), free for up to 100 emails a day / 3,000 a month, over HTTPS (works on Render).

1. Sign up at <https://resend.com/signup> **with the same email address you want the alerts sent to**. On the free plan without your own domain, Resend only delivers to the address you signed up with, which is exactly what this needs.
2. In Resend open **API Keys → Create API Key**, permission **Sending access**, and copy the key (starts with `re_`).
3. In `.env` (or Render → your service → **Environment**):
   ```
   RESEND_API_KEY=re_...
   ADMIN_EMAIL=you@example.com
   ```
   Optional: `ADMIN_TIMEZONE` (default `Asia/Karachi`, the time shown in the email), `APP_URL` (the address the buttons open; on Render it is filled in automatically, locally it is `http://localhost:3000`), `MAIL_FROM` (only if you verified your own domain in Resend, e.g. `한자하자 <pay@yourdomain.com>`), `ADMIN_EMAIL` can hold several addresses separated by commas once you have your own domain.
4. Restart. The start-up log shows `Owner emails: on (to you@example.com ...)`.
5. Test: sign up a test account, open the Raast or Toss tab, press **I've sent it**. The email arrives in a few seconds (check Spam the first time and mark it "Not spam"). If nothing comes, Render's **Logs** show `Owner email failed (...)` with Resend's reason.

The `npm run admin -- pending|approve|reject` commands keep working alongside the emails.

## 9f2. Password reset by email, and account deletion

**Password reset.** "Forgot your password?" appears on the sign-in page when `RESEND_API_KEY` and `MAIL_FROM` are both set:

1. In Resend open **Domains → Add domain**, enter `hanjahaja.com`, and press **Sign in to Cloudflare** so Resend adds the DNS records. Wait until it says **Verified**.
2. On Render → **Environment**, set `MAIL_FROM` to `한자하자 <hello@hanjahaja.com>` and check that `APP_URL` is `https://hanjahaja.com`.
3. After the restart the log shows `Password reset by email: on`. Try it with a test account.

A link works once, for an hour, and only its SHA-256 is stored. Using it signs out every device. The page gives the same answer whether or not an email has an account. One address can ask 3 times an hour.

**Account deletion.** Learners can delete their account on the account page, with their password. Progress, answers, conversations, plans and activity go with it. What stays is about nobody in particular: running totals over all deleted accounts (messages per scenario, coach issues by type, ratings, right and wrong answers per question; table `deleted_totals`, CSV on `/admin/usage`), the cost of past Claude calls with only their day, and old payment amounts. The owner's account can't be deleted there, because someone else could then register its email and open `/admin/usage`. **You also have to delete their sign-up email and any files you exported while they had an account (9f3).** Backups hold the data for up to 14 days; restoring one deletes the account again (section 19).

*Why conversations aren't kept.* Korea's Personal Information Protection Act tells operators to destroy personal data without delay once its purpose is over (Article 21), and stops applying only when a person can no longer be recognised, reasonably considering time, cost and technology (Article 58-2). In the 이루다 case (2021) Korea's privacy commission said data of members who had left had to be removed from the training database. The GDPR gives a right to erasure (Article 17), and the EU regulators' opinion on anonymisation says removing direct identifiers is not enough in itself. Learners write about their own lives in role-play, and no tool finds every such detail. This is a reading of the sources, not legal advice.

## 9f3. Privacy page and the research question

**The page.** `public/privacy.html` (English and Korean, open to visitors) says what is saved, why, for how long and which companies handle it. Korea's Personal Information Protection Act sets what it must contain (Article 30), and allows storing data with companies abroad without separate consent when this page lists them (Article 28-8). Its Korean text has not been checked by a Korean speaker or a lawyer.

- It gives your own email as the contact, twice in each language. If you change the address, change all four.
- Change the page, in both languages, **before** you add a company, a kind of data or a new use. It says there is no visitor tracking, so change it before you set `UMAMI_*`.

**The research question.** After the first sign-in, a pop-up asks "May we use your conversations for research?" (`public/js/ask-research.js`). It waits for a Yes or a No on every page except the privacy page, and doesn't come back after an answer. Keep the two buttons equal and the app the same for both, because consent only counts when it is given freely. Learners can change their answer on the account page (`users.research_consent`), and anyone who hasn't answered (`research_consent_at` is empty) counts as no. What it decides:

- The role-play chats CSV on `/admin/usage`, `/api/roleplay/export` and `npm run admin -- rp-export` contain only learners who said yes, with a short code instead of an email or name. The weekly plans CSV uses the same code, and leaves out the planner's steps for everyone who didn't, because they can quote conversations.
- The learner activity CSV never contains what people wrote in a conversation, and `activity_log` no longer saves it.
- **Keep the page's promises:** read and use only conversations from these files, send them to no AI company other than Anthropic until the page names it and learners have agreed, and when someone changes their answer to no or deletes their account, replace older files with a fresh download within 30 days.

## 9g. Role-play conversations with an etiquette coach

**Role-play 역할극** (`roleplay.html`) lets a learner talk through real situations with a Korean character, from café orders (TOPIK 2) to declining a 회식, apologising to a 부장님 or giving an opinion in a meeting (TOPIK 4). 25 scenarios are in `server/roleplay/scenarios.json`: everyday, life in Korea (KIIP: 주민센터, bank, clinic, landlord, neighbours), university, workplace, elders, refusals and opinions. Each one says who the learner and the character are, the speech level the relationship needs, words to avoid (당신, 너, 싫어요, 수고하세요 to a boss …), target expressions and the etiquette skills it trains.

**What happens on each message**

1. **Pre-check** (`server/roleplay/korean.js`, no AI): rules flag likely slips: 당신/너/나 where a title or 저 is needed, 반말 endings in a polite scene, a missing -(으)시- when 팀장님/할머니 … is the subject, 줄게요 instead of 드릴게요, 수고하세요 or 미안해요 to a superior, and English mixed in.
2. **Two Claude calls at the same time:**
   - the **character** writes the next line in Korean, at the learner's level, and reacts to real slips with a little 눈치 (a pause, mild surprise) instead of correcting;
   - the **coach** writes the **Culture & Nuance Note** under the learner's message: grammatical?, socially appropriate for this person?, up to 3 issues, what a Korean would say instead, grammar links, and a 1–5 눈치 score. If the coach call fails, the learner still sees the pre-check hints.

   The coach is **not called when there is nothing to judge** (`server/roleplay/routine.js`, no AI): a plain 네, "네, 알겠습니다", 감사합니다 or a first 안녕하세요, spelled exactly, in the right speech level, where it fits the line before it. The learner sees a short "Quick check ✓" instead. 아니요, 괜찮아요, 죄송합니다, 수고하세요, a bare 네 to a boss, thanks for a complaint and two such answers in a row still go to the coach. `npm run admin -- rp-stats` counts the skipped ones.
3. **Level guard:** the character's line is checked against the app's TOPIK word lists (TOPIK I only for level 2 learners; words outside both lists count as hard). If too much of it is above the level, it is rewritten once in simpler Korean.
4. **Memory:** every note is saved per account (`roleplay_turns`). The picker shows each learner's recurring slips, and the coach is told about them.

Learners can also press **Help me say it** (English → one suitable Korean line), turn on **Read replies aloud** and **🎤 Speak** (the browser's own speech, free, works best in Chrome/Edge), and tap words under the character's lines to see the meaning and save them. **Finish & review** writes a wrap-up: goals met, what went well, what to practise (linked to the grammar page), two TOPIK II listening-style "what do they really mean?" questions, and the words from the chat to save into the **My words** flashcard deck (Words → Flashcards → My words).

**Set it up:** it uses the same key as 9b. Add `ANTHROPIC_API_KEY` (Render: your service → Environment) and make sure the Console account has credit. Without a key, the page lists the scenarios and says role-play isn't switched on. The new tables are created automatically on start (`npm start`) or with `npm run db:schema`.

**Cost and limits.** Each learner message is two Claude calls (three when the level guard rewrites the line), about 4,000–6,000 tokens in total. On Sonnet 5.5 that is roughly 1–2 US cents per message; a 10-message conversation with its wrap-up is roughly 15–25 cents (estimates; check your usage in the Console). Starting a conversation is free (the first line is written in the scenario). To protect your costs, each account gets `ROLEPLAY_MONTHLY_MESSAGES` messages per calendar month (default 30); "Help me say it" counts as a message. Settings in `.env`:

```
ROLEPLAY_MODEL=claude-sonnet-5-5        # the character (default: CLAUDE_MODEL)
ROLEPLAY_CRITIC_MODEL=                  # the coach, hints and wrap-up (default: ROLEPLAY_MODEL)
ROLEPLAY_MONTHLY_MESSAGES=30            # free messages per account per calendar month
ROLEPLAY_SESSION_TURNS=30               # longest conversation
# ROLEPLAY_LEVEL_GUARD=off              # never rewrite the character's lines
# ROLEPLAY_COACH_SKIP=off               # call the coach for every message, even a plain 네
```

For much lower cost, set `ROLEPLAY_MODEL=claude-haiku-5-5` (about 20 times cheaper per token); keeping the coach on Sonnet (`ROLEPLAY_CRITIC_MODEL=claude-sonnet-5-5`) keeps the etiquette feedback sharp.

**Try it without a key or credit:** run `node tools/mock-claude.js` in a second terminal and add `ANTHROPIC_BASE_URL=http://localhost:4010` and `ANTHROPIC_API_KEY=mock` to `.env`. The mock gives canned answers so you can click through the pages. Remove both lines to use the real API.

### Free role-play: 30 messages a month

Role-play is free with an account. **Every scenario is open** and each account gets **30 messages per calendar month** (UTC), in any scenario (`ROLEPLAY_MONTHLY_MESSAGES`, default 30). "Help me say it" counts as a message; starting a conversation and the wrap-up are free, and a message Claude couldn't answer doesn't count. When the allowance is used up the API answers `429` with the date it comes back. Accounts in `FREE_EMAILS` or `ADMIN_EMAIL` have no limit. See this month's usage with `npm run admin -- rp-usage [email]`. The page says "Conversations are saved with your account to improve the app".

**What is logged.** Every message, "Help me say it" and wrap-up is saved in `roleplay_turns` with: the learner's text, the character's reply, the Culture & Nuance Note, the models used, input / output / cache tokens, the **estimated cost** in US dollars (from the list prices in `server/roleplay/telemetry.js`; override with `ROLEPLAY_PRICES` if they change) and the **response time** in milliseconds. Under each note learners can press **👍 / 👎** ("Was this note helpful?"; press again to clear). That rating is saved with the message, so you can build an evaluation set from real notes.

**See and export the numbers:**

```
npm run admin -- rp-stats              # learners, messages, cost, cost per message, reply time (median / 90%), 👍 / 👎
npm run admin -- rp-stats 7            # last 7 days only
npm run admin -- rp-export csv         # writes roleplay-log-<date>.csv (opens in Excel; Korean shows correctly)
npm run admin -- rp-export json 30     # the last 30 days as JSON
```

On Render the files land in the service Shell's folder, so it's easier to download them in the browser while signed in with your `FREE_EMAILS` account: `/api/roleplay/export?format=csv` (or `format=json`, `format=stats`, and `&days=30`). Other accounts get 403. Only learners who said yes to research are in the files (9f3). They appear as a short code (part of a hash of their account id), never by email or name.


### Premium role-play (pay as you use, when the beta is off)

> **Retired (December 2026).** The app is now free: an account is all it takes, and every payment route, page and setting below was removed from the code. This section is kept only as a record of how the paid version worked.

Role-play is a **premium** feature. Every signed-in account gets **one free TOPIK II scenario**, "Opening a bank account 은행에서 통장 만들기" (`kiip-bank-account`), with **5 free messages** in total. The other scenarios, and more messages, need a **message pack: 100 messages for $3** (about 850 PKR / 4,000 KRW). The picker shows a Free / Premium chip on each scenario, how many free and paid messages are left, and a 🔒 Unlock button that opens the buy panel.

**How a learner buys a pack:** in the buy panel they pick Ko-fi, Toss or Raast (only the methods you switched on in 9e show), pay the amount with their `HH-` code in the message / sender name, and press **I've sent it**. The app emails you (9f must be on: `RESEND_API_KEY` + `ADMIN_EMAIL`) with **Approve** / **Reject** buttons. Approve adds the messages at once. All pack payments, Ko-fi included, are approved by hand. Without email, use the admin commands:

```
npm run admin -- rp-pending               # pack claims waiting for you
npm run admin -- rp-approve learner@example.com
npm run admin -- rp-reject  learner@example.com
npm run admin -- rp-credits learner@example.com 50    # add (or with -50 remove) messages by hand
```

A message is only charged when the reply arrives: if the Claude call fails, the message is given back. "Help me say it" counts as a message. Free messages are used first, only in the free scenario. The daily and monthly limits above still apply to paid messages.

**Your own account uses everything for free.** Put your email in `FREE_EMAILS` (comma-separated for more than one). Those accounts skip the $1 payment, have every scenario and have no message limits. Sign-up does not verify email addresses, so **create your account with that email yourself first**, before you set it, so nobody else can register it.

Settings in `.env` (Render: Environment):

```
FREE_EMAILS=you@example.com           # accounts that use everything for free
ROLEPLAY_BETA=on                      # off: only ROLEPLAY_FREE_SCENARIO is free
ROLEPLAY_FREE_SCENARIO=kiip-bank-account
ROLEPLAY_FREE_MESSAGES=30             # default 30 in the beta, 5 when the beta is off
ROLEPLAY_PACK_MESSAGES=100
ROLEPLAY_PACK_USD=3.00
ROLEPLAY_PACK_KRW=4000
ROLEPLAY_PACK_PKR=850
```

**Add or change a scenario:** edit `server/roleplay/scenarios.json` (copy an existing one; `speech_level` is `haeyo`, `haeyo_hon`, `hapsyo` or `banmal`; `agent.higher: true` when the character is above the learner) and restart. Keep the `id` of existing scenarios: learners' history points at it.

---

## 9g2. Real-life scenarios: group conversations

The page `scenes.html` (menu: 회화 › 단체 대화 · Group scenes) puts the learner in a group: a team dinner, a cafe with a friend's friend, a university group project, or 추석 at a friend's family home. Three AI characters, each with their own persona and speech style, talk with the learner and react to each other. It needs the same `ANTHROPIC_API_KEY` as role-play and nothing else.

- **Who answers:** a "director" call (Claude Haiku 5.5) picks 1 to 3 speakers and what each should do; each character then writes its own line (Haiku 5.5), in order, so they can answer each other. The Culture & Nuance Note comes from the role-play coach, judged against the person the learner addressed. A plain 네 or 감사합니다 skips the coach as in 9g, but only if it is right for everyone who just spoke. How it works in detail: README, "A group round".
- **Who the learner is talking to:** the "Talking to" buttons above the text box, or a name/title in the message (부장님, 지수야), or else whoever spoke last.
- **Limits:** one learner message is one message of the monthly allowance shared with role-play (`ROLEPLAY_MONTHLY_MESSAGES`), however many characters answer. "Help me say it" counts; the wrap-up is free; owner accounts have no limit.
- **Logs:** conversations are saved in `roleplay_sessions` / `roleplay_turns` like role-play (scenario ids start with `group-`), so `npm run admin -- rp-export csv` and `/admin/usage` include them. The `round` column keeps the director's plan for each message.
- **Settings (optional):** `SCENES_DIRECTOR_MODEL`, `SCENES_CHARACTER_MODEL` (default `claude-haiku-5-5`), `SCENES_MAX_SPEAKERS` (1–3, default 3).
- **Voices:** each character speaks with the browser's own free Korean text-to-speech (no server cost). `voice` in `scenarios.json` sets `gender`, `pitch` and `rate` per character; the page picks a Korean voice of that gender by name where the browser has one (Windows: SunHi, InJoon …; Chrome: Google 한국의; Apple: Yuna …) and uses pitch and speed for age. A learner whose device has no Korean voice sees how to add one. Voices are on by default; the checkbox in the scene turns them off.
- **Cost:** the director and characters are a few tenths of a US cent per message on Haiku; most of the cost is the coach (about 1 cent on Sonnet).

**Add or change a scene:** edit `server/scenes/scenarios.json`. Each scene has a `cast` of characters (`id`, `name`, `aliases` the learner may use to address them, `color`, `persona`, `speaks` = how they talk to the learner, `learner_speech` = what the learner should use to them: `haeyo`, `haeyo_hon`, `hapsyo` or `banmal`, and `relationship`), `beats` the director can bring in, `targets`, `etiquette`, `forbidden` and two `opening` lines. Restart after editing. Keep existing ids.

---

## 9h. Logs: sign-up emails, chat and activity logs, usage dashboard

Pricing doesn't change: the $1 step (9e) and role-play packs (9g) work as before. This section is about what gets recorded and where you see it.

**An email for every sign-up.** With `RESEND_API_KEY` and `ADMIN_EMAIL` set (9f), you get an email the moment someone creates an account: email, name, time (in `ADMIN_TIMEZONE`), language, IP address, browser, whether they kept earlier progress, and the account count. `NOTIFY_SIGNUPS=false` stops them.

**Everything is saved** (`RESEARCH_LOG=off` turns the new logs off). The privacy page tells learners what is saved and why (9f3).

| Table | What it keeps |
|---|---|
| `roleplay_sessions`, `roleplay_turns` | Every role-play conversation and message, with the coach's note, cost, latency and 👍/👎 (9g) |
| `ai_calls` | Every Claude API call: account, feature (`explain`, `roleplay persona`, `roleplay critic`, …), model, tokens in/out/cache, estimated cost, latency, error |
| `activity_log` | Every page a signed-in learner opens (also in-page views like a root page), every answer, grammar tick, explanation request (with `cached`), role-play action, sign-up and sign-in, with the request body (never passwords, nor what was typed in a conversation) |

**A daily cap on AI spending.** `AI_DAILY_BUDGET_USD` (default 5) is the most the whole app may spend on Claude in one day, UTC. When it is reached, AI features tell learners to come back tomorrow, the weekly plan uses its rules, and you get one email. Your own account is included. `off` removes the cap. The figure is an estimate from list prices (table `ai_spend`), and calls already running can take it slightly over, so also set a spend limit in the Claude Console.

**View and download: `/admin/usage`.** Sign in with your own account (the one in `FREE_EMAILS` or `ADMIN_EMAIL`) and open `https://YOUR-SITE/admin/usage`. It shows accounts, Claude calls, cost, tokens, median and p90 latency, cost per role-play message, the explanation cache-hit rate and 👍/👎; a per-day table; a per-feature-and-model table; the latest 50 calls; and every account with its last activity, answers, role-play messages and AI cost. Pick 24 h, 7, 30, 90 days or a year. CSV downloads at the bottom: **role-play chats** (messages, replies and coach's notes of learners who allowed research, 9f3), Claude calls, learner activity and accounts. Any other account sees a page saying which email it is signed in as and that it is not an owner account.

---

## 9i. Weekly plan: a teaching agent

The page `plan.html` (menu: MY › 주간 계획 · Weekly plan) gives a learner one goal a week and the exercises for it. The learner chooses minutes a day, a TOPIK level and, if they like, an aim in their own words. After that it runs by itself each week until they press **Stop weekly plans**.

**The week**

1. **Close.** When seven days are over, the app measures the goal and every task from the learner's own cards, answers, grammar ticks and finished conversations.
2. **Plan.** Claude gets those results with an overview of the learner's data, sets a new goal and picks 3 to 6 tasks. The learner sees what changed and why.
3. **Check.** After three days the app compares progress with the days gone by. On track: nothing changes and Claude is not called. Far behind: tasks are made smaller or removed. Everything done: a little more is added.

**What it does in the app:** puts new words in My words, makes hard cards due today, sets a group of unanswered TOPIK questions, assigns grammar patterns and a Hanja root to recall, and opens a role-play where the character steers toward the learner's weak point.

**The next week's size** follows what was done: under 25% of the plan gives half the minutes, under 60% three quarters, 95% or more a little extra.

**When it runs:** every 15 minutes the server looks for learners whose week is over or whose check is due, if they were seen in the last 14 days. Someone away longer gets a new plan when they come back. Opening the page or the home page also starts what is due.

**Without Claude:** with no key, no credit or a failed run, a rule-based planner makes the week instead, so there is always a plan. The page says which one made it.

**Settings (optional)**

```ini
# PLAN_MODEL=claude-sonnet-5-5     # default CLAUDE_MODEL
# PLAN_EFFORT=medium               # low, medium or high
# PLAN_AI_RUNS_PER_WEEK=4          # Claude runs per learner in 7 days; after that the rules plan. Owner accounts have no limit
# PLAN_SCHEDULER=off               # only plan when the learner opens the app
```

**Cost:** normally one or two runs a week per active learner, each of a few Claude calls. The real cost shows up at `/admin/usage` as `weekly plan` and `weekly plan check`. The same page has a CSV of every run with each tool call the agent made (table `plan_runs`).

**Tests:** `TEST_DATABASE_URL=postgres://… npm test` plays three weeks against the mock Claude. Use an empty database made for this, never the real one.

## 9j. My skills: the learner model

The page `skills.html` (menu: MY › 내 실력 · My skills) shows how well a learner knows each word, Hanja root, grammar pattern and politeness level. The scores come from plain arithmetic in `server/skills/`. No AI is called.

**Evidence.** Every answer adds one row per skill to `learner_evidence`, with an outcome from 0 to 1 and a weight. Rows are only ever added.

| Exercise | Outcome | Weight |
|---|---|---|
| Flashcard | Again 0, Hard 0.5, Good or Easy 1 | 0.5 (self-graded) |
| Recall, meaning to Korean | what was typed: wrong 0, right after a hint 0.5, right 1 | 1 |
| Recall, a root's words | the share remembered counts for the root; each word written 1, each studied word missed 0 | 1, and 0.3 for a missed word |
| TOPIK question | 0 or 1, for the word or pattern the question tests | 0.5, split if it tests two |
| Role-play, politeness | speech level, honorific, humble form or address slip in the coach's note 0, otherwise 1 | 1 |
| Role-play, words and grammar | found by text matching: used without criticism 1, named in a mistake 0 | 0.5 |

- A word's answer also counts 0.3 of its weight for each of its Hanja roots.
- The same card or question again within 12 hours counts a quarter, because the learner has just seen the answer.
- A role-play line copied from "Help me say it" doesn't count, nor does a message the coach failed to judge.

**The score.** `mastery = (good + 1) / (good + bad + 2)`, where `good` and `bad` are the weighted sums and both halve every 30 days. With under 0.8 of evidence left, the page says "not sure yet" instead of a percentage. That includes words with long review gaps: a well-known card not due for two months has little recent evidence. The numbers above are starting guesses in `server/skills/model.js`.

**Which question tests what** is in `seed/question_skills.json` (table `question_skills`): grammar for reading questions 1 to 4, the key word for questions 5 to 8, 19, 23 and 42. Each link was set by going through the questions one by one. Questions that test understanding of a whole text or recording have no link and give no evidence.

**Earlier activity.** After each start the server reads the activity log and saved conversations and adds answers that aren't counted yet. An answer never counts twice.

**Does it predict?** `/admin/usage/skills` (owner only) or `npm run skills -- eval` plays all answers back in order, compares the score before each answer with what happened, and compares the error with simply using the learner's own average. It also tries other half-lives. To change one, edit `HALF_LIFE_DAYS`; the scores rebuild at the next start.

## 9k. Read anything in Korean

The page `read.html` (menu: 학습 › 글 읽기 · Read anything) takes up to 5,000 characters of Korean and marks each word: **you know**, **guess from roots**, or **to learn**. Tapping a word opens its meaning and roots; for a word the learner could guess, the roots come first. One button turns the chosen words into flashcards in My words.

**Finding the words** (`server/read/analyse.js`, no AI service). [garu-ko](https://github.com/ongjin/garu), a small Korean analyser that runs inside the server, separates words from their endings. The result is matched to the dictionary, joining pieces (`최저` + `임금`) and undoing helper verbs (`도와주다`) where needed. `node tools/read-eval.js` checks it: 96% of the dictionary's words are found in their own example sentence, and most of the rest sit inside a longer word. garu-ko's word data comes partly from the National Institute of Korean Language (CC BY-SA 2.0 KR, see `node_modules/garu-ko/models/NOTICE.md`).

**Choosing the mark** (`server/read/classify.js`)
- *Know:* the learner model says strong, or the last flashcard grade was Good or Easy and the model doesn't say weak, or the word belongs to the level picked under "I already know". A failed card beats the picked level.
- *Guess:* never practised, and every part is known from at least one other word the learner knows.
- *Learn:* everything else.

**Words outside the dictionary.** `server/read/hanja-words.txt` (from libhangul, BSD licence, made by `tools/build_hanja_words.js`) gives the Hanja of 141,730 words, only where the sound points at one spelling. Against the app's own Hanja words that rule is right 1,256 times out of 1,257. A native Korean word can still match a Hanja word by accident. Meanings for these words come from Claude, when the learner asks.

**What Claude gets.** Nothing, until the learner presses Send on a list that shows the exact sentences. It then gets those words with their sentences, never the whole text. Numbers, links, email addresses and recognised names are replaced by ○○ on the server; the analyser can miss a name, and the page says so. Each learner has 10 look-ups a day, each of up to 40 words. Owner accounts have no limit.

**What is saved.** The pasted text is not stored, and `/api/read` is left out of the activity log's request bodies. A card keeps its sentence only if the learner ticks the box, with the same details hidden. "Saved from your reading" on the page deletes them.

```
# READ_MODEL=claude-sonnet-5-5     # default CLAUDE_MODEL
# READ_LOOKUPS_PER_DAY=10
```

Not done: photos and web links; grades on words outside the dictionary don't yet count for their roots in the learner model.

## 9l. Beginner path: first lessons

The page `lessons.html` (menu: 학습 › 첫걸음 · Beginner path) has four Level 1 units for someone who can read Hangul but knows little else: meeting someone, where things are, ordering food, and my day. Each unit has 15 words, two grammar points, a conversation, one Hanja root, a quiz of 8 questions and an easy chat.

**Content.** `server/lessons/units.json` holds the lessons and `server/lessons/scenarios.json` the chats. All of it was written for this app. To change a lesson, edit the file and run `npm test`: `test/lessons.test.js` checks that examples, conversations and chat phrases use only Korean taught by that unit, that words, grammar and roots exist in the dictionary, and that every quiz answer is valid.

**The quiz.** 75% (6 of 8) finishes a unit; no unit is locked. The page shows the reason after each answer and the server marks the picks again before saving the best score in `lesson_progress`.

**The chat** runs on the role-play agent (section 9g) with `unit` set on the scenario. The character and coach are told what the learner has been taught so far, the coach gives at most one correction, and the level guard compares the character's line with the taught words instead of the TOPIK lists. Messages count towards the monthly allowance. These chats don't appear on the role-play page or in weekly plans.

Words are read aloud by the browser's Korean voice. "Add words to my cards" puts them in My words; 저 (I) and 개 (the counter) are left out because the dictionary's cards for them show another meaning.

Not done: Hangul lessons, Level 2, and quiz answers don't count in My skills yet.

## 10. Every day after that

You only need step 9. Open a terminal in the project folder and run:

```bash
npm start
```

Postgres starts by itself on Windows and with Homebrew. With Postgres.app on Mac, open the app first (or set it to start at login in its settings).

If you are editing the server code, use `npm run dev` instead: it restarts the server whenever you save a file.

---

## 11. All the scripts

Run each one in the project folder, in a terminal, with `npm run <name>` (or `npm start` for `start`).

| Command | What it does | When to run it |
|---|---|---|
| `npm install` | Downloads the packages the app needs into `node_modules/` | Once, and again if `package.json` changes (it did in the version with "Explain my mistake") |
| `npm run db:schema` | Creates any missing tables from `db/schema.sql`. Never deletes data; safe to run again. | Done by `db:setup`. Run it alone after you change `schema.sql`, or after updating to a new version of the app (it adds new tables such as `explanations`) |
| `npm run db:seed` | Replaces all content (roots, words, grammar, questions) with what's in `seed/`. **Keeps** learners' progress. Runs in one transaction, so if anything fails nothing is changed. | Done by `db:setup`. Run it alone after you rebuild `seed/` (step 12) |
| `npm run db:setup` | `db:schema` then `db:seed` | First install, or to reset the content |
| `npm start` | Starts the website and API on `PORT` (default 3000) | Every time you want to use the app |
| `npm run dev` | Same as `start`, but restarts when you save a file in the code | While you're changing the code |
| `npm test` | Tests the weekly plan, the learner model and Read anything against the mock Claude. Needs `TEST_DATABASE_URL`, a separate database (section 9i) | After changing `server/plan/`, `server/skills/` or `server/read/` |
| `npm run check` | Every check a pull request must pass (section 18): code, pages, database setup, start-up and all the tests. Makes its own database, so there is nothing to set up | Before you push a change |
| `npm run skills -- <command>` | The learner model (section 9j): `eval` checks its predictions, `rebuild` works the scores out again, `catch-up` goes through earlier activity again | When you want the numbers, or after changing the model |
| `npm run backup -- <command>` | Backups (section 19): `list`, `now`, `restore` | To check on the backups, or after losing data |
| `npm run admin -- <command>` | Account admin: `grant`, `revoke`, `password`, `unmatched`, `link`, `pending`, `approve`, `reject` (section 9e) | When a payment needs a hand, or someone forgot their password |

And one Python script, run from the project folder:

| Command | What it does | When to run it |
|---|---|---|
| `python3 tools/build_seed.py …` (Mac) / `py tools\build_seed.py …` (Windows) | Reads your Excel and JSON source files and rewrites `seed/*.json` and the pictures in `public/assets/` | Only after you change the source Excel/JSON files (step 12) |

---

## 12. Changing the content (Excel → database)

The content came from these files:

| File | Gives the app |
|---|---|
| `dictionary.xlsx` | roots, words, how words split into roots, root lists, example sentences |
| `TOPIK1_Vocab_Flashcards_Sentences_1-836.xlsx`, `..._837-1671.xlsx` | TOPIK I picture cards and scenes, extra TOPIK I words |
| `TOPIK2_Vocab_Part1_1-888.xlsx`, `Part2_889-1776.xlsx`, `Part3_1777-2662.xlsx` | TOPIK II picture cards, scenes, sentences, extra TOPIK II words |
| `grammar.json` | grammar patterns and examples |
| `questions.json` + a folder of question pictures (`35L1.webp`, `36R5.webp` …) | past-paper questions |

To change content, edit those files, then:

**1. Install Python and openpyxl (once).**

- Windows: install Python from <https://www.python.org/downloads/> and tick **"Add python.exe to PATH"** during setup. Then: `py -m pip install openpyxl`
- Mac: `python3 -m pip install openpyxl` (if `python3` is missing, run `xcode-select --install` or `brew install python`)

**2. Put your source files in one folder,** for example a `sources` folder inside the project, with the question pictures in `sources/question-images`.

**3. Rebuild the seed files.** In the project folder:

Mac:
```bash
python3 tools/build_seed.py \
  --dictionary sources/dictionary.xlsx \
  --topik1 sources/TOPIK1_Vocab_Flashcards_Sentences_1-836.xlsx sources/TOPIK1_Vocab_Flashcards_Sentences_837-1671.xlsx \
  --topik2 sources/TOPIK2_Vocab_Part1_1-888.xlsx sources/TOPIK2_Vocab_Part2_889-1776.xlsx sources/TOPIK2_Vocab_Part3_1777-2662.xlsx \
  --grammar sources/grammar.json \
  --questions sources/questions.json \
  --question-images sources/question-images
```

Windows (PowerShell; the backtick ` continues the line):
```powershell
py tools\build_seed.py `
  --dictionary sources\dictionary.xlsx `
  --topik1 sources\TOPIK1_Vocab_Flashcards_Sentences_1-836.xlsx sources\TOPIK1_Vocab_Flashcards_Sentences_837-1671.xlsx `
  --topik2 sources\TOPIK2_Vocab_Part1_1-888.xlsx sources\TOPIK2_Vocab_Part2_889-1776.xlsx sources\TOPIK2_Vocab_Part3_1777-2662.xlsx `
  --grammar sources\grammar.json `
  --questions sources\questions.json `
  --question-images sources\question-images
```

Use your own file names if they're different. It prints a line per file and a count per seed file. If a question picture is missing, it prints `WARNING: question images not found: …`.

**4. Load the new content into Postgres:**

```bash
npm run db:seed
```

**5. Restart the server** (Ctrl + C, then `npm start`) so it drops its cached copy of the content.

**Don't rename** word keys, grammar patterns or question ids (like `35R5`): learners' progress points at them.

---

## 13. Troubleshooting

| Message | Cause | Fix |
|---|---|---|
| `npm ERR! enoent ... package.json` | You're not in the project folder | `cd` into the folder that has `package.json` (step 5) |
| `'node' is not recognized` / `command not found: node` | Node isn't installed, or the terminal was open before you installed it | Install Node (step 2), then open a **new** terminal |
| `'psql' is not recognized` / `command not found: psql` | Postgres tools aren't on your PATH | See the PATH notes in step 3, or use pgAdmin |
| `password authentication failed for user "postgres"` | Wrong password in `.env` | Fix `DATABASE_URL` in `.env` (step 6) |
| `role "postgres" does not exist` (Mac) | Postgres.app/Homebrew use your Mac username | Use `postgres://YOUR_MAC_USERNAME@localhost:5432/hanja_roots` |
| `database "hanja_roots" does not exist` | Step 4 wasn't done | Create the database (step 4) |
| `connect ECONNREFUSED 127.0.0.1:5432` | Postgres isn't running | Windows: open **Services**, start **postgresql-x64-16**. Mac: open Postgres.app, or `brew services start postgresql@16` |
| `relation "..." does not exist` | Tables weren't created | `npm run db:setup` |
| `EADDRINUSE: address already in use :::3000` | Something else uses port 3000 (maybe the app is already running in another terminal) | Close the other one, or set `PORT=3001` in `.env` and open `http://localhost:3001` |
| Practice page: "Explanations are switched off" | No Anthropic key (optional feature) | See step 9b |
| Page says "Could not load the data" | The server isn't running, or it can't reach the database | Check the terminal running `npm start` for errors, and open `/api/health` |
| Opening `index.html` by double-clicking shows no data | Pages must be served by the app | Always use `http://localhost:3000`, not `file://` |
| `ModuleNotFoundError: No module named 'openpyxl'` | Only for step 12 | `py -m pip install openpyxl` (Windows) or `python3 -m pip install openpyxl` (Mac) |

To start completely fresh (this deletes all progress too):

```bash
# Windows
psql -U postgres -c "DROP DATABASE hanja_roots" -c "CREATE DATABASE hanja_roots"
# Mac
dropdb hanja_roots && createdb hanja_roots
```

Then `npm run db:setup` in the project folder.

---

## 14. Project layout

```
hanja-roots-app/
├─ package.json          npm scripts and packages
├─ .env.example          copy to .env and set DATABASE_URL (step 6)
├─ db/
│  ├─ schema.sql         all tables, with comments
│  ├─ migrate.js         npm run db:schema
│  ├─ seed.js            npm run db:seed
│  └─ pool.js            Postgres connection (reads DATABASE_URL)
├─ server/
│  ├─ index.js           web server: API routes + serves public/
│  ├─ content.js         builds the API responses from the database
│  ├─ claude.js          the Claude API call and its error messages, shared by the AI features
│  ├─ explain.js         "Explain my mistake": retrieval + Claude call + cache
│  ├─ roleplay/          role-play (section 9g): scenarios.json, agent.js (character, coach, wrap-up), billing.js (free beta, packs), telemetry.js (cost log, export),
│  │                     korean.js (rule pre-check + TOPIK level guard), routes.js (/api/roleplay, /api/my-words)
│  ├─ scenes/            Real-life scenarios (section 9g2): scenarios.json, swarm.js (director + characters + coach), routes.js (/api/scenes)
│  ├─ plan/              weekly plan (section 9i): data.js (reads and measures), agent.js (Claude tool loop + rules), draft.js (checks and saves), service.js (the week, scheduler), routes.js (/api/plan)
│  ├─ skills/            learner model (section 9j): model.js (the formula and weights), evidence.js (what each exercise says), store.js (saves it), history.js (earlier activity), grammar.js, evaluate.js, routes.js (/api/skills)
│  ├─ read/              Read anything (section 9k): analyse.js (finds the words), classify.js (know / guess / learn), private.js (hides details), lookup.js (Claude), routes.js (/api/read)
│  ├─ lessons/           Beginner path (section 9l): units.json, scenarios.json, lessons.js (what is taught by when, quiz marking), routes.js (/api/lessons)
│  ├─ auth.js            accounts, sessions, Ko-fi webhook, the $1 access gate (section 9e)
│  ├─ analytics.js       adds the Umami visitor script to pages (section 9d)
│  ├─ backup.js          the daily encrypted backup (section 19)
│  └─ mail.js            owner emails with Approve / Reject buttons, via Resend (section 9f)
├─ public/               the website
│  ├─ index.html         home page (open to everyone)
│  ├─ guide.html         services and how to use them (open to everyone; update its numbers and button names when the app changes)
│  ├─ account.html       sign in / create account / pay $1 / change password
│  ├─ roots.html, app.js, style.css   roots, words, search, flashcards
│  ├─ grammar.html       grammar
│  ├─ practice.html      TOPIK II practice
│  ├─ roleplay.html      role-play conversations with the etiquette coach
│  ├─ scenes.html        Real-life scenarios: group conversations with several characters
│  ├─ plan.html, js/plan.js   the weekly plan
│  ├─ skills.html, js/skills.js   My skills
│  ├─ read.html, js/read.js   Read anything in Korean
│  ├─ lessons.html, js/lessons.js   Beginner path
│  ├─ js/recall.js       active recall exercises (part of roots.html)
│  ├─ js/learner.js      saves progress to the database
│  ├─ js/nav.js          Sign in / Sign out buttons in the top bar
│  └─ assets/            cards/, scenes/ (TOPIK I), cards2/, scenes2/ (TOPIK II), questions/
├─ seed/                 content ready to load (made by tools/build_seed.py)
├─ tools/build_seed.py   Excel/JSON → seed/ and public/assets/
├─ tools/admin.js        npm run admin (section 9e)
└─ tools/mock-claude.js  fake Claude API for testing the AI features without a key (section 9g)
```

---

## 15. Database tables

See `db/schema.sql` for every column.

- **Dictionary:** `roots` (1,239 rows, 1,202 Hanja), `words` (4,333 TOPIK I + II words, every one with a picture card), `word_parts` (how each word splits into roots), `root_words` (which root lists a word appears in), `phrases` (example sentences and scene pictures).
- **Grammar:** `grammar_patterns` (324), `grammar_examples`.
- **Practice:** `exam_questions` (832 official questions with the official answer key and model answers for writing, plus practice-set questions with `source = 'practice'`, a listening `script` and a short `rationale`).
- **Progress:** `learners` (one per account, `user_id`), `grammar_learned`, `question_attempts`, `card_reviews` (flashcard review dates), `recall_reviews` (active recall review dates: `produce` = meaning to Korean, `root` = a root's words from memory), `study_days`.
- **Accounts:** `users` (email, scrypt password hash, `pay_code`, `paid_at`), `sessions` (hashed session tokens), `payments` (every Ko-fi payment the webhook reported, and which account it unlocked), `transfer_claims` (Toss and Raast transfers learners reported, whether you approved them, and the hashed secret of the email's Approve / Reject link).
- **Explanations:** `explanations` (one saved AI explanation per question + wrong option, with the grammar and words it was given).
- **Role-play:** `roleplay_sessions` (each conversation: scenario, learner level, messages with their notes, wrap-up, tokens used), `roleplay_turns` (every learner message with its Culture & Nuance Note and issue types: used for the daily limit and recurring slips), `saved_words` (the My words deck), `users.roleplay_credits` (paid messages left), `roleplay_turns.paid_with` (`free`, `credit` or `owner`) and the beta log columns (`agent_text`, `model`, `critic_model`, tokens, `cost_usd`, `latency_ms`, `feedback`, `feedback_comment`), `roleplay_purchases` (message packs learners reported, your decision, and the hashed secret of the email's link).
- **Weekly plan:** `plan_settings` (minutes, level, aim, on or off), `learning_plans` (goal, review, mid-week check, measured result), `plan_tasks` (the exercises), `plan_runs` (every run of the agent: tool calls, cost, latency, errors).

- **Learner model:** `question_skills` (what a question tests), `learner_evidence` (every answer as evidence, with the score predicted just before it), `learner_skills` (the current state per skill).
- **Read anything:** `reading_cards` (words outside the dictionary, and sentences learners chose to keep), `reading_lookups` (look-ups used per day). The pasted text is never stored.
- **Beginner path:** `lesson_progress` (best quiz score and tries per unit).

Each account has one learner row, and its progress is saved in Postgres. Pages also keep a local copy, so they still work if the server is down. Progress a browser made before its owner signed up is moved into the new account.

To look at the data, connect with `psql -U postgres hanja_roots` (Windows) or `psql hanja_roots` (Mac), or open the database in pgAdmin. For example:

```sql
SELECT count(*) FROM words;
SELECT * FROM exam_questions WHERE id = '96R3';
```

---

## 16. API reference

Open to everyone: `/api/auth/*`, `/api/kofi/webhook`, `/api/stats`, `/api/grammar-summary`, `/api/health`. Everything else needs a signed-in account that has paid (401 / 402 otherwise). POST/PUT bodies must be JSON.

```
GET  /api/auth/me                           { user: { email, name, payCode, paid, hasAccess, learnerId } | null, payment: {...} }
POST /api/auth/signup                       { email, password, name? } → sets the session cookie
POST /api/auth/login                        { email, password }
POST /api/auth/logout
POST /api/auth/password                     { current, next }
POST /api/auth/claim                        { transactionId }  link a Ko-fi payment to the signed-in account
POST /api/auth/transfer-sent                "I've sent it" for a bank transfer, body { method: "toss"|"raast", senderName? } (404 when that method is off); emails the owner when 9f is on
GET  /admin/transfer/:token?do=approve|reject   confirm page from the owner's email (changes nothing)
POST /admin/transfer/:token                 form field do=approve|reject: decides the claim; link works once
POST /api/kofi/webhook                      Ko-fi only (form field data=JSON, checked by verification_token)

GET  /api/roots                             all roots with their word lists
GET  /api/cards                             all words (flashcards)
GET  /api/hanja-index                       Hanja character → root keys
GET  /api/grammar                           all grammar patterns
GET  /api/questions                         all practice questions
GET  /api/stats                             counts + most-used roots (home page)
GET  /api/grammar-summary                   grammar counts per level (home page)
GET  /api/health                            { ok: true } when the database is reachable
POST /api/explain                           { questionId: "96R3", chosen: 2 } → { explanation, grammar, words, cached }
                                            503 { error: "not_configured" } when no Anthropic key is set

GET  /api/roleplay/scenarios               scenarios (each with free: true|false) + history, messages left, recurring slips, plan
POST /api/roleplay/sessions                 { scenarioId, level: 2|3|4 } → new conversation (opening line, no AI call)
GET  /api/roleplay/sessions                 this account's last 30 conversations
GET  /api/roleplay/sessions/:id             one conversation
POST /api/roleplay/sessions/:id/turn        { text } → { learner: {text, note, flags}, agent: {text, en, words}, scene_done, left }
POST /api/roleplay/sessions/:id/hint        { wish } → { korean, english, tip }
POST /api/roleplay/sessions/:id/finish      → wrap-up in session.summary (a chat with no messages is deleted)
                                            429 { error: "limit" } past the daily/monthly limit; 503 not_configured without a key
                                            402 { error: "premium_required", plan } for a premium scenario or when free/paid messages run out
POST /api/roleplay/turns/:id/feedback     { rating: 1 | -1 | 0, comment? }  👍 / 👎 on a Culture & Nuance Note (0 clears)
GET  /api/roleplay/export?format=csv|json|stats&days=N   the beta log, FREE_EMAILS accounts only (403 otherwise)
POST /api/roleplay/purchase                 { method: "kofi"|"toss"|"raast", senderName? } "I've sent it" for a message pack; emails the owner
GET  /admin/roleplay/:token?do=approve|reject   confirm page from the owner's pack email (changes nothing)
POST /admin/roleplay/:token                 form field do=approve|reject: adds the pack's messages on approve; link works once
GET  /api/my-words                          saved words; POST { keys: [...], source? } adds; DELETE /api/my-words/:key removes

GET  /api/plan                              settings, this week's plan with live progress, past weeks; starts a run if one is due (running: true)
POST /api/plan/start                        { minutes: 10|20|40|60, level: 2|3|4, aim? } switch weekly plans on, or change the settings
POST /api/plan/again                        make a new plan for this week now
POST /api/plan/stop                         stop weekly plans
POST /api/plan/tasks/:id/skip               { skipped: true | false } skip a task, or take it back

GET  /api/skills                            scores per word, root, grammar pattern and politeness level: counts, weakest, strongest

POST /api/read                              { text, level?: "none"|"I"|"II" } → { words, spans, counts, level, lookups }
POST /api/read/lookup                       { level, items: [{ form, sentence, key? }] } → meanings from Claude; 429 past the daily limit, 503 without a key
GET  /api/read/cards                        cards made from reading; POST { keep, items } adds; DELETE /api/read/cards/:key removes

GET  /api/lessons                           the units with this learner's quiz results and chats
POST /api/lessons/:id/quiz                  { picks: [0, ["저는", …], …] } → { score, total, passed, best }

GET  /api/learners/:id/progress             → { grammar: {"I|이/가": 1}, practice: {"35R5": {...}} }
PUT  /api/learners/:id/grammar              { level, pattern, learned }
PUT  /api/learners/:id/practice/:questionId { c: 2 }  or writing state { shown, g1, g2, txt, self }
POST /api/learners/:id/practice/clear       { ids: [...] }
POST /api/admin/reload                      (only from this computer) drop the cached content after a reseed
```

---

## 17. Put the app online (Render + Neon)

The app runs on **Render** (the Node server, $7/month "Starter" plan, never sleeps) and keeps its data in **Neon** (Postgres, free plan). The code lives in a private **GitHub** repository; every time new code is pushed there, Render rebuilds and restarts the site by itself.

The repository already has everything Render needs:

- `npm start` first runs `db/prepare.js`: it creates or updates the tables, and loads the content from `seed/` when the database is empty or `seed/` changed since the last load (learner accounts, payments and progress are kept). So a plain Render Web Service with build `npm install` and start `npm start` works; nothing else to run.
- `render.yaml` describes the same web service for Render's Blueprint option: build `npm ci`, start `npm start`, health check `/api/health`, region Singapore.
- `.gitignore` keeps `.env` and `node_modules/` out of GitHub. **Never put keys, tokens or passwords in the repository.** They go in Render's Environment page.

### Step 1. Neon (the database)

1. Go to <https://neon.tech> and sign up (Sign in with Google or GitHub is fine).
2. Create a project: name `hanja-haja`, Postgres version the default, region **AWS Asia Pacific (Singapore)**.
3. On the project dashboard press **Connect**. Copy the connection string. It looks like
   `postgresql://neondb_owner:...@ep-xxxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require`.
   Keep it private: it contains the database password.

You don't need to create tables in Neon: the app does it when it starts.

### Step 2. Render (the web server)

1. Go to <https://render.com> and **sign up with GitHub** (this lets Render see your repository).
2. Press **New → Blueprint**, pick the `hanja-haja` repository (if it isn't listed, press "Configure GitHub" and give Render access to it), and press **Apply**/**Deploy Blueprint**.
3. Render asks for the values marked secret in `render.yaml`. Fill in:
   - `DATABASE_URL`: the Neon connection string from step 1.
   - `KOFI_PAGE_URL`: your Ko-fi page, e.g. `https://ko-fi.com/yourname`.
   - `KOFI_VERIFICATION_TOKEN`: from <https://ko-fi.com/manage/webhooks> (see step 3; you can add it later).
   - Leave `TOSS_ID_URL`, `RAAST_ID`, `RAAST_NAME`, `ANTHROPIC_API_KEY`, `UMAMI_WEBSITE_ID`, `UMAMI_SCRIPT_URL` empty unless you use them.
   - For payment emails with Approve / Reject buttons, fill `RESEND_API_KEY` and `ADMIN_EMAIL` (section 9f).
4. Add a payment card on Render when it asks (Starter is $7/month, charged by the second it runs).
5. Wait for the first deploy (3–6 minutes: installing, loading the content into Neon, starting). The log ends with `Let's Learn Hanja is running`. Your address is shown at the top, like `https://hanja-haja.onrender.com`.

### Step 3. Connect Ko-fi payments

> **Retired (December 2026).** The app is now free: an account is all it takes, and every payment route, page and setting below was removed from the code. This section is kept only as a record of how the paid version worked.

1. In Ko-fi open **Settings → API / Webhooks** (<https://ko-fi.com/manage/webhooks>).
2. Webhook URL: `https://<your-site>.onrender.com/api/kofi/webhook` (your real Render address).
3. Copy the **Verification Token** into Render → your service → **Environment** → `KOFI_VERIFICATION_TOKEN`, and save. Render restarts the app.
4. Press Ko-fi's **Send Test** button. Then on your computer run `npm run admin -- unmatched` (see below): the test payment shows up there, which proves the webhook works.

### Changing settings later

Render → your service → **Environment**. Change a value, press **Save, rebuild and deploy** (or **Save and deploy**). Turning on "Explain my mistake" = add `ANTHROPIC_API_KEY` there.

### Admin commands (grant, approve, reset a password) on the online app

Run them **on your own computer**, pointed at the Neon database: in your local `.env` set `DATABASE_URL=` to the Neon connection string, then run `npm run admin -- ...` as in section 9e. Put your local database string back afterwards if you also use the app locally. (Render's Shell tab works too.)

### Updating the app

Push new code to the GitHub repository (or ask Claude to). Render rebuilds automatically and reloads the content from `seed/`; accounts and progress stay.

### Your own domain (optional)

Buy a domain (e.g. Namecheap, Cloudflare, Gabia), then Render → your service → **Settings → Custom Domains → Add**, and create the DNS record Render shows. HTTPS is set up for you. Afterwards change the Ko-fi webhook URL to the new address.

### Costs

Render Starter $7/month. Neon free plan: 0.5 GB storage (this app uses about 15 MB), the database sleeps after 5 idle minutes and wakes in about a second on the next visit. GitHub private repositories are free.

## 18. Checks before merging

Merging to `main` puts the change on the live site, so every change goes through a pull request and has to pass the same checks twice: on your computer, then on GitHub.

**On your computer.** With Postgres running:

```bash
npm run check
```

It takes well under a minute and stops at the first problem:

1. Code and JSON files have no syntax errors, including the scripts inside pages.
2. Pages only point to pages, scripts and styles that exist.
3. A new, empty database can be set up, and set up a second time.
4. The app starts, and every page and its files open, signed out and signed in.
5. All the tests pass, with the mock Claude.

It uses the Postgres server in your `.env` but a database of its own, `hanja_check`, which it deletes and makes again each time. Your app's database is not touched, nothing is emailed and no API credit is used. It refuses a database that is not on this computer.

**On GitHub.** `.github/workflows/checks.yml` runs the same command on every pull request, and again on `main` after a merge. The result shows at the bottom of the pull request as **Checks**; select it to read what failed.

**Branch protection.** The rule lives in the repository's settings on GitHub; `.github/rulesets/protect-main.json` is a copy of it, and changing the file does not change the rule. To turn it on, open Settings → Rules → Rulesets, choose New ruleset → Import a ruleset, pick that file, and select Create. It requires a pull request (with 0 approvals, because GitHub doesn't let you approve your own) and a passing `Checks` job, and blocks force pushes and deleting `main`. If you rename the job in `checks.yml`, change the rule too, or no pull request can merge.

A pull request opened before the checks existed shows `Checks` as waiting until its branch gets a new push.

## 19. Daily backup, and restoring it

Once a day the app saves everything learners own (accounts, progress, conversations, plans, logs) as one encrypted file in a private bucket at Cloudflare R2. It sits with a different company from the database, so it also helps if the Neon project itself is lost. Files are kept for 14 days. Code: `server/backup.js`.

- The dictionary, grammar and questions are not in the file, because `seed/` in the repository already has them. Sign-in sessions aren't either, so after a restore everyone signs in again.
- The app checks every hour whether today's file (UTC) exists, and makes it if not. A failure is emailed to `ADMIN_EMAIL`, at most once a day, when owner emails are on (9f).
- Files are encrypted with `BACKUP_PASSPHRASE` before they leave the app. **Nobody can open a backup without it, including you**, so keep a copy outside Render.
- When a learner deletes their account, a marker with only its random id is left in the bucket for 15 days. Restoring reads the markers and deletes those accounts again.
- The privacy page promises the 14 days and names Cloudflare. To keep files longer, change the page first, then `KEEP_DAYS`. To stop backups, remove the settings **and empty the bucket**: a switched-off app can't delete old files.

### Turn it on

1. Cloudflare dashboard → **Storage & databases → R2 → Overview**. Turn R2 on if it asks. 10 GB is free, far more than this needs.
2. **Create bucket**: name `hanja-haja-backups`, location **Asia-Pacific**. Leave public access off.
3. In the bucket's **Settings**, under **Object Lifecycle Rules**, add a rule that deletes objects with the prefix `daily/` after 14 days, so old files go even if the app is down.
4. R2 → Overview → API Tokens → **Manage** → create a token with **Object Read & Write**, applied to this bucket only. Copy the Access Key ID and the Secret Access Key; the secret is shown once. The same page shows the endpoint, `https://ACCOUNT_ID.r2.cloudflarestorage.com`; `BACKUP_BUCKET_URL` is that address followed by `/hanja-haja-backups`.
5. Make a long random passphrase in your password manager and save it there.
6. Render → `hanja-haja` → **Environment**: add `BACKUP_BUCKET_URL`, `BACKUP_ACCESS_KEY_ID`, `BACKUP_SECRET_ACCESS_KEY` and `BACKUP_PASSPHRASE`, then save and deploy.
7. The log says `Daily backup: on`, and about a minute later `Backup saved: daily/….hhb`. `npm run backup -- list` in Render's Shell shows the files.

### Restore

Lost only a few hours? Try Neon's own restore first: it goes back 6 hours on the free plan. Otherwise:

1. In Neon, create a **new** database and copy its connection string. The restore command refuses one that already has learners in it, so it can't overwrite anything.
2. On your computer, in the project folder, set `DATABASE_URL` in `.env` to the new database and add the four `BACKUP_` settings.
3. Run `npm run db:prepare`, then `npm run backup -- restore` for the newest file, or `npm run backup -- restore 2027-01-02` for that day's.
4. It prints how many accounts and rows came back. A wrong passphrase or a damaged file stops it with the database unchanged.
5. On Render, change `DATABASE_URL` to the new database and deploy. Then put your own `.env` back.

Try this once with a spare database before you need it, and again every few months.

## Notes

- Flashcard decks are "TOPIK I" and "TOPIK II"; every word has a picture card.
- Official listening questions have no audio; the practice page says so. Practice-set listening questions are read aloud by the device's Korean voice.
- The home page's Sign in, Join and Pricing buttons go to `account.html`.
