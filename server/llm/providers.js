// The providers this branch can route Role-play and Real-life scenarios to (see server/llm/index.js).
// This is the Naver HyperCLOVA X branch of the model comparison: Naver HyperCLOVA X is the default, LLM_PROVIDER=anthropic goes back to Claude.
import hyperclova from "./hyperclova.js";

export const DEFAULT_PROVIDER = "hyperclova";
export const PROVIDERS = { hyperclova };
