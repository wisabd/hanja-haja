// The providers this branch can route Role-play and Real-life scenarios to (see server/llm/index.js).
// This is the LG EXAONE branch of the model comparison: LG EXAONE is the default, LLM_PROVIDER=anthropic goes back to Claude.
import exaone from "./exaone.js";

export const DEFAULT_PROVIDER = "exaone";
export const PROVIDERS = { exaone };
