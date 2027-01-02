# Simulated group conversations

**Simulated data: no real learner wrote any of this.** The Real-life scenarios feature (`server/scenes/`) has no users yet, so these invented learners stand in for them when comparing language models. Claude drafted the learner messages, the labels and the example replies. Say so wherever results are quoted, and have a Korean teacher check the set first.

## What is in it

| File | What |
|---|---|
| `conversations.json` | 152 conversations, 38 per scene: 1,012 learner messages. 24 are long (9 to 11 messages) and 128 are short (6) |
| `personas.json` | 8 invented learners, TOPIK 2 to 4, with their style and assumed typical mistakes |
| `cases.js` | turns each learner message into a test case in the format of `eval/golden/scenes.json` |
| `validate.js` | `npm run sim:validate`: checks the data, and how the app's own rules do on it |
| `power.js` | `npm run sim:power`: the smallest difference between models the set can detect |
| `review_xlsx.py` | writes a spreadsheet for the Korean reviewer |

Labels per learner message, and the metric each one supports:

| Label | Metric |
|---|---|
| `coach`: mistake or not, type, wrong words, correction (299 with a mistake, 709 fine, 4 not scored) | coach precision, recall, F1 |
| 165 of the fine messages are tagged `trap:*`: they look wrong but are right (반말 to a close friend) | false alarms |
| `to`: who is addressed; 75 are questions to everyone | does the right person answer |
| `must`, allowed speech levels, example `lines` | the judge's rating, speech-level check |
| `fact` and `recall`: the learner states something, then asks about it later (124 questions) | memory over a conversation |
| `scene_done` on the last message of 29 conversations | does the scene end at the right time |

## Two ways to run it

```bash
npm run golden:compare -- --set simulated --model anthropic:claude-haiku-5-5          # same scripted history for every model
npm run golden:compare -- --set simulated --live --model anthropic:claude-haiku-5-5   # each model continues its own conversation
npm run golden:report -- eval/golden/results/simulated-live-*.json
# options: --conversations sim-h1,sim-c2   --judge none
```

- **Scripted history** gives every model exactly the same moments. Use it for the coach. Its history was written by Claude, which could help a model that writes like Claude.
- **Live** sends the same learner messages, but the history is the model's own replies. Use it for the characters, the director and memory. The learner's messages are fixed, so now and then one will not quite fit what a character has just said.

Repeating a run does not replace more cases: it shows how much a model varies, not how it does on new messages.

## Is it big enough?

The size comes from a power calculation (`npm run sim:power`) for three models against a first one, with an 80% chance of finding a real difference and the significance level divided by three (0.05 / 3).

| Metric | Messages | Smallest difference it can find | With the first 244 messages |
|---|---|---|---|
| Coach: mistakes caught | 299 | 9 to 12 points | 21 to 26 |
| Coach: false alarms | 709 | 5 to 6 points | 9 to 11 |
| Right speech level | 1,012 | 5 points | 9 to 11 |
| Pass rate | 1,012 | 6 to 8 points | 13 to 16 |
| Memory | 117 | 16 to 19 points | about 40 |

- These rest on two assumptions: how often two models disagree (a low and a 1.5 times higher value per metric, listed in `power.js`) and how alike answers inside one conversation are (0.05; at 0.15 the figures grow by up to 1.5 points). Replace both after the first real run.
- Messages in one conversation are not independent, so `report.js` resamples whole conversations, and widens the paired intervals when several models are compared.
- New conversations have new situations. `validate.js` rejects messages that are nearly the same.
- Statistical size says nothing about correctness: wrong labels stay wrong at any size.
- A significant result holds for these four scenes and eight invented learners, all written by one AI, not for real learners.

The runs call paid APIs. `tools/mock-claude.js` gives a free dry run.

## Known limits

- The set can show which model does better on these conversations. It cannot show what real learners do, or whether they like the app.
- Slip types are uneven (104 speech level, 93 honorific, 8 set phrase), so per-type scores are only meaningful for the big ones.
- The characters see only the last 14 messages (`transcriptOf` in `server/scenes/swarm.js`). In the scripted history, 7 of the 124 memory questions ask about something said before that, so no model can answer them except by luck. The report counts them separately.
- The app's rule for who is being addressed gets 895 of 937 right. The comparison passes the labelled person instead, so that this does not count against a model.
- The learners' mistakes are assumptions, not statistics about speakers of any language.
