// Alibaba Qwen on Model Studio (DashScope), through its OpenAI-compatible mode. The international (Singapore)
// endpoint is the default; a workspace endpoint (https://<workspace>.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1)
// or the China one goes in LLM_BASE_URL. Qwen's hybrid models think unless enable_thinking is false, and
// structured output needs thinking off, so it is off unless LLM_THINKING turns it on for a plain-text call.
import { openAICompatible } from "./openai-compat.js";
import { thinking } from "./util.js";

export default openAICompatible({
  name: "Qwen",
  defaultModel: "qwen3.7-plus",
  baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
  keyNames: ["DASHSCOPE_API_KEY"],
  schemaMode: "json_schema",
  extraBody: (params) => {
    const t = thinking();
    const on = t !== "default" && t !== "off" && !params.output_config?.format;
    return { enable_thinking: on };
  },
});
