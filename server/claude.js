// One place that talks to the Claude API, shared by "Explain my mistake" and the role-play coach.
// - Reads ANTHROPIC_API_KEY (or an `ant auth login` profile); ANTHROPIC_BASE_URL points it at a mock for testing.
// - Asks for Anthropic's server-side fallback when a safety classifier declines, and retries without it
//   on accounts that don't accept the parameter.
// - Turns API errors into a sentence the learner (or the owner) can act on.
import Anthropic from "@anthropic-ai/sdk";
import { logAiCall } from "./research.js";
import { route } from "./llm/index.js";

export const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";

let client = null;
const getClient = () => (client ||= new Anthropic());

export class NotConfiguredError extends Error {}

export async function callClaude(params, { what = "request" } = {}) {
  const other = route(what);   // Role-play / scenes on another provider's model (server/llm), for model comparisons
  if (other) return callOther(other, params, what);
  const model = params.model || MODEL;
  const t0 = performance.now();
  let res;
  try {
    try {
      res = await getClient().beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
    } catch (err) {
      if (err instanceof Anthropic.BadRequestError && /fallback/i.test(err.message)) res = await getClient().messages.create(params);
      else throw err;
    }
  } catch (err) {
    logAiCall({ feature: what, model, latencyMs: performance.now() - t0, error: err.message || String(err) });
    console.error(`${what} failed (${err.constructor?.name}${err.status ? " " + err.status : ""}):`, err.message);
    if (err instanceof Anthropic.CredentialsError || (err instanceof Error && /api ?key|apiKey|authToken/i.test(err.message) && !err.status))
      throw new NotConfiguredError("Add ANTHROPIC_API_KEY to .env (or Render → Environment) and restart the server to turn this on.");
    const msg = String(err.message || "");
    let reason = null;
    if (err instanceof Anthropic.AuthenticationError) reason = "The Anthropic API key was rejected. Create a new key, paste it into .env (or Render → Environment) and restart the server.";
    else if (err instanceof Anthropic.PermissionDeniedError) reason = "This API key isn't allowed to use the model. Check the key's workspace in the Console, or set CLAUDE_MODEL.";
    else if (err instanceof Anthropic.NotFoundError) reason = `The model "${model}" isn't available to this account. Set CLAUDE_MODEL (for example claude-sonnet-5-5) and restart.`;
    else if (/credit balance/i.test(msg)) reason = "The Anthropic account has no credit left. Add credit under Billing at platform.claude.com, then try again.";
    else if (err instanceof Anthropic.RateLimitError) reason = "Too many requests right now (rate limit). Wait a minute and try again.";
    else if (err instanceof Anthropic.BadRequestError) reason = `Claude rejected the request: ${msg.slice(0, 300)}`;
    else if (err instanceof Anthropic.APIConnectionError) reason = "The server couldn't reach the Anthropic API. Check the internet connection, firewall or proxy.";
    if (reason) throw Object.assign(new Error(reason), { expose: true, status: 502, retry: !(err instanceof Anthropic.AuthenticationError) });
    throw err;
  }
  logAiCall({ feature: what, model: res.model || model, usage: res.usage, latencyMs: performance.now() - t0, error: res.stop_reason === "refusal" ? "refusal" : null });
  if (res.stop_reason === "refusal") throw Object.assign(new Error("Claude declined this request."), { expose: true, status: 502 });
  return res;
}

// The same contract as above for a model from another provider: an Anthropic-shaped response, logged the same way
async function callOther({ provider, model }, params, what) {
  const t0 = performance.now();
  let res;
  try {
    res = await provider.call(params, model);
  } catch (err) {
    logAiCall({ feature: what, model, latencyMs: performance.now() - t0, error: err.message || String(err) });
    console.error(`${what} failed (${provider.name} ${model}${err.status ? " " + err.status : ""}):`, err.message);
    if (err.notConfigured) throw new NotConfiguredError(`Add ${provider.keyNames[0]} (or LLM_API_KEY) to .env (or Render → Environment) and restart the server to use ${provider.name}, or set LLM_PROVIDER=anthropic to go back to Claude.`);
    const s = err.status;
    const reason = s === 401 || s === 403 ? `The ${provider.name} API key was rejected. Check ${provider.keyNames[0]} and restart.`
      : s === 404 ? `The model "${model}" isn't available on ${provider.name}. Set LLM_MODEL to a model your account can use.`
      : s === 429 ? `${provider.name} says too many requests or no credit left (429). Wait a minute, or check the account's billing.`
      : s === 400 ? `${provider.name} rejected the request: ${String(err.message).slice(0, 300)}`
      : err.name === "TimeoutError" || err.name === "AbortError" || err instanceof TypeError ? `The server couldn't reach ${provider.name} in time. Check the network or LLM_BASE_URL.`
      : s ? `${provider.name} failed (${s}). Try again in a moment.` : null;
    if (reason) throw Object.assign(new Error(reason), { expose: true, status: 502, retry: !(s === 401 || s === 403) });
    throw err;
  }
  logAiCall({ feature: what, model: res.model || model, usage: res.usage, latencyMs: performance.now() - t0, error: res.stop_reason === "refusal" ? "refusal" : null });
  if (res.stop_reason === "refusal") throw Object.assign(new Error(`${provider.name} declined this request.`), { expose: true, status: 502 });
  return res;
}

export const textOf = (res) => res.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();

// For requests sent with output_config.format (JSON schema): the reply is one JSON text block.
export function jsonOf(res) {
  const t = textOf(res);
  try { return JSON.parse(t); }
  catch {
    const m = t.match(/\{[\s\S]*\}/);   // tolerate stray text around the object
    if (m) try { return JSON.parse(m[0]); } catch { /* fall through */ }
    throw Object.assign(new Error("The model's answer could not be read. Try again."), { expose: true, status: 502 });
  }
}
