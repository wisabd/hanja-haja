// LG AI Research's EXAONE, served by FriendliAI (LG's API partner) through its OpenAI-compatible Serverless API.
// The same adapter works for EXAONE on a Friendli dedicated endpoint (LLM_BASE_URL=https://api.friendli.ai/dedicated/v1,
// LLM_MODEL=<endpoint id>) or self-hosted with vLLM / Ollama (LLM_BASE_URL=http://localhost:8000/v1, LLM_MODEL=<served name>,
// LLM_API_KEY=anything). EXAONE's reasoning mode is switched by the chat template (enable_thinking), off by default here.
import { openAICompatible } from "./openai-compat.js";
import { thinking } from "./util.js";

export default openAICompatible({
  name: "EXAONE",
  defaultModel: "LGAI-EXAONE/K-EXAONE-2.0-750B-A37B",
  baseUrl: "https://api.friendli.ai/serverless/v1",
  keyNames: ["FRIENDLI_TOKEN"],
  schemaMode: "json_schema",
  extraBody: () => {
    const t = thinking();
    return { chat_template_kwargs: { enable_thinking: t !== "default" && t !== "off" } };
  },
});
