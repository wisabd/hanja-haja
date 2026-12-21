// The providers this branch can route Role-play and Real-life scenarios to (see server/llm/index.js).
// This is the Alibaba Qwen branch of the model comparison: Alibaba Qwen is the default, LLM_PROVIDER=anthropic goes back to Claude.
import qwen from "./qwen.js";

export const DEFAULT_PROVIDER = "qwen";
export const PROVIDERS = { qwen };
