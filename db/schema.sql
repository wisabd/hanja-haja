-- Let's Learn Hanja (한자하자) — Postgres schema.
-- Content tables are reloaded by `npm run db:seed`; learner tables are never touched by the seed.

-- gen_random_uuid() is built into Postgres 13+, so no extension is needed.

-- ------------------------------------------------------------ dictionary
CREATE TABLE IF NOT EXISTS roots (
  key              text PRIMARY KEY,                 -- '가-家'; permanent
  hangul           text NOT NULL,
  hanja            text NOT NULL,
  gloss            text,
  homophone_order  int  NOT NULL DEFAULT 0,          -- book order among same-sound roots
  standalone       boolean NOT NULL DEFAULT false,   -- also used as a word on its own
  alt_spellings    text[] NOT NULL DEFAULT '{}',     -- initial-rule spellings (리-理 → 이)
  see_root         text REFERENCES roots(key) DEFERRABLE INITIALLY DEFERRED  -- stub pointing at main spelling
);
CREATE INDEX IF NOT EXISTS roots_hanja_idx ON roots (hanja);
CREATE INDEX IF NOT EXISTS roots_hangul_idx ON roots (hangul);

CREATE TABLE IF NOT EXISTS words (
  key           text PRIMARY KEY,                    -- permanent: learner progress points at it
  hangul        text NOT NULL,
  meaning       text,
  level         text NOT NULL CHECK (level IN ('I','II')),   -- TOPIK I / II
  list_no       int,                                 -- number in the TOPIK vocabulary list
  hada          boolean NOT NULL DEFAULT false,      -- the book's * mark
  parent_key    text REFERENCES words(key) DEFERRABLE INITIALLY DEFERRED,
  show_literal  boolean NOT NULL DEFAULT false,
  note          text,
  card_image    text,                                -- assets/cards/0001.png
  in_dictionary boolean NOT NULL DEFAULT true,       -- false = TOPIK list word with no Hanja breakdown
  UNIQUE (level, list_no)
);
CREATE INDEX IF NOT EXISTS words_hangul_idx ON words (hangul);

CREATE TABLE IF NOT EXISTS word_parts (
  word_key  text NOT NULL REFERENCES words(key) ON DELETE CASCADE,
  position  int  NOT NULL,
  surface   text NOT NULL,
  root_key  text REFERENCES roots(key),
  origin    text NOT NULL CHECK (origin IN ('sino','native','english')),
  hanja     text,                                    -- non-root Hanja part
  gloss     text,
  ending    boolean NOT NULL DEFAULT false,          -- 하다, 히 …
  PRIMARY KEY (word_key, position)
);
CREATE INDEX IF NOT EXISTS word_parts_root_idx ON word_parts (root_key);

CREATE TABLE IF NOT EXISTS root_words (                -- which root lists a word appears in
  root_key   text NOT NULL REFERENCES roots(key) ON DELETE CASCADE,
  word_key   text NOT NULL REFERENCES words(key) ON DELETE CASCADE,
  sort_order int  NOT NULL,
  PRIMARY KEY (root_key, word_key)
);
CREATE INDEX IF NOT EXISTS root_words_word_idx ON root_words (word_key);

CREATE TABLE IF NOT EXISTS phrases (
  word_key    text NOT NULL REFERENCES words(key) ON DELETE CASCADE,
  sort_order  int  NOT NULL,
  text_ko     text NOT NULL,
  text_en     text,
  is_example  boolean NOT NULL DEFAULT true,         -- false = short usage phrase
  scene_image text,
  PRIMARY KEY (word_key, sort_order)
);

-- --------------------------------------------------------------- grammar
CREATE TABLE IF NOT EXISTS grammar_patterns (
  id        serial PRIMARY KEY,
  level     text NOT NULL CHECK (level IN ('I','II')),
  pattern   text NOT NULL,
  meaning   text,
  category  text,
  note      text,
  sources   text[] NOT NULL DEFAULT '{}',
  sort      int  NOT NULL,
  UNIQUE (level, pattern)                            -- the stable id learners' progress uses
);

CREATE TABLE IF NOT EXISTS grammar_examples (
  pattern_id int  NOT NULL REFERENCES grammar_patterns(id) ON DELETE CASCADE,
  sort       int  NOT NULL,
  ko         text NOT NULL,
  rom        text,
  en         text,
  written_for_app boolean NOT NULL DEFAULT false,
  PRIMARY KEY (pattern_id, sort)
);

-- ------------------------------------------------- TOPIK past-paper questions
CREATE TABLE IF NOT EXISTS exam_questions (
  id             text PRIMARY KEY,                   -- '35L1' = 35th test, Listening, Q1
  exam_no        int  NOT NULL,
  test_level     text NOT NULL DEFAULT 'II',
  section        char(1) NOT NULL CHECK (section IN ('L','R','W')),
  number         int  NOT NULL,
  block          text,                               -- '1. Picture / graph selection'
  qtype          text,
  topic          text,
  theme          text,
  instruction    text,
  passage        text,
  stem           text,
  options        text[] NOT NULL DEFAULT '{}',
  answer         smallint,                           -- 1–4, null = no key
  written_answer text,                               -- Q51–52 accepted answers
  model_answer   text,                               -- Q53–54 model answer
  ocr            boolean NOT NULL DEFAULT false,
  image          text,
  UNIQUE (exam_no, section, number)
);
CREATE INDEX IF NOT EXISTS exam_questions_filter_idx ON exam_questions (section, exam_no, block);
-- Practice sets written for this app (not official TOPIK questions) live in the same table:
-- source = 'practice', exam_no 901+ (practice set 1, 2 …), ids like 'P1L1'. Listening ones carry
-- their audio script, and every practice question has a short English explanation of the answer.
ALTER TABLE exam_questions ADD COLUMN IF NOT EXISTS source    text NOT NULL DEFAULT 'official';
ALTER TABLE exam_questions ADD COLUMN IF NOT EXISTS script    text;   -- listening transcript
ALTER TABLE exam_questions ADD COLUMN IF NOT EXISTS rationale text;   -- why the answer is right


-- -------------------------------------------------------------- learners
-- No sign-in yet: each browser gets an anonymous learner id. Link it to a real
-- account later by adding a users table and a user_id column here.
CREATE TABLE IF NOT EXISTS learners (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS grammar_learned (
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  level      text NOT NULL,
  pattern    text NOT NULL,                          -- (level, pattern) survives reseeding
  learned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (learner_id, level, pattern)
);

-- Flashcard spaced review: one row per learner and word, the latest grade and when it is due again.
-- word_key has no foreign key, like question_id, so reseeding never drops a learner's reviews.
CREATE TABLE IF NOT EXISTS card_reviews (
  learner_id  uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  word_key    text NOT NULL,
  grade       smallint NOT NULL CHECK (grade BETWEEN 1 AND 4),   -- 1 again, 2 hard, 3 good, 4 easy
  interval_days int NOT NULL DEFAULT 0,
  due         date NOT NULL,                         -- the learner's local date
  reviews     int  NOT NULL DEFAULT 1,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (learner_id, word_key)
);
CREATE INDEX IF NOT EXISTS card_reviews_due_idx ON card_reviews (learner_id, due);

-- Active recall (roots.html#/recall), scheduled apart from the flashcards because producing a word is harder than
-- recognising it. mode 'produce' = see the meaning, write the Korean (item_key = words.key);
-- mode 'root' = write a root's words from memory (item_key = roots.key). "Guess from roots" introduces new words,
-- so its grade goes straight to card_reviews.
CREATE TABLE IF NOT EXISTS recall_reviews (
  learner_id  uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  mode        text NOT NULL CHECK (mode IN ('produce','root')),
  item_key    text NOT NULL,                         -- no foreign key, so reseeding never drops a learner's reviews
  grade       smallint NOT NULL CHECK (grade BETWEEN 1 AND 4),   -- 1 again, 2 hard, 3 good, 4 easy
  interval_days int NOT NULL DEFAULT 0,
  due         date NOT NULL,                         -- these three are the learner's local dates
  first_day   date NOT NULL,                         -- limits how many new words start per day
  last_day    date NOT NULL,
  reviews     int  NOT NULL DEFAULT 1,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (learner_id, mode, item_key)
);

-- Days the learner opened the app (their local date), for the streak and the study heatmap.
CREATE TABLE IF NOT EXISTS study_days (
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  day        date NOT NULL,
  PRIMARY KEY (learner_id, day)
);

CREATE TABLE IF NOT EXISTS question_attempts (
  learner_id  uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  question_id text NOT NULL,                         -- exam_questions.id
  choice      smallint,                              -- multiple choice pick
  correct     boolean,
  state       jsonb NOT NULL DEFAULT '{}',           -- writing answers, self-marks
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (learner_id, question_id)
);

-- ------------------------------------------------- "Explain my mistake" cache
-- One AI explanation per question + wrong option, generated once and reused for every learner.
-- Delete rows here to regenerate them (e.g. after improving the prompt).
CREATE TABLE IF NOT EXISTS explanations (
  question_id  text NOT NULL,                        -- exam_questions.id
  chosen       smallint NOT NULL CHECK (chosen BETWEEN 1 AND 4),
  model        text NOT NULL,
  explanation  text NOT NULL,
  grammar      jsonb NOT NULL DEFAULT '[]',          -- grammar patterns given to the model, shown as links
  words        jsonb NOT NULL DEFAULT '[]',          -- vocabulary given to the model
  input_tokens  int,
  output_tokens int,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (question_id, chosen)
);

-- ------------------------------------------------------- accounts + $1 access
-- Sign-in with email + password (scrypt hash, never the password itself).
-- The app opens once a $1 Ko-fi payment is matched to the account (paid_at set).
CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,               -- stored lower-case
  name          text,
  password_hash text NOT NULL,                      -- scrypt$N$r$p$salt$hash
  pay_code      text NOT NULL UNIQUE,               -- HH-XXXXXX, typed into the Ko-fi message
  paid_at       timestamptz,                        -- null = has not paid yet
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Only a SHA-256 of the session token is kept, so a database leak can't be used to sign in.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);

-- Password-reset links sent by email. Only the SHA-256 of the link's secret is stored; each works once, for an hour.
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS password_resets_user_idx ON password_resets (user_id);

-- What is kept from deleted accounts: running totals over all of them, e.g. ('coach issues', 'honorific', 41).
-- Never add text, dates or anything per person here.
CREATE TABLE IF NOT EXISTS deleted_totals (
  kind text NOT NULL,
  key  text NOT NULL,
  n    bigint NOT NULL,
  PRIMARY KEY (kind, key)
);

-- Every payment Ko-fi reports through its webhook. user_id is filled when it is matched
-- to an account (by the HH- code in the message, or by email).
CREATE TABLE IF NOT EXISTS payments (
  kofi_transaction_id text PRIMARY KEY,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  type        text,
  amount      numeric(10,2) NOT NULL,
  currency    text NOT NULL,
  email       text,
  from_name   text,
  message     text,
  raw         jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  matched_at  timestamptz
);
CREATE INDEX IF NOT EXISTS payments_email_idx ON payments (lower(email)) WHERE user_id IS NULL;

-- Each account has one learner row for its progress.
ALTER TABLE learners ADD COLUMN IF NOT EXISTS user_id uuid UNIQUE REFERENCES users(id) ON DELETE CASCADE;

-- Bank-app transfers (Toss ID link in Korea, Raast in Pakistan). The learner presses "I've sent it"; you check your
-- bank/Toss app and approve with `npm run admin -- approve <email>`.
CREATE TABLE IF NOT EXISTS transfer_claims (
  id          serial PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method      text NOT NULL DEFAULT 'toss',               -- 'toss' or 'raast'
  sender_name text,                                  -- sender name they gave (Toss: their HH- code; Raast: name on their account)
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS transfer_claims_one_pending ON transfer_claims (user_id) WHERE status = 'pending';
-- The Approve / Reject links in the owner's email: only the SHA-256 of the link's secret is stored.
-- A link works while the claim is still pending and not past link_expires_at, so each one works once.
ALTER TABLE transfer_claims ADD COLUMN IF NOT EXISTS link_token_hash text UNIQUE;
ALTER TABLE transfer_claims ADD COLUMN IF NOT EXISTS link_expires_at timestamptz;

-- ------------------------------------------------------ role-play conversations
-- One row per conversation with an AI character. messages = the chat as the learner saw it:
-- [{ role: "agent"|"learner", text, en?, words?, note?, flags?, at }]. summary = the wrap-up card.
CREATE TABLE IF NOT EXISTS roleplay_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scenario_id   text NOT NULL,                      -- server/roleplay/scenarios.json id
  learner_level smallint NOT NULL CHECK (learner_level BETWEEN 1 AND 6),   -- the learner's TOPIK level for this chat
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active','finished')),
  messages      jsonb NOT NULL DEFAULT '[]',
  summary       jsonb,
  model         text,
  input_tokens  int NOT NULL DEFAULT 0,
  output_tokens int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);
CREATE INDEX IF NOT EXISTS roleplay_sessions_user_idx ON roleplay_sessions (user_id, updated_at DESC);

-- Every learner message with its Culture & Nuance note: used for the daily limit and to find
-- each learner's recurring slips (honorifics, speech level …) across conversations.
CREATE TABLE IF NOT EXISTS roleplay_turns (
  id          bigserial PRIMARY KEY,
  session_id  uuid NOT NULL REFERENCES roleplay_sessions(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        text NOT NULL DEFAULT 'turn' CHECK (kind IN ('turn','hint','finish')),
  learner_text text,
  note        jsonb,                                 -- the critic's verdict
  flags       jsonb NOT NULL DEFAULT '[]',           -- rule-based pre-check hits
  issue_types text[] NOT NULL DEFAULT '{}',          -- e.g. {honorific,speech_level}
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS roleplay_turns_user_idx ON roleplay_turns (user_id, created_at DESC);

-- "My words": words a learner saved (from role-play or anywhere else); shown as a flashcard deck.
CREATE TABLE IF NOT EXISTS saved_words (
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  word_key   text NOT NULL,                          -- words.key
  source     text,                                   -- e.g. 'roleplay:work-hoesik-decline'
  saved_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (learner_id, word_key)
);

-- ------------------------------------------------- role-play: free tier + message packs
-- Role-play is premium: one free scenario (ROLEPLAY_FREE_SCENARIO) with ROLEPLAY_FREE_MESSAGES messages per
-- account; everything else uses prepaid messages. roleplay_credits = messages left from approved packs.
ALTER TABLE users ADD COLUMN IF NOT EXISTS roleplay_credits int NOT NULL DEFAULT 0;
-- which learner messages were free (counted against the free allowance) and which used a paid credit
ALTER TABLE roleplay_turns ADD COLUMN IF NOT EXISTS paid_with text NOT NULL DEFAULT 'free' CHECK (paid_with IN ('free','credit','owner'));
-- "I've sent it" for a message pack (Ko-fi, Toss or Raast). You approve it from the owner email or `npm run admin -- rp-approve`.
CREATE TABLE IF NOT EXISTS roleplay_purchases (
  id              serial PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method          text NOT NULL CHECK (method IN ('kofi','toss','raast')),
  messages        int  NOT NULL,                     -- messages this pack adds
  amount          text NOT NULL,                     -- what the learner was asked to send, e.g. '3.00 USD'
  sender_name     text,                              -- name / reference the learner gave
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz,
  link_token_hash text UNIQUE,                       -- SHA-256 of the email link's secret
  link_expires_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS roleplay_purchases_one_pending ON roleplay_purchases (user_id) WHERE status = 'pending';

-- ------------------------------------------------- role-play beta log
-- Every message is logged with what it cost and how long it took, and learners can rate each
-- Culture & Nuance Note 👍/👎 (feedback 1 / -1). Export with `npm run admin -- rp-export`.
ALTER TABLE roleplay_turns ADD COLUMN IF NOT EXISTS agent_text         text;          -- the character's reply (or the hint's Korean line)
ALTER TABLE roleplay_turns ADD COLUMN IF NOT EXISTS model              text;          -- model that wrote the reply
ALTER TABLE roleplay_turns ADD COLUMN IF NOT EXISTS critic_model       text;          -- model that wrote the note (null when the coach failed or wasn't needed: note.rule_based)
ALTER TABLE roleplay_turns ADD COLUMN IF NOT EXISTS input_tokens       int NOT NULL DEFAULT 0;
ALTER TABLE roleplay_turns ADD COLUMN IF NOT EXISTS output_tokens      int NOT NULL DEFAULT 0;
ALTER TABLE roleplay_turns ADD COLUMN IF NOT EXISTS cache_read_tokens  int NOT NULL DEFAULT 0;
ALTER TABLE roleplay_turns ADD COLUMN IF NOT EXISTS cache_write_tokens int NOT NULL DEFAULT 0;
ALTER TABLE roleplay_turns ADD COLUMN IF NOT EXISTS cost_usd           numeric(10,6) NOT NULL DEFAULT 0;   -- estimate from list prices
ALTER TABLE roleplay_turns ADD COLUMN IF NOT EXISTS latency_ms         int;           -- time the learner waited
ALTER TABLE roleplay_turns ADD COLUMN IF NOT EXISTS feedback           smallint CHECK (feedback IN (-1, 1));
ALTER TABLE roleplay_turns ADD COLUMN IF NOT EXISTS feedback_comment   text;
ALTER TABLE roleplay_turns ADD COLUMN IF NOT EXISTS feedback_at        timestamptz;

-- ------------------------------------------------- research log: every Claude call and every learner action
-- Kept for evaluation and research (see README 9h). Owner dashboard: /admin/usage.
-- One row per Claude API call (Explain my mistake, every step of a role-play message), with what it cost and how long it took.
CREATE TABLE IF NOT EXISTS ai_calls (
  id                 bigserial PRIMARY KEY,
  user_id            uuid REFERENCES users(id) ON DELETE SET NULL,
  feature            text NOT NULL,                  -- e.g. 'explain', 'roleplay persona', 'roleplay critic'
  model              text,                           -- the model that answered
  ok                 boolean NOT NULL DEFAULT true,
  error              text,
  input_tokens       int NOT NULL DEFAULT 0,
  output_tokens      int NOT NULL DEFAULT 0,
  cache_read_tokens  int NOT NULL DEFAULT 0,
  cache_write_tokens int NOT NULL DEFAULT 0,
  cost_usd           numeric(10,6) NOT NULL DEFAULT 0, -- estimate from list prices (server/roleplay/telemetry.js)
  latency_ms         int NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_calls_created_idx ON ai_calls (created_at);

-- What the app has spent on Claude each day (UTC), for the daily cap (server/budget.js). Kept even when the research log is off.
CREATE TABLE IF NOT EXISTS ai_spend (
  day       date PRIMARY KEY,
  cost_usd  numeric(12,6) NOT NULL DEFAULT 0,
  calls     int NOT NULL DEFAULT 0,
  told      boolean NOT NULL DEFAULT false       -- the owner has been emailed that the cap was reached
);

-- Role-play messages being answered right now: each holds a place in the monthly allowance (server/roleplay/billing.js)
CREATE TABLE IF NOT EXISTS message_holds (
  id          bigserial PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS message_holds_user_idx ON message_holds (user_id);

-- Everything a signed-in learner does: pages opened, answers given, explanations asked, role-play actions, sign-up / sign-in.
-- detail holds the request body for learning actions (never passwords). question_attempts keeps only the latest
-- answer per question; this keeps every one.
CREATE TABLE IF NOT EXISTS activity_log (
  id          bigserial PRIMARY KEY,
  user_id     uuid REFERENCES users(id) ON DELETE CASCADE,
  kind        text NOT NULL,                         -- 'page', 'api', 'signup', 'login'
  method      text,
  path        text,
  status      smallint,
  latency_ms  int,
  detail      jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS activity_log_user_idx ON activity_log (user_id, created_at);
CREATE INDEX IF NOT EXISTS activity_log_created_idx ON activity_log (created_at);
-- Where a sign-up came from (shown in the owner's sign-up email and the dashboard)
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_ip      text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_agent   text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_country text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_lang    text;
-- "Use my conversations for research": the optional box at sign-up, also on the account page. Off unless the learner
-- ticks it, so accounts from before the box are off. Exports of conversations contain only learners who ticked it.
ALTER TABLE users ADD COLUMN IF NOT EXISTS research_consent    boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS research_consent_at timestamptz;      -- when they last said yes or no

-- ------------------------------------------------- real-life scenarios (group conversations)
-- Group scenes reuse roleplay_sessions / roleplay_turns (scenario_id 'group-…', server/scenes/scenarios.json).
-- round = how the multi-agent round ran: { addressee, plan: { speakers: [{ id, intent }], beat, scene_done }, steps }
ALTER TABLE roleplay_turns ADD COLUMN IF NOT EXISTS round jsonb;

-- ------------------------------------------------- weekly plan (teaching agent, server/plan/, docs/GUIDE.md 9i)
-- One row per learner who switched weekly plans on. running_since claims a run, so two requests never plan at once.
CREATE TABLE IF NOT EXISTS plan_settings (
  learner_id      uuid PRIMARY KEY REFERENCES learners(id) ON DELETE CASCADE,
  minutes_per_day smallint NOT NULL DEFAULT 20 CHECK (minutes_per_day BETWEEN 5 AND 120),
  level           smallint NOT NULL DEFAULT 3 CHECK (level BETWEEN 2 AND 4),
  aim             text,                              -- the learner's own words, e.g. 'TOPIK 4 in April'
  auto            boolean NOT NULL DEFAULT true,     -- plan again each week; false = stopped
  running_since   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS learning_plans (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  learner_id  uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  week_no     int  NOT NULL,                         -- 1, 2, 3 … for this learner
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','finished','stopped')),
  planner     text NOT NULL CHECK (planner IN ('claude','rules')),
  budget_min  int  NOT NULL,                         -- study minutes this week's tasks may add up to
  goal        jsonb NOT NULL,                        -- { headline, why, metric, skill?, issue?, baseline, target }
  review      text,                                  -- the planner's words on last week
  changes     jsonb NOT NULL DEFAULT '[]',           -- what changed from last week's plan
  note        text,                                  -- message to the learner
  checks      jsonb NOT NULL DEFAULT '[]',           -- mid-week checks: [{ at, pace, planner, note, changes }]
  result      jsonb,                                 -- measured when the week closes: { completion, goal: { value, n, met } }
  starts_at   timestamptz NOT NULL DEFAULT now(),
  ends_at     timestamptz NOT NULL,
  checked_at  timestamptz,
  finished_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS learning_plans_one_active ON learning_plans (learner_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS learning_plans_learner_idx ON learning_plans (learner_id, starts_at DESC);

-- items point at content by its permanent key (no foreign keys, so reseeding never breaks a plan). Progress is never
-- stored while the week runs: it is measured from card_reviews, question_attempts, grammar_learned … (server/plan/data.js).
CREATE TABLE IF NOT EXISTS plan_tasks (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id    uuid NOT NULL REFERENCES learning_plans(id) ON DELETE CASCADE,
  position   int  NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('new_words','review_words','questions','grammar','roleplay','root')),
  title      text NOT NULL,
  why        text,
  items      jsonb NOT NULL,                         -- [{ key, label, meaning? }]
  detail     jsonb NOT NULL DEFAULT '{}',            -- { skill } for questions, { focus } for role-play
  target     int  NOT NULL,                          -- how many items finish the task
  minutes    int  NOT NULL,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active','skipped','dropped')),   -- by the learner / by a check
  added_by   text NOT NULL DEFAULT 'plan' CHECK (added_by IN ('plan','check')),
  result     jsonb,                                  -- { done, correct } when the week closes
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS plan_tasks_plan_idx ON plan_tasks (plan_id, position);

-- One row per run of the agent: every tool call it made, what it cost, and why it fell back to the rules if it did.
CREATE TABLE IF NOT EXISTS plan_runs (
  id            bigserial PRIMARY KEY,
  learner_id    uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  plan_id       uuid REFERENCES learning_plans(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('plan','check')),
  planner       text NOT NULL CHECK (planner IN ('claude','rules')),
  used_ai       boolean NOT NULL DEFAULT false,      -- Claude was called, even if the rules finished the job
  model         text,
  steps         jsonb NOT NULL DEFAULT '[]',         -- [{ tool, input, ok, result }]
  error         text,
  input_tokens  int NOT NULL DEFAULT 0,
  output_tokens int NOT NULL DEFAULT 0,
  cost_usd      numeric(10,6) NOT NULL DEFAULT 0,
  latency_ms    int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS plan_runs_learner_idx ON plan_runs (learner_id, created_at DESC);

-- ------------------------------------------------- learner model (server/skills/, docs/GUIDE.md 9j)
-- Which word or grammar pattern a TOPIK question tests. Content (seed/question_skills.json), checked question by question.
-- Questions that test reading or listening as a whole have no rows. The shares of one question add up to 1 at most.
CREATE TABLE IF NOT EXISTS question_skills (
  question_id text NOT NULL,                         -- exam_questions.id
  skill_type  text NOT NULL CHECK (skill_type IN ('word','grammar')),
  skill_key   text NOT NULL,                         -- words.key, or 'II|-는 바람에'
  share       real NOT NULL CHECK (share > 0 AND share <= 1),
  PRIMARY KEY (question_id, skill_type, skill_key)
);

-- Every answer as a piece of evidence about one skill. Rows are only ever added, so learner_skills can be rebuilt from
-- them (npm run skills -- rebuild). event_key names the answer, so the same answer sent twice counts once.
CREATE TABLE IF NOT EXISTS learner_evidence (
  id          bigserial PRIMARY KEY,
  learner_id  uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  event_key   text NOT NULL,                         -- 'flashcard|가게|5' = the fifth grade of that card
  source      text NOT NULL CHECK (source IN ('flashcard','recall','topik','roleplay')),
  item        text NOT NULL,                         -- what was answered: word, root, question or conversation
  skill_type  text NOT NULL CHECK (skill_type IN ('word','root','grammar','politeness')),
  skill_key   text NOT NULL,                         -- words.key, roots.key, 'II|-는 바람에', or haeyo / haeyo_hon / hapsyo / banmal
  outcome     double precision NOT NULL CHECK (outcome BETWEEN 0 AND 1),
  weight      double precision NOT NULL CHECK (weight > 0),
  direct      boolean NOT NULL,                      -- false = passed on from a word to its roots
  repeat      boolean NOT NULL DEFAULT false,        -- the same item again within 12 hours: counts a quarter
  predicted   double precision,                      -- the score just before this answer; null when added later from the logs
  prior_evidence double precision,                   -- how much evidence that score rested on
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (learner_id, event_key, skill_type, skill_key)
);
CREATE INDEX IF NOT EXISTS learner_evidence_item_idx ON learner_evidence (learner_id, source, item, created_at);

-- The current state, one row per learner and skill. good and bad are as of last_seen and fade from then on.
CREATE TABLE IF NOT EXISTS learner_skills (
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  skill_type text NOT NULL,
  skill_key  text NOT NULL,
  good       double precision NOT NULL DEFAULT 0,
  bad        double precision NOT NULL DEFAULT 0,
  last_seen  timestamptz NOT NULL,
  PRIMARY KEY (learner_id, skill_type, skill_key)
);

-- ------------------------------------------------- Read anything (server/read/, docs/GUIDE.md 9k)
-- The pasted text is never stored. A row here is a card the learner asked for: always for a word outside the dictionary
-- (word_key 'read:…', with its own meaning), and for a dictionary word only when they chose to keep its sentence.
CREATE TABLE IF NOT EXISTS reading_cards (
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  word_key   text NOT NULL,                          -- words.key, or 'read:' + the word
  form       text NOT NULL,
  meaning    text,                                   -- null = a dictionary word, which has its own
  hanja      text,
  sentence   text,                                   -- null unless the learner ticked "keep the sentence"; numbers and names hidden
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (learner_id, word_key)
);
-- How many times a learner asked Claude about words today (READ_LOOKUPS_PER_DAY)
CREATE TABLE IF NOT EXISTS reading_lookups (
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  day        date NOT NULL DEFAULT current_date,
  n          int  NOT NULL DEFAULT 0,
  PRIMARY KEY (learner_id, day)
);

-- ------------------------------------------------- Beginner path (server/lessons/, docs/GUIDE.md 9l)
-- One row per learner and unit once its quiz has been tried. The unit's chat is counted from roleplay_sessions.
CREATE TABLE IF NOT EXISTS lesson_progress (
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  unit_id    text NOT NULL,                          -- server/lessons/units.json id
  best       smallint NOT NULL,                      -- most right answers in one try
  total      smallint NOT NULL,                      -- questions in the quiz at the time
  tries      int  NOT NULL DEFAULT 1,
  passed_at  timestamptz,                            -- first time the quiz was passed
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (learner_id, unit_id)
);

-- small facts about this database: the loaded seed version, the learner model's settings
CREATE TABLE IF NOT EXISTS app_meta (key text PRIMARY KEY, value text NOT NULL);
