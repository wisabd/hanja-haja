// Naver HyperCLOVA X on CLOVA Studio, through its OpenAI-compatible API (https://clovastudio.stream.ntruss.com/v1/openai).
// Structured outputs work on HCX-007 only, and only with reasoning off (reasoning_effort "none"); its schema subset
// doesn't list additionalProperties, so that keyword is removed. With HCX-005 or HCX-DASH-002 the adapter steps down
// to JSON in the prompt by itself.
import { openAICompatible } from "./openai-compat.js";
import { thinking } from "./util.js";

export default openAICompatible({
  name: "HyperCLOVA X",
  defaultModel: "HCX-007",
  baseUrl: "https://clovastudio.stream.ntruss.com/v1/openai",
  keyNames: ["CLOVASTUDIO_API_KEY"],
  schemaMode: "json_schema",
  dropSchemaKeys: ["additionalProperties"],
  extraBody: (params, model, schemaMode) => {
    const t = thinking();
    if (params.output_config?.format && schemaMode === "json_schema") return { reasoning_effort: "none" };
    return t === "default" ? {} : { reasoning_effort: t === "off" ? "none" : t };
  },
});
