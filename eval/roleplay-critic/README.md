# Role-play critic eval: Claude Haiku 5.5 vs Claude Sonnet 5.5

The role-play coach in 한자하자 writes a **Culture & Nuance Note** for every learner message: is it grammatical, is it socially right for this relationship (speech level, honorifics, 호칭, directness, set phrases), what exactly is wrong, and what would a native speaker say instead. This folder measures how good those notes are, and what they cost, with each model.

## The question

Sonnet 5.5 costs 20× more than Haiku 5.5 per token. Is the critic noticeably better with Sonnet, or can the app run the cheaper model?

## The eval set: `cases.json`

97 learner messages across all 25 role-play scenarios (café, pharmacy, bank, landlord, professor, team dinner, job interview, a close friend in 반말 ...). Each case has the scenario, the character's previous line, the learner's message, and a reference label:

| Field | Meaning |
|---|---|
| `has_issue` | Would a Korean teacher flag this message? (53 yes, 44 no) |
| `grammatical`, `socially_appropriate` | The two yes/no judgements the critic makes |
| `severity` | none / minor / major |
| `issue_types` | particle, conjugation, spelling_spacing, speech_level, honorific, humble_form, address_term, directness, set_phrase ... (the critic's own vocabulary) |
| `spans` | the learner's words that are wrong |
| `reference` | a correct, natural version at the learner's TOPIK level |
| `review.status` | draft → approved / fixed / removed by a Korean expert |

What the set covers: 반말 to strangers, clerks, elders and seniors; 당신 / 너 / 나 to superiors; missing -(으)시- (가요 → 가세요, 마셔요 → 드세요); honouring yourself (제 성함, 두 분이에요, 드시고 갈게요); missing humble forms (줄게요 → 드리겠습니다, 물어보다 → 여쭤보다); flat refusals and commands; 수고하세요 and 미안해요 to a boss; particles, contractions and spelling (되요, 할께요, 어젯밤). 44 messages are correct, including traps for over-flagging: 나 and 너 between friends who agreed on 반말, 해요체 with a café clerk, short answers.

**Labels are drafted, not yet expert-checked.** An AI drafted them; a Korean teacher must review them before the numbers are quoted. The report always prints how many cases are approved, and `--approved-only` scores only those.

### Reviewing the labels (no coding)

```bash
npm run eval:review -- export review.xlsx     # one row per message, with dropdowns and a "How to review" sheet
# the reviewer fixes any yellow cell that's wrong and sets YOUR VERDICT to approve / edited / remove
npm run eval:review -- import review.xlsx     # writes the verdicts and fixed labels back into cases.json
```

## What is compared

| System | What it is |
|---|---|
| Rules only | the deterministic pre-check in `server/roleplay/korean.js` (no LLM, free). It is what learners see if the critic call fails, so it is the baseline any model has to beat. |
| `claude-haiku-5-5` | the production critic prompt and JSON schema (`runCritic` in `server/roleplay/agent.js`) on Haiku 5.5 |
| `claude-sonnet-5-5` | the same, on Sonnet 5.5 (the app's current default) |

The models get exactly what they get in the app: the scenario, the previous line, the learner's message and the pre-check hints.

## Metrics

- **Error detection**: did the critic flag the message (any issue, severity above none, or a false yes/no) when the label says it has a problem? Accuracy, precision, recall, F1, and the **false-alarm rate** on correct messages (nagging learners about fine sentences is its own failure).
- **Issue categories**: the 12 issue types are grouped into 6 categories (grammar, speech level, honorific, address term, politeness, naturalness) and scored as multi-label micro precision / recall / F1, plus recall per category.
- **Problem words quoted**: share of the labelled wrong words that appear in one of the critic's quotes.
- **Agreement** on `grammatical`, `socially_appropriate` and `severity`.
- **Acceptable corrections**: an LLM judge (Claude Opus 5.5 by default, a different and stronger model than the two being compared, and blind to which one wrote the correction) gets the situation, the learner's message, the reference problems and correction, and the critic's `natural_alternative`, and decides whether a Korean teacher would accept it: fixes every real problem, keeps the meaning, right register, no new errors, natural. A message with a problem but no correction counts as unacceptable.
- **Cost and speed**: tokens from the API's `usage`, priced with the same table the app logs with (`server/roleplay/telemetry.js`); wall-clock latency per note, p50 and p95.
- **Uncertainty**: 95% bootstrap intervals over cases, and a **paired** bootstrap of Sonnet minus Haiku on the same cases. With ~100 cases, a difference of a few points is noise; the report says so when the interval crosses 0.

## Run it

You need an Anthropic API key with credit (platform.claude.com → Billing), or `ant auth login`.

```bash
npm install
ANTHROPIC_API_KEY=sk-ant-... npm run eval:critic
```

Windows PowerShell: `$env:ANTHROPIC_API_KEY="sk-ant-..."; npm run eval:critic`

Results go to `eval/roleplay-critic/results/<date>/`: `report.md` (the table), `summary.json` (every number) and `raw.jsonl` (every note and judge verdict, to read the disagreements). It makes about 97 × 2 critic calls plus about 53 × 2 judge calls: roughly **$2 to $4** in total at list prices (almost all of it Sonnet and the Opus judge; Haiku is a few cents), and 3 to 5 minutes.

Options: `--models claude-haiku-5-5,claude-sonnet-5-5` · `--judge claude-opus-5-5` (or `off`) · `--approved-only` · `--limit 10` · `--ids rp001,rp002` · `--concurrency 4`.

To try the plumbing without a key, start `node tools/mock-claude.js` and run with `ANTHROPIC_BASE_URL=http://localhost:4010 ANTHROPIC_API_KEY=mock`. The report is then marked **MOCK** and only the rules row is real.

## Results

Rules-only baseline (real, no API needed; labels not yet expert-reviewed):

| | Rules only |
|---|---|
| Error detection accuracy | 73.2% (95% CI 64–82%) |
| Precision / recall | 91% / 57% |
| False alarms on correct messages | 6.8% (3 of 44) |
| Recall: grammar / speech level / honorific / politeness | 0% / 57% / 37% / 53% |

The rules are precise but miss almost half the problems, and all grammar slips. The eval also found two rule bugs that nag correct learners: the forbidden term 안녕 matches inside 안녕하십니까, and a sentence ending in the vocative 할머니 is read as a 반말 ending (-니).

Haiku 5.5 vs Sonnet 5.5: **not run yet** (needs an API key with credit). Paste the table from `results/<date>/report.md` here after the first real run, and state how many labels were expert-approved.

## Limits

- ~100 hand-written messages, not real learner traffic. Once the role-play beta has users, add messages from `npm run admin -- rp-export` (especially notes learners rated 👎) to the set.
- One reference label per message; real teachers sometimes disagree. Cases a reviewer marks `remove` are dropped rather than forced.
- The correction judge is itself a model. Spot-check its verdicts in `raw.jsonl`, and if possible have the Korean reviewer grade a sample of corrections too, to report judge–human agreement.
- Each case is run once. Model output varies run to run; for a final number, run twice and report both.
