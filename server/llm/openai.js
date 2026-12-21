// OpenAI GPT through the Chat Completions API, with strict Structured Outputs (response_format json_schema).
// The app's schemas already meet strict mode's rules (every property required, additionalProperties false).
// GPT reasoning models take max_completion_tokens (it covers reasoning tokens too) and reasoning_effort.
import { openAICompatible } from "./openai-compat.js";
import { thinking } from "./util.js";

export default openAICompatible({
  name: "OpenAI",
  defaultModel: "gpt-5.4-mini",
  baseUrl: "https://api.openai.com/v1",
  keyNames: ["OPENAI_API_KEY"],
  schemaMode: "json_schema",
  maxTokensField: "max_completion_tokens",
  // Only sent when LLM_THINKING is set, because non-reasoning models reject the field
  extraBody: () => {
    const t = thinking();
    return t === "default" ? {} : { reasoning_effort: t === "off" ? "none" : t };
  },
});
