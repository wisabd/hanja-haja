// The providers this branch can route Role-play and Real-life scenarios to (see server/llm/index.js).
// This is the OpenAI GPT branch of the model comparison: OpenAI GPT is the default, LLM_PROVIDER=anthropic goes back to Claude.
import openai from "./openai.js";

export const DEFAULT_PROVIDER = "openai";
export const PROVIDERS = { openai };
