# Running Role-play and Real-life scenarios on other models

> **This branch: LG EXAONE.** Role-play and Real-life scenarios run on `LGAI-EXAONE/K-EXAONE-2.0-750B-A37B` by default (`server/llm/exaone.js`). Set `FRIENDLI_TOKEN` (from friendli.ai → Personal settings → API keys) and start the app; `LLM_PROVIDER=anthropic` goes back to Claude. Other models to try with `LLM_MODEL`: a Friendli dedicated endpoint id, or the name your own vLLM / Ollama server serves EXAONE 4.0 under (with LLM_BASE_URL). Free test against the mock: `node tools/mock-claude.js`, then `LLM_BASE_URL=http://localhost:4010/v1 LLM_API_KEY=mock npm run golden:smoke`.

The app's conversation features run on Claude by default. For the model comparison, each of these branches wires **Role-play** (character, etiquette coach, hints, wrap-up) and **Real-life scenarios** (director and characters) to one other provider. Everything else, including "Explain my mistake", stays on Claude.

| Branch | Provider | Default model | Key |
|---|---|---|---|
| `openai-gpt` | OpenAI GPT | `gpt-5.4-mini` | `OPENAI_API_KEY` |
| `gemini` | Google Gemini | `gemini-3.8-flash` | `GEMINI_API_KEY` |
| `qwen` | Alibaba Qwen (Model Studio) | `qwen3.7-plus` | `DASHSCOPE_API_KEY` |
| `exaone` | LG EXAONE (FriendliAI, or your own server) | `LGAI-EXAONE/K-EXAONE-2.0-750B-A37B` | `FRIENDLI_TOKEN` |
| `hyperclova-x` | Naver HyperCLOVA X (CLOVA Studio) | `HCX-007` | `CLOVASTUDIO_API_KEY` |

The default model names come from the providers' price lists in mid-December 2026. Check them in the provider's console before a run, and set `LLM_MODEL` if they have changed.

## How it works

`server/claude.js` is still the one place the app calls a model. Before each call it asks `server/llm/index.js` whether this step goes to another provider. If it does, the provider's adapter (`server/llm/<provider>.js`) translates the request and calls the provider with plain `fetch`, with no new packages. It then translates the answer back into the shape the rest of the app already reads. The prompts, the JSON schemas, the level guard, the logging and the cost table stay the same, so a comparison changes only the model.

- **Structured output.** The app asks for JSON that matches a schema. Each adapter uses the provider's own way of enforcing it: OpenAI and Qwen strict `json_schema`, Gemini `responseJsonSchema`, HyperCLOVA X `json_schema` on HCX-007. If an endpoint rejects strict schemas, the adapter switches once to JSON mode with the schema in the prompt.
- **Thinking.** Reasoning is off or minimal by default, because role-play turns are short and latency matters. `LLM_THINKING=low|medium|high` turns it on where the provider has it.
- **Cost.** The adapters report tokens like Claude does. Each branch adds its models' list prices to the cost table (`server/roleplay/telemetry.js`). A model with no price is logged at $0 with a warning, so add it with `ROLEPLAY_PRICES`.

## Settings

```bash
LLM_PROVIDER=openai           # this branch's provider is the default; "anthropic" goes back to Claude
LLM_MODEL=gpt-5.4-mini        # characters, director, level rewrite
LLM_COACH_MODEL=              # etiquette coach, "Help me say it", wrap-up (default LLM_MODEL)
LLM_STEPS=roleplay,scene      # which calls go to the provider. "roleplay persona,scene" keeps the coach on Claude
LLM_THINKING=default          # off | low | medium | high
OPENAI_API_KEY=...            # or LLM_API_KEY
# LLM_BASE_URL=               # a mock, a proxy or a self-hosted OpenAI-compatible server
```

## Try it without a key

```bash
node tools/mock-claude.js       # answers OpenAI-style and Gemini requests too
LLM_BASE_URL=http://localhost:4010/v1 LLM_API_KEY=mock npm run golden:smoke   # Gemini: http://localhost:4010/v1beta
```

## Check a real key (a few cents)

```bash
npm run golden:smoke                        # 2 role-play cases + 1 group case from eval/golden, hard checks on every line
npm run golden:smoke -- rp019 sc-c07 rp006  # any cases by id
```

The full comparison (every golden case, judge scores, cost and latency per model) is the next step. See `eval/golden/README.md`.
