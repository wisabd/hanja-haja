# Simulated group conversations

**Simulated data: no real learner wrote any of this.** The Real-life scenarios feature (`server/scenes/`) has no users yet, so these invented learners stand in for them when comparing language models. Claude drafted the learner messages, the labels and the example replies. Say so wherever results are quoted, and have a Korean teacher check the set first.

## What is in it

| File | What |
|---|---|
| `conversations.json` | 24 conversations, 6 per scene, 9 to 11 learner messages each: 244 messages |
| `personas.json` | 8 invented learners, TOPIK 2 to 4, with their style and assumed typical mistakes |
| `cases.js` | turns each learner message into a test case in the format of `eval/golden/scenes.json` |
| `validate.js` | `npm run sim:validate`: checks the data, and how the app's own rules do on it |
| `review_xlsx.py` | writes a spreadsheet for the Korean reviewer |

Labels per learner message, and the metric each one supports:

| Label | Metric |
|---|---|
| `coach`: mistake or not, type, wrong words, correction (48 with a mistake, 192 fine, 4 not scored) | coach precision, recall, F1 |
| 36 of the fine messages are tagged `trap:*`: they look wrong but are right (반말 to a close friend) | false alarms |
| `to`: who is addressed; 33 are questions to everyone | does the right person answer |
| `must`, allowed speech levels, example `lines` | the judge's rating, speech-level check |
| `fact` and `recall`: the learner states something, then asks about it later (24 questions) | memory over a conversation |
| `scene_done` on the last message | does the scene end at the right time |

## Two ways to run it

```bash
npm run golden:compare -- --set simulated --model anthropic:claude-haiku-5-5          # same scripted history for every model
npm run golden:compare -- --set simulated --live --model anthropic:claude-haiku-5-5   # each model continues its own conversation
npm run golden:report -- eval/golden/results/simulated-live-*.json
# options: --conversations sim-h1,sim-c2   --judge none
```

- **Scripted history** gives every model exactly the same moments. Use it for the coach. Its history was written by Claude, which could help a model that writes like Claude.
- **Live** sends the same learner messages, but the history is the model's own replies. Use it for the characters, the director and memory. The learner's messages are fixed, so now and then one will not quite fit what a character has just said.

The runs call paid APIs. `tools/mock-claude.js` gives a free dry run.

## Known limits

- The set can show which model does better on these conversations. It cannot show what real learners do, or whether they like the app.
- 48 mistakes is enough to see large differences in coach recall, not small ones. Use it together with the 28 in `eval/golden`.
- The characters see only the last 14 messages (`transcriptOf` in `server/scenes/swarm.js`). In the scripted history, 7 of the 24 memory questions ask about something said before that, so no model can answer them except by luck. The report counts them separately.
- The app's rule for who is being addressed gets 192 of 211 right. The comparison passes the labelled person instead, so that this does not count against a model.
- The learners' mistakes are assumptions, not statistics about speakers of any language.
