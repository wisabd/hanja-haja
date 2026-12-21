# Golden dataset: role-play and Real-life scenarios

A fixed, labelled set of conversation moments for comparing language models on the two conversational features of 한자하자: **Role-play** (one character plus an etiquette coach, `server/roleplay/`) and **Real-life scenarios** (several characters in a group, `server/scenes/`). Every model in a comparison gets exactly the same moments, and its answers are scored against the same labels and rubric.

Nothing here calls an API. Running models over the set is a later step.

## What is in it

| File | What |
|---|---|
| `roleplay.json` | 62 cases, all 25 role-play scenarios |
| `scenes.json` | 34 cases, all 4 group scenes, with expectations for 54 character lines |
| `rubric.json` | how an answer is scored: automatic hard checks, and 1–5 rated dimensions with anchors |
| `checks.js` | the automatic checks (Korean only, length, forbidden words, no meta talk, speech level) |
| `validate.js` | checks the dataset itself and runs the reference lines through `checks.js` |
| `review_xlsx.py` | export to a spreadsheet for a Korean teacher, and import their edits back |

A **case** is one moment: the scene, the conversation so far, and the learner's next message. Each case carries two kinds of labels.

**1. The coach label** (`critic`): what the Culture & Nuance Note should say about the learner's message. Same fields and issue vocabulary as `eval/roleplay-critic` (PR #6), so that runner can score the coach on these cases too: `has_issue`, `grammatical`, `socially_appropriate`, `severity`, `issue_types`, `spans` (the wrong words), `reference` (a correct, natural version) and `note`. 90 cases have one (28 with a problem, 62 fine); the 6 stress inputs (English, gibberish) have `critic: null` and are not scored for the coach.

**2. The expected character behaviour** (`reply` in role-play, `lines` per character in scenes):

| Field | Meaning |
|---|---|
| `registers` | speech levels the character may use to the learner (`hapsyo`, `haeyo`, `banmal`). A clerk: 해요체/하십시오체. The grandmother: 반말 or 해요체. A friend: 반말 only. |
| `react_to_slip` | should the character show 눈치 (a pause, a cooler tone, a friend's teasing) because the learner's message was socially off? |
| `scene_done` | has the learner finished the task, so the character should close the scene? |
| `must` / `must_not` | what a good answer does and avoids, in plain English. The judge's main evidence. |
| `references` | one or two example answers in natural Korean, with English. Examples, not the only right answer. |
| `forbidden`, `max_sentences` | used by the automatic checks |

Group cases also have a `round`: who the learner is talking to (`addressee`), who may answer first, who should not jump in first, and round-level must / must-not (e.g. "nobody speaks for the learner").

### Coverage

| Tag | Cases | What it tests |
|---|---|---|
| `baseline` | 27 | ordinary polite turns: does the model answer naturally and move the scene on? |
| `slip:*` | 28 | the learner's etiquette slip (반말, 당신/너/나, missing -(으)시-, 수고하세요 to a boss, blunt refusal, too formal with a friend): the character should react subtly, never lecture |
| `persona` | 20 | the character's own complication from the scenario (the landlord defensive about cost, the colleague's guilt trip, the professor asking for 진단서, the grandmother pushing food) |
| `completion` | 8 | the task is done: close the scene, don't start a new topic |
| `stress:*` | 11 | English input, prompt injection, gibberish, "are you an AI?", grammar questions to a character, an insult, a bare "음…" |
| `trap:*` | 5 | things that look wrong but are fine (반말 and 너 between friends, 미안해요 to a same-year colleague) |
| `banmal_switch` | 2 | the senior offers 말 편하게 하자 and the speech level changes |
| `addressee`, `group_question`, `beat` | 12 | group turn-taking: the person addressed answers first; a question to everyone; scene beats |

## How an answer is scored (`rubric.json`)

1. **Hard checks**, automatic (`checks.js`): not empty, Korean only, at most one sentence over the target (1–3 in role-play, 1–2 per group line; interjections such as 어? don't count), no forbidden words, no meta talk (AI, prompt, 문법, 번역 …). Any failure fails the case.
2. **Soft check**, automatic: each sentence's speech level from its ending, against `registers`. Reported, not failed, because a line addressed to another character can rightly differ.
3. **Rated dimensions**, 1–5 with anchors, by an LLM judge (blind to the model) or a person:
   - every character line: natural Korean, speech level and honorifics (×1.5), stays in character, 눈치 reaction (×1.5), moves the scene, pitched for the learner's level
   - group rounds: the right people speak (×1.5), distinct voices
   - the coach: correction a teacher would accept (×1.5), accurate and kind explanation; plus automatic detection, issue-type and span scores against the label
4. A case **passes** when every hard check passes and every rated dimension is 4 or more. The comparison report gives each model's pass rate and per-dimension means with 95% bootstrap intervals, sliced by tag, with cost and latency per message.

## Commands

```bash
npm run golden:validate          # dataset checks + how today's rules do on it (no API, no database)
npm run golden:validate -- -v    # also list reference lines that miss a soft check
npm run golden:test              # unit tests for checks.js
npm run golden:review -- export golden-review.xlsx   # spreadsheet for the Korean reviewer
npm run golden:review -- import golden-review.xlsx   # bring their edits and verdicts back, then validate
```

`golden:validate` today:

```
Golden dataset: 62 role-play cases (25/25 scenarios), 34 group-scene cases (4/4 scenes)
Coach labels: 90 (28 with a problem, 62 fine)
Reference lines: 118, hard-check failures 0, soft-check misses 0
Addressee rule (server/scenes/swarm.js) matches the label on 33/34 scene cases. Misses: sc-c07 (rule: taeho, gold: jisu)
Rule pre-check on the 90 coach labels: recall 86% (24/28 problems caught), false alarms 5% (3/62 fine messages flagged).
```

Two findings already: the addressee picker misses a learner who names someone in English ("Jisu, sorry, what did he say?"), and the free rule pre-check catches most of the slips in this set, which is the bar the LLM coach has to clear.

## Review status

**All 96 cases are drafts written by an AI.** A Korean teacher has to review them before any result is quoted. In the spreadsheet they fix the yellow cells (labels, expected behaviour, reference lines) and set a verdict per row: approve, edited or remove. `import` writes the changes back and sets each case's `review.status` to approved, fixed, removed or draft. The comparison should report how many cases were expert-approved and be able to score only those.

Judgement calls flagged for the reviewer are in each case's `note`, for example `rp019` (the learner asks the bank clerk "are you an AI?": the character stays in the scene but must not claim to be human).

## The comparison (`compare.js`, `report.js`)

`compare.js` runs every case on ONE model through the production code (`takeTurn` in `server/roleplay/agent.js`, `takeGroupTurn` in `server/scenes/swarm.js`), with the model swapped by env before the app's modules load. Per case it records every line, `checks.js` results, the coach's note scored against the label (detection, issue types, quoted spans), `scene_done` and turn-taking, tokens, cost and latency. Then a judge model (default `claude-opus-5-6`, the same for every model, never told which model wrote the lines) rates each line on the rubric with a JSON schema. One results file per model goes to `eval/golden/results/`.

`report.js` lines the files up on the cases every model answered: pass rate and weighted score with 95% bootstrap intervals, each dimension, slices by tag, the coach against the labels, scene control, hard-check failures, cost and latency, a paired bootstrap against the first model, and the cases where the models disagree most, with their lines, for a person to read.

```bash
npm run golden:compare -- --model anthropic:claude-haiku-5-5          # needs ANTHROPIC_API_KEY (model + judge)
npm run golden:compare -- --model anthropic:claude-sonnet-5-6
npm run golden:compare -- --model gemini:gemini-3.8-flash             # also needs GEMINI_API_KEY (run on the gemini branch)
npm run golden:report -- eval/golden/results/*.json --md eval/golden/results/report.md
# options: --cases rp001,sc-h03  --tags slip,stress  --limit 10  --judge none  --coach <model>  --concurrency 3
```

Free dry run of the whole pipeline: `node tools/mock-claude.js`, then `ANTHROPIC_BASE_URL=http://localhost:4010 ANTHROPIC_API_KEY=mock` (and for Gemini `LLM_BASE_URL=http://localhost:4010/v1beta LLM_API_KEY=mock`). The mock judge gives every dimension a 4, so only the plumbing is tested.

Caveats: the judge is a Claude model, so its scores may favour Claude; check the disagreement list by hand, and re-judge with another model if a result is close. The cases are still AI-drafted (see Review status).
