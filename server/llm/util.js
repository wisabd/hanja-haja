// Helpers the provider adapters share.
export class ProviderError extends Error {
  constructor(message, { status = 0, body = "" } = {}) { super(message); this.status = status; this.body = body; }
}

export const thinking = () => String(process.env.LLM_THINKING || "default").trim().toLowerCase();

// ------------------------------------------------- shared request helpers
export const systemText = (system) => typeof system === "string" ? system : (system || []).map((b) => b.text || "").join("\n\n");
export const contentText = (content) => typeof content === "string" ? content : (content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n\n");

// For providers without schema-constrained output: the schema goes into the prompt instead
export const schemaInstruction = (schema) =>
  `\n\nAnswer with ONE JSON object only, no other text and no code fence. It must match this JSON schema:\n${JSON.stringify(schema)}`;

// Reasoning models sometimes print their thinking in the answer text; the app only wants the JSON
export const stripThinking = (text) => String(text || "").replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^```(?:json)?\s*|\s*```$/g, "").trim();

// Remove JSON-schema keywords a provider rejects (recursively)
export function sanitizeSchema(schema, drop = []) {
  if (Array.isArray(schema)) return schema.map((s) => sanitizeSchema(s, drop));
  if (!schema || typeof schema !== "object") return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) if (!drop.includes(k)) out[k] = sanitizeSchema(v, drop);
  return out;
}

export function apiKey(names) {
  for (const n of ["LLM_API_KEY", ...names]) if (process.env[n]) return process.env[n];
  return null;
}
