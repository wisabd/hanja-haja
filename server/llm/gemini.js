// Google Gemini through the Gemini API's own generateContent endpoint (not the OpenAI-compatible layer), so the
// app's JSON schema goes in as responseJsonSchema and Gemini enforces it. Thought parts are left out of the answer;
// thinking tokens are counted as output, which is how Google bills them.
import { ProviderError, apiKey, contentText, sanitizeSchema, systemText, thinking } from "./util.js";

const KEYS = ["GEMINI_API_KEY", "GOOGLE_API_KEY"];

// Gemini 2.5 takes a thinking budget; Gemini 3 and later take a thinking level
function thinkingConfig(model) {
  const t = thinking();
  if (t === "default") return undefined;
  if (/gemini-2\.5/.test(model)) return { thinkingBudget: t === "off" ? 0 : { low: 1024, medium: 4096, high: 16384 }[t] ?? -1 };
  return { thinkingLevel: t === "off" ? "minimal" : t };
}

function request(params, model) {
  const schema = params.output_config?.format?.schema;
  const contents = [];
  for (const m of params.messages || []) {
    const role = m.role === "assistant" ? "model" : "user";
    const text = contentText(m.content);
    const last = contents[contents.length - 1];
    if (last?.role === role) last.parts[0].text += "\n\n" + text;   // Gemini wants turns to alternate
    else contents.push({ role, parts: [{ text }] });
  }
  const generationConfig = { maxOutputTokens: params.max_tokens };
  if (schema) Object.assign(generationConfig, { responseMimeType: "application/json", responseJsonSchema: sanitizeSchema(schema, ["additionalProperties"]) });
  const tc = thinkingConfig(model);
  if (tc) generationConfig.thinkingConfig = tc;
  return { systemInstruction: { parts: [{ text: systemText(params.system) }] }, contents, generationConfig };
}

export default {
  name: "Gemini",
  defaultModel: "gemini-3.8-flash",
  keyNames: KEYS,
  async call(params, model) {
    const key = apiKey(KEYS);
    if (!key) throw Object.assign(new ProviderError("no key"), { notConfigured: true });
    const base = (process.env.LLM_BASE_URL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
    const r = await fetch(`${base}/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(request(params, model)),
      signal: AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS) || 120_000),
    });
    const raw = await r.text();
    if (!r.ok) throw new ProviderError(`Gemini returned ${r.status}: ${raw.slice(0, 300)}`, { status: r.status === 400 && /API key not valid/i.test(raw) ? 401 : r.status, body: raw });
    const json = JSON.parse(raw);
    const cand = json.candidates?.[0] || {};
    const text = (cand.content?.parts || []).filter((p) => p.text && !p.thought).map((p) => p.text).join("");
    const blocked = !!json.promptFeedback?.blockReason || ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"].includes(cand.finishReason);
    const u = json.usageMetadata || {};
    const cached = u.cachedContentTokenCount || 0;
    return {
      model: json.modelVersion || model,
      content: [{ type: "text", text: text.trim() }],
      stop_reason: blocked ? "refusal" : cand.finishReason === "MAX_TOKENS" ? "max_tokens" : "end_turn",
      usage: {
        input_tokens: Math.max(0, (u.promptTokenCount || 0) - cached),
        output_tokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0),
        cache_read_input_tokens: cached, cache_creation_input_tokens: 0,
      },
    };
  },
};
