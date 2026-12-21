// The providers this branch can route Role-play and Real-life scenarios to (see server/llm/index.js).
// This is the Google Gemini branch of the model comparison: Google Gemini is the default, LLM_PROVIDER=anthropic goes back to Claude.
import gemini from "./gemini.js";

export const DEFAULT_PROVIDER = "gemini";
export const PROVIDERS = { gemini };
