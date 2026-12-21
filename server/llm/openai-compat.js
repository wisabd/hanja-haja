// One adapter for every provider with an OpenAI-style /chat/completions endpoint (OpenAI itself, Qwen on Alibaba
// Model Studio, EXAONE on FriendliAI or a self-hosted vLLM/Ollama server, HyperCLOVA X on CLOVA Studio).
// Each provider file passes its quirks: base URL, key names, how it takes a JSON schema, extra body fields.
import { ProviderError, apiKey, contentText, sanitizeSchema, schemaInstruction, stripThinking, systemText } from "./util.js";

// options:
//   name, defaultModel, baseUrl, keyNames      who and where
//   schemaMode   "json_schema" (strict structured output) | "json_object" (JSON mode + schema in the prompt) | "prompt"
//   dropSchemaKeys   JSON-schema keywords this provider rejects
//   maxTokensField   "max_tokens" | "max_completion_tokens"
//   extraBody(params, model)   provider-specific fields (thinking switches ...)
export function openAICompatible(options) {
  const o = { schemaMode: "json_schema", dropSchemaKeys: [], maxTokensField: "max_tokens", extraBody: () => ({}), ...options };
  let mode = o.schemaMode;   // downgraded once if the endpoint rejects json_schema

  function body(params, model, schemaMode) {
    const schema = params.output_config?.format?.schema;
    let system = systemText(params.system);
    if (schema && schemaMode !== "json_schema") system += schemaInstruction(schema);
    const messages = [{ role: "system", content: system }, ...(params.messages || []).map((m) => ({ role: m.role, content: contentText(m.content) }))];
    const b = { model, messages, [o.maxTokensField]: params.max_tokens, ...o.extraBody(params, model, schemaMode) };
    if (schema && schemaMode === "json_schema") b.response_format = { type: "json_schema", json_schema: { name: "answer", strict: true, schema: sanitizeSchema(schema, o.dropSchemaKeys) } };
    else if (schema && schemaMode === "json_object") b.response_format = { type: "json_object" };
    return b;
  }

  async function post(b) {
    const key = apiKey(o.keyNames);
    if (!key) throw Object.assign(new ProviderError("no key"), { notConfigured: true });
    const base = (process.env.LLM_BASE_URL || o.baseUrl).replace(/\/+$/, "");
    const r = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}`, ...(o.headers || {}) },
      body: JSON.stringify(b),
      signal: AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS) || 120_000),
    });
    const text = await r.text();
    if (!r.ok) throw new ProviderError(`${o.name} returned ${r.status}: ${text.slice(0, 300)}`, { status: r.status, body: text });
    return JSON.parse(text);
  }

  return {
    name: o.name,
    defaultModel: o.defaultModel,
    keyNames: o.keyNames,
    async call(params, model) {
      // Some endpoints (or some models behind them) don't take strict json_schema, or JSON mode at all: step down
      // json_schema → json_object → schema in the prompt, once, and keep the working mode for later calls
      let json;
      for (;;) {
        try { json = await post(body(params, model, mode)); break; }
        catch (err) {
          const next = { json_schema: "json_object", json_object: "prompt" }[mode];
          if (err.status === 400 && next && params.output_config?.format && /response_format|json_schema|json_object|schema|structured/i.test(err.body)) {
            console.warn(`${o.name}: ${mode} was rejected, using ${next === "prompt" ? "the schema in the prompt" : "JSON mode with the schema in the prompt"} from now on.`);
            mode = next;
          } else throw err;
        }
      }
      const choice = json.choices?.[0] || {};
      const u = json.usage || {};
      const cached = u.prompt_tokens_details?.cached_tokens || 0;
      return {
        model: json.model || model,
        content: [{ type: "text", text: stripThinking(choice.message?.content) }],
        stop_reason: choice.finish_reason === "length" ? "max_tokens" : choice.finish_reason === "content_filter" ? "refusal" : "end_turn",
        usage: { input_tokens: Math.max(0, (u.prompt_tokens || 0) - cached), output_tokens: u.completion_tokens || 0, cache_read_input_tokens: cached, cache_creation_input_tokens: 0 },
      };
    },
  };
}
