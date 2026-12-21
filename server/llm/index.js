// Route Role-play and Real-life scenarios to a model from another provider, so the same prompts can be compared
// across models (eval/golden). Everything else ("Explain my mistake") stays on Claude.
//
// The rest of the app speaks one request shape: the Anthropic Messages API (system, messages, max_tokens,
// output_config.format = JSON schema). callClaude (server/claude.js) asks route(what) whether a call goes
// elsewhere; if so, the provider's adapter translates the request, calls the provider over plain fetch,
// and translates the answer back to an Anthropic-shaped response ({ content: [{ type: "text", text }], usage,
// model, stop_reason }), so the agents, the logging and the cost table don't change.
//
// Settings (env):
//   LLM_PROVIDER     which provider these steps use (this branch's default below; "anthropic" = Claude as before)
//   LLM_MODEL        the model for the characters, the director and the level rewrite
//   LLM_COACH_MODEL  the model for the etiquette coach, "Help me say it" and the wrap-up (default LLM_MODEL)
//   LLM_STEPS        which calls go to the provider, by the start of their name (default "roleplay,scene").
//                    E.g. "roleplay persona,scene character,scene director" compares only the characters and
//                    keeps the coach on Claude.
//   LLM_API_KEY      the key (or the provider's own variable, e.g. OPENAI_API_KEY), LLM_BASE_URL to point it at a
//                    mock (node tools/mock-claude.js) or a self-hosted server
//   LLM_THINKING     default | off | low | medium | high: reasoning effort, for providers that have it
import { PROVIDERS, DEFAULT_PROVIDER } from "./providers.js";

export const PROVIDER = String(process.env.LLM_PROVIDER || DEFAULT_PROVIDER).trim().toLowerCase();
const STEPS = String(process.env.LLM_STEPS || "roleplay,scene").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const COACH_STEPS = ["roleplay critic", "roleplay hint", "roleplay wrap-up"];

if (PROVIDER !== "anthropic" && !PROVIDERS[PROVIDER]) {
  console.warn(`LLM_PROVIDER=${PROVIDER} is not known on this branch (known: anthropic, ${Object.keys(PROVIDERS).join(", ")}); using Claude.`);
}

export const provider = PROVIDER !== "anthropic" ? PROVIDERS[PROVIDER] || null : null;

// The provider and model for one call, or null to keep it on Claude
export function route(what) {
  if (!provider) return null;
  const w = String(what || "").toLowerCase();
  if (!STEPS.some((s) => w.startsWith(s))) return null;
  const base = process.env.LLM_MODEL || provider.defaultModel;
  const model = COACH_STEPS.some((s) => w.startsWith(s)) ? process.env.LLM_COACH_MODEL || base : base;
  return { provider, model };
}

// For the role-play picker and logs: what the characters and the coach run on
export function describe() {
  if (!provider) return null;
  const base = process.env.LLM_MODEL || provider.defaultModel;
  return { provider: provider.name, model: base, coachModel: process.env.LLM_COACH_MODEL || base, steps: STEPS };
}

export { ProviderError, thinking } from "./util.js";
