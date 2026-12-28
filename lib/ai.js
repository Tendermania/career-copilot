// AI features. Local AI (Ollama, the default), Claude, or any OpenAI-compatible provider. Every task returns JSON validated
// against a zod schema: Claude via structured outputs, DeepSeek via JSON mode
// plus validation and one repair round. Web-backed tasks (company research,
// web job search) use Claude's server-side web search tool; DeepSeek's API has
// no web search, so those tasks explain that instead.
import { withKeys } from "./keypool.js";
import { keysFor, read, write } from "./store.js";
import { analyzeLayout, describeLayout, reconcileLayout, resolveContactLinks, rejoinInlineLists, joinSharedLines, dropInventedHeadline, textLines } from "./layout.js";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { settings } from "./store.js";
import { COMPAT, fieldsFor } from "./providers.js";
import { searchWeb, searchStatus, resultsToText, siteDomains } from "./search.js";
import { PRESETS, suggestFromText, presetById } from "./focus.js";

function aiError(status, code, message) {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  e.expose = true; // message is already written for the person using the app
  return e;
}

const PROVIDERS = {
  claude: { label: "Claude", keyField: "anthropicApiKey", webSearch: true, keyHelp: "console.anthropic.com → API keys" },
  ...Object.fromEntries(Object.entries(COMPAT).map(([id, p]) => [id, { label: p.label, keyField: fieldsFor(id).key, webSearch: false, keyHelp: p.help.replace(/^https?:\/\//, "") || "your provider's dashboard", compat: true }])),
};

/** Resolved connection details for an OpenAI-compatible provider. */
function compatConfig(id, s = settings()) {
  const f = fieldsFor(id);
  const base = (s[f.base] || "").replace(/\/$/, "");
  // "local" = a program on this computer (Ollama, LM Studio…): no key, long timeouts, schema-constrained answers.
  return { id, label: COMPAT[id].label, key: s[f.key] || "", model: s[f.model], base, local: !!COMPAT[id].local || isLocalAddress(base) };
}

/** Which AI provider is active and what it can do. */
export function aiStatus(s = settings()) {
  const id = PROVIDERS[s.aiProvider] ? s.aiProvider : "local";
  const p = PROVIDERS[id];
  if (id === "claude") return { provider: id, label: p.label, ready: !!s.anthropicApiKey, webSearch: true, model: s.model };
  const c = compatConfig(id, s);
  // A custom/local endpoint (Ollama etc.) doesn't need a key; everything else does.
  const ready = c.local || id === "custom" ? !!(c.base && c.model) : !!c.key;
  // Other providers search through the app's own search step (DuckDuckGo with no key, or Brave / Tavily with one).
  const ws = searchStatus(s);
  return { provider: id, label: c.label, ready, webSearch: ws.ready, webVia: "search", searchLabel: ws.label, model: c.model, local: c.local };
}

export function requireAi(s = settings()) {
  const a = aiStatus(s);
  if (!a.ready) {
    const msg = a.provider === "local" ? "Your local AI isn't ready. Start Ollama (or LM Studio) and install a model, for example “ollama pull llama3.1:8b”, then pick it in Settings → AI & data. Everything else works without it." : a.provider === "custom" ? "Set the base URL and model for your custom AI endpoint in Settings." : `No ${a.label} API key yet. Add one in Settings (${PROVIDERS[a.provider].keyHelp}). Everything else works without it.`;
    throw aiError(400, "NO_API_KEY", msg);
  }
  return a;
}

let cached = { key: "", client: null };
function client(key) {
  const s = key ? { anthropicApiKey: key } : settings();
  if (!s.anthropicApiKey) throw aiError(400, "NO_API_KEY", "No Anthropic API key yet. Add one in Settings (console.anthropic.com → API keys).");
  if (cached.key !== s.anthropicApiKey) cached = { key: s.anthropicApiKey, client: new Anthropic({ apiKey: s.anthropicApiKey }) };
  return cached.client;
}

const HONESTY = `Honesty rules (never break these):
- Never invent employers, job titles, dates, degrees, clients, awards, tools or metrics the person hasn't given.
- You may rephrase, reorder, merge, trim, and choose emphasis. You may surface skills clearly implied by their described work.
- Where a number would help but none was given, write a bracketed placeholder like [# videos/month] so the person fills in the truth.
- If the job needs something they don't have, say so plainly instead of papering over it.`;

const VOICE = `Write like a specific, thoughtful human, not a template: plain words, concrete details, varied sentence length.
Avoid stock phrases ("I am writing to express", "passionate about", "leverage", "delve", "fast-paced", "results-driven", "proven track record", "thrilled", "testament"), avoid em-dash chains, and avoid empty superlatives.`;

function interestsBlock(list = []) {
  const items = (list || []).filter((i) => i?.title);
  if (!items.length) return "";
  return `Things I'm genuinely interested in / care about (only use where they truly connect to the job; never force them):\n${items.slice(0, 40).map((i) => `- ${i.title}${i.tags?.length ? ` [${i.tags.join(", ")}]` : ""}${i.notes ? `: ${String(i.notes).slice(0, 500)}` : ""}`).join("\n")}`;
}

function voiceGuideBlock(g) {
  if (!g || !(g.summary || g.rules?.length)) return "";
  const l = [];
  if (g.summary) l.push(g.summary);
  if (g.rules?.length) l.push(`Rules: ${g.rules.join(" | ")}`);
  if (g.signaturePhrases?.length) l.push(`Phrases and words they actually use: ${g.signaturePhrases.join(", ")}`);
  if (g.avoid?.length) l.push(`Things they never say or do: ${g.avoid.join(", ")}`);
  if (g.values?.length) l.push(`What they value (shown in their writing): ${g.values.join("; ")}`);
  if (g.topics?.length) l.push(`Topics they come back to: ${g.topics.join(", ")}`);
  return `VOICE GUIDE (measured from their own posts; follow it closely when writing as them):\n${l.join("\n")}`;
}

// A spread of their real writing, newest first, capped so the prompt stays reasonable.
function postsBlock(posts = []) {
  const items = (posts || []).filter((x) => x?.text?.trim());
  if (!items.length) return "";
  let budget = 6000;
  const out = [];
  for (const x of items) {
    const t = x.text.trim().slice(0, 900);
    if (t.length > budget) break;
    budget -= t.length;
    out.push(`(${x.source || "post"}) ${t}`);
  }
  return `Their own posts and messages (real examples of how they write and talk):\n${out.join("\n---\n")}`;
}

// Things the person told us about themselves on the "Interests & voice" page.
function factsBlock(facts = []) {
  const items = (facts || []).filter((f) => f?.a?.trim()).map((f) => `Q: ${f.q}\nA: ${f.a.trim().slice(0, 1500)}`);
  return items.length ? `In their own words:\n${items.join("\n")}`.slice(0, 9000) : "";
}

function profileBlock(profile = {}) {
  const p = profile || {};
  const focus = (p.focuses || []).find((f) => f.id === p.activeFocusId) || (p.focuses || [])[0] || {};
  const lines = [
    `Name: ${p.name || "(not given)"}`,
    p.headline && `Headline: ${p.headline}`,
    p.location && `Location: ${p.location}`,
    p.links?.length && `Links: ${p.links.join(", ")}`,
    `Current job focus: ${focus.label || "Motion graphics / motion design"}`,
    focus.roles?.length && `Target roles: ${focus.roles.join(", ")}`,
    focus.keywords?.length && `Focus keywords: ${focus.keywords.join(", ")}`,
    focus.industries?.length && `Industries of interest: ${focus.industries.join(", ")}`,
    focus.seniority && `Seniority: ${focus.seniority}`,
    focus.hints?.proof && `What strong proof looks like in this field: ${focus.hints.proof}`,
    p.whoIAm && `Who I am (in their words): ${p.whoIAm}`,
    p.whatIDo && `What I do / my craft: ${p.whatIDo}`,
    p.proudestWork && `Work I'm proudest of: ${p.proudestWork}`,
    p.values && `What matters to me in a job: ${p.values}`,
    p.workStyle && `How I like to work: ${p.workStyle}`,
    p.story && `Career story / context (gaps, pivots, why this field): ${p.story}`,
    p.goals && `Goals: ${p.goals}`,
    p.dealBreakers && `Deal-breakers: ${p.dealBreakers}`,
    p.preferences && `Preferences: ${JSON.stringify(p.preferences)}`,
    factsBlock(p.facts),
    interestsBlock(p.interests),
    voiceGuideBlock(p.voiceGuide),
    p.voiceSamples && `Samples of how I write (match this voice):\n${p.voiceSamples}`,
    postsBlock(p.posts),
  ].filter(Boolean);
  return `ABOUT THE PERSON\n${lines.join("\n")}`;
}

// Streams under the hood: the SDK refuses non-streaming requests whose max_tokens
// could take over 10 minutes (tailor uses 32k), and streaming avoids idle timeouts.
async function send(c, body) {
  return c.beta.messages.stream(body).finalMessage();
}

async function create(params) {
  const keys = keysFor(settings(), "anthropicApiKey");
  if (!keys.length) return createWith(client(), params);
  return withKeys("anthropicApiKey", keys, (k) => createWith(client(k), params));
}

async function createWith(c, params) {
  const s = settings();
  const base = { model: s.model, ...params };
  // Server-side fallbacks re-run a declined request on another model automatically.
  if (s.useFallbacks) {
    try {
      return await send(c, { ...base, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
    } catch (e) {
      if (!(e instanceof Anthropic.BadRequestError && /fallback/i.test(e.message))) throw e;
    }
  }
  return send(c, base);
}

// Allows tests to swap in a client with a mocked fetch.
export function _setClientForTests(c, key = "test") {
  cached = { key, client: c };
}

function textOf(msg) {
  return msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
}

function checkStop(msg) {
  if (msg.stop_reason === "refusal") {
    const e = new Error(`Claude declined this request${msg.stop_details?.explanation ? `: ${msg.stop_details.explanation}` : "."}`);
    e.status = 422;
    throw e;
  }
  if (msg.stop_reason === "max_tokens") {
    const e = new Error("The answer was too long and got cut off. Try a shorter input.");
    e.status = 422;
    throw e;
  }
}

async function structured({ system, user, schema, effort = "medium", maxTokens = 16000, images = [] }) {
  const st = requireAi();
  if (st.provider !== "claude") return compatWithKeys(st.provider, { system, user, schema, maxTokens, images });
  const format = zodOutputFormat(schema);
  const msg = await create({
    max_tokens: maxTokens,
    system,
    messages: [{ role: "user", content: images.length ? [...images.map((im) => ({ type: "image", source: { type: "base64", media_type: im.mediaType, data: im.data } })), { type: "text", text: user }] : user }],
    output_config: { effort, format: { type: format.type, schema: format.schema } },
  });
  checkStop(msg);
  return { data: format.parse(textOf(msg)), usage: msg.usage, model: msg.model };
}

// ---------- OpenAI-compatible providers (chat completions) ----------
// One code path serves every non-Claude AI, cloud or on this computer. Local servers (Ollama, LM Studio,
// llama.cpp, Jan) get extra care: the answer format is enforced by the server where it can be, and Ollama
// is driven through its own API so the context window fits the prompt.

/** True for an address on this computer (localhost, 127.x, ::1). */
function isLocalAddress(url) {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return h === "localhost" || h === "::1" || h === "0.0.0.0" || /^127\./.test(h);
  } catch { return false; }
}

// mode: "schema" (the server enforces our JSON schema), "object" (any JSON object) or "none" (rely on the prompt).
function responseFormat(mode, jsonSchema) {
  if (mode === "schema" && jsonSchema) return { response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: jsonSchema } } };
  if (mode === "none") return {};
  return { response_format: { type: "json_object" } };
}
const cleanSchema = (js) => { const { $schema, ...rest } = js; return rest; };

async function compatChat(cfg, messages, maxTokens, { jsonSchema = null } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), cfg.local ? 30 * 60 * 1000 : 10 * 60 * 1000);
  let mode = cfg.local && jsonSchema ? "schema" : "object", useUsage = true, r;
  try {
    // Providers reject optional parameters in different ways: drop them one at a time and retry.
    for (let attempt = 0; attempt < 4; attempt++) {
      const body = { model: cfg.model, messages, max_tokens: maxTokens, stream: true, ...responseFormat(mode, jsonSchema) };
      if (useUsage) body.stream_options = { include_usage: true };
      const headers = { "Content-Type": "application/json" };
      if (cfg.key) headers.Authorization = `Bearer ${cfg.key}`;
      try {
        r = await fetch(`${cfg.base}/chat/completions`, { method: "POST", headers, body: JSON.stringify(body), signal: ctrl.signal });
      } catch (e) {
        if (e.name === "AbortError") throw aiError(504, "NETWORK", `${cfg.label} took too long to answer. Try again${cfg.local ? " (a smaller model is faster)" : ""}.`);
        if (cfg.local) throw aiError(504, "NETWORK", `Couldn't reach your local AI at ${cfg.base}. Is Ollama / LM Studio running, with its server turned on? You can test the connection in Settings.`);
        throw aiError(504, "NETWORK", `Couldn't reach ${cfg.label}${cfg.id === "custom" ? ` at ${cfg.base}. Is it running?` : ". Check your internet connection."}`);
      }
      if (r.ok) break;
      let detail = "";
      try { detail = (await r.json())?.error?.message || ""; } catch { /* not json */ }
      if (r.status === 400 && attempt < 3) {
        if (useUsage && /stream_options|include_usage/i.test(detail)) { useUsage = false; continue; }
        if (mode !== "none" && /response_format|json_schema|json_object|json mode|grammar|schema/i.test(detail)) { mode = mode === "schema" ? "object" : "none"; continue; }
      }
      if (r.status === 401 || r.status === 403) throw aiError(401, "BAD_API_KEY", cfg.local ? "Your local AI server asked for a key. Add it in Settings → Local AI." : `${cfg.label} rejected the API key. Check it in Settings.`);
      if (r.status === 402) throw aiError(402, "NO_CREDIT", `Your ${cfg.label} balance is empty. Top up in the provider's dashboard.`);
      if (r.status === 404 || (r.status === 400 && /model/i.test(detail))) throw aiError(r.status === 404 && !cfg.local ? 404 : 400, "BAD_MODEL", cfg.local ? `Your local AI doesn't have the model "${cfg.model}". Pick one of your installed models in Settings (or install it first, e.g. “ollama pull ${cfg.model}”).${detail ? ` (${detail})` : ""}` : `${cfg.label} doesn't recognize the model "${cfg.model}" (or the base URL is wrong). Check them in Settings.${detail ? ` (${detail})` : ""}`);
      if (r.status === 429) throw aiError(429, "RATE_LIMIT", `${cfg.label} is rate limiting requests (or your quota is used up). Wait a minute and try again.`);
      if (r.status >= 500) throw aiError(503, "OVERLOADED", `${cfg.label} is having trouble right now. Try again in a minute.${cfg.local && detail ? ` (${detail})` : ""}`);
      throw aiError(r.status, "PROVIDER_ERROR", `${cfg.label} error ${r.status}${detail ? `: ${detail}` : ""}`);
    }
    // Read the server-sent events; streaming avoids idle timeouts on long answers.
    let text = "", finish = null, usage = null, model = cfg.model, buf = "";
    const decoder = new TextDecoder();
    for await (const chunk of r.body) {
      buf += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        let ev;
        try { ev = JSON.parse(data); } catch { continue; }
        if (ev.model) model = ev.model;
        if (ev.usage) usage = ev.usage;
        const ch = ev.choices?.[0];
        if (ch?.delta?.content) text += ch.delta.content;
        if (ch?.finish_reason) finish = ch.finish_reason;
      }
    }
    if (finish === "length") throw aiError(422, "TOO_LONG", `The answer was too long and got cut off.${cfg.local ? " Local models stop at their context limit: raise the model's context length (in Ollama or LM Studio), or try a shorter input." : " Try a shorter input."}`);
    if (finish === "content_filter") throw aiError(422, "DECLINED", `${cfg.label} declined this request. Try a different provider in Settings.`);
    return { text, usage, model };
  } finally {
    clearTimeout(timer);
  }
}

// Ollama's own API takes a JSON schema the model is forced to follow and lets us size the context window
// (its OpenAI-compatible endpoint ignores both, so long prompts were silently cut off and small models
// often answered in the wrong shape).
const ollamaCache = new Map();
async function isOllama(base) {
  if (ollamaCache.has(base)) return ollamaCache.get(base);
  let ok = false;
  try {
    const r = await fetch(`${new URL(base).origin}/api/version`, { signal: AbortSignal.timeout(2500) });
    ok = r.ok && !!(await r.json().catch(() => ({})))?.version;
  } catch { /* not Ollama, or not running (the chat call will say so) */ }
  ollamaCache.set(base, ok);
  return ok;
}
export const _resetOllamaCache = () => ollamaCache.clear();

async function ollamaChat(cfg, messages, maxTokens, jsonSchema) {
  const chars = messages.reduce((n, m) => n + String(m.content).length, 0);
  const numPredict = maxTokens >= 30000 ? 12000 : Math.min(maxTokens, 6144);
  // Room for the whole prompt plus the answer, in steps (bigger windows use more memory).
  const need = Math.ceil(chars / 3) + numPredict + 512;
  const numCtx = [8192, 12288, 16384, 24576, 32768].find((n) => n >= need) || 32768;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30 * 60 * 1000);
  let r;
  try {
    r = await fetch(`${new URL(cfg.base).origin}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: cfg.model, messages, stream: true, format: jsonSchema, options: { num_ctx: numCtx, num_predict: numPredict, temperature: 0.2 } }),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    if (e.name === "AbortError") throw aiError(504, "NETWORK", "Your local AI took too long to answer. A smaller model is faster.");
    throw aiError(504, "NETWORK", `Couldn't reach Ollama at ${cfg.base}. Is it running?`);
  }
  if (!r.ok) {
    clearTimeout(timer);
    let detail = "";
    try { detail = (await r.json())?.error || ""; } catch { /* not json */ }
    if (r.status === 404) throw aiError(400, "BAD_MODEL", `Ollama doesn't have the model "${cfg.model}". Pick one of your installed models in Settings, or install it with “ollama pull ${cfg.model}”.`);
    throw aiError(r.status >= 500 ? 503 : r.status, "PROVIDER_ERROR", `Ollama error ${r.status}${detail ? `: ${detail}` : ""}`);
  }
  let text = "", done = null, usage = null, buf = "";
  const decoder = new TextDecoder();
  try {
    for await (const chunk of r.body) {
      buf += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        if (ev.error) throw aiError(502, "PROVIDER_ERROR", `Ollama: ${ev.error}`);
        if (ev.message?.content) text += ev.message.content;
        if (ev.done) { done = ev.done_reason || "stop"; usage = { input_tokens: ev.prompt_eval_count, output_tokens: ev.eval_count }; }
      }
    }
  } finally {
    clearTimeout(timer);
  }
  if (done === "length") throw aiError(422, "TOO_LONG", "The answer was cut off at the model's length limit. Try a shorter input, or a model with a longer context.");
  return { text, usage, model: cfg.model };
}

// Several keys for one provider: move on when one is rejected, empty or rate limited.
function compatWithKeys(provider, args) {
  const field = `${provider}ApiKey`;
  const cfg = compatConfig(provider);
  const keys = keysFor(settings(), field);
  if (!keys.length) return compatStructured({ ...args, cfg });
  return withKeys(field, keys, (key) => compatStructured({ ...args, cfg: { ...cfg, key } }));
}

async function compatStructured({ system, user, schema, maxTokens, cfg, images = [] }) {
  const jsonSchema = cleanSchema(z.toJSONSchema(schema));
  const sysText = (Array.isArray(system) ? system.map((b) => b.text).join("\n\n") : system) +
    `\n\nOUTPUT FORMAT\nReply with ONLY a json object (no prose, no code fences) that matches this JSON Schema exactly. Include every property; use "" or [] when there is nothing to say.\n${JSON.stringify(jsonSchema)}`;
  if (images.length && cfg.local) throw aiError(400, "NO_VISION", "Reading a screenshot needs an AI that can see images. Local models usually can\u2019t: switch to Claude or another vision-capable provider in Settings, or type the details in.");
  const messages = [{ role: "system", content: sysText }, { role: "user", content: images.length ? [...images.map((im) => ({ type: "image_url", image_url: { url: `data:${im.mediaType};base64,${im.data}` } })), { type: "text", text: user }] : user }];
  const viaOllama = cfg.local && (await isOllama(cfg.base));
  let usage = null, model = null, lastIssues = "";
  // Up to 3 calls: empty replies happen occasionally in JSON mode; invalid JSON gets repair rounds.
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = viaOllama ? await ollamaChat(cfg, messages, maxTokens, jsonSchema) : await compatChat(cfg, messages, maxTokens, { jsonSchema });
    usage = r.usage;
    model = r.model;
    if (!r.text.trim()) continue;
    let parsed;
    try {
      parsed = extractJson(r.text);
    } catch {
      lastIssues = "The reply was not valid JSON.";
    }
    if (parsed !== undefined) {
      const ok = schema.safeParse(parsed);
      if (ok.success) return { data: ok.data, usage, model };
      lastIssues = ok.error.issues.slice(0, 8).map((x) => `- ${x.path.join(".") || "(root)"}: ${x.message}`).join("\n");
    }
    messages.push({ role: "assistant", content: r.text }, { role: "user", content: `That json did not match the schema:\n${lastIssues}\nReturn the complete corrected json object only.` });
  }
  const why = lastIssues ? ` (first problem: ${lastIssues.split("\n")[0].replace(/^- /, "").slice(0, 140)})` : "";
  throw aiError(502, "BAD_OUTPUT", cfg.local
    ? `Your local model's answer didn't match the expected format${why}. Try a larger model (7B+; llama3.1:8b or qwen2.5:7b), and make sure its context length is 16k or more. Or switch provider in Settings.`
    : `${cfg.label}'s answer didn't match the expected format${why}. Try again, or switch to a stronger model/provider in Settings.`);
}

/** Models installed on a local server, for the Settings screen's "Test connection". */
export async function listLocalModels(baseUrl, apiKey = "") {
  const base = String(baseUrl || "").trim().replace(/\/$/, "");
  if (!/^https?:\/\//i.test(base)) throw aiError(400, "BAD_URL", "Enter the address as http://localhost:11434/v1 (Ollama) or http://localhost:1234/v1 (LM Studio).");
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  let r;
  try {
    r = await fetch(`${base}/models`, { headers, signal: AbortSignal.timeout(8000) });
  } catch {
    throw aiError(504, "NETWORK", `Couldn't reach ${base}. Start Ollama / LM Studio (and turn its local server on), then try again.`);
  }
  if (!r.ok) throw aiError(r.status === 401 ? 401 : 502, "PROVIDER_ERROR", r.status === 401 ? "That server asked for a key." : `The server answered ${r.status} at ${base}/models. Check the address (it usually ends in /v1).`);
  const j = await r.json().catch(() => ({}));
  const models = (j.data || j.models || []).map((m) => m.id || m.name || m.model).filter(Boolean);
  return { models };
}

/**
 * With Local AI chosen and no model picked yet, use one that's installed, so Ollama works with nothing to set up.
 * Embedding and speech models can't write, so they're skipped. Quietly does nothing if the server isn't running.
 */
export async function pickLocalModel(s = settings()) {
  if (aiStatus(s).provider !== "local" || s.localModel || !s.localBaseUrl) return "";
  try {
    const { models } = await listLocalModels(s.localBaseUrl, s.localApiKey);
    const model = models.find((m) => !/embed|bge-|minilm|whisper|tts|rerank/i.test(m));
    if (model) write("settings", { ...(read("settings", {}) || {}), localModel: model });
    return model || "";
  } catch {
    return "";
  }
}

function extractJson(text) {
  // Reasoning models (Qwen3, DeepSeek-R1…) put their thinking in <think> tags before the answer.
  text = String(text).replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*<\/think>/i, "");
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fence ? fence[1] : text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  return JSON.parse(raw);
}

/** DeepSeek, Gemini, OpenAI-compatible and local models: the app searches, the model reads the results. */
async function searchThenAnswer({ system, user, schema, searchQueries, maxTokens = 16000, providers }, a) {
  if (!a.webSearch) throw aiError(400, "NO_WEB_SEARCH", `Add a search key (Brave or Tavily) in Settings to use web search with ${a.label}.`);
  if (!searchQueries?.length) throw aiError(400, "NO_WEB_SEARCH", "Nothing to search for.");
  let found;
  try {
    found = await searchWeb(searchQueries, providers?.length ? { ...settings(), searchProviders: providers } : settings());
  } catch (e) {
    throw aiError(502, "SEARCH_FAILED", `${e.message} Try again in a minute, or add another search key in Settings (the app switches to the next one automatically when one is out of requests).`);
  }
  if (!found.results.length) throw aiError(404, "NO_RESULTS", "The web search found nothing. Try different wording, or a wider location.");
  const note = `You cannot browse the web yourself. The WEB SEARCH RESULTS below were fetched for you: base every claim on them, cite the exact URL they came from, and write "Not found" or leave fields empty when the results don't say. Never invent URLs, ratings or postings. Titles and snippets can be stale, so do not claim a posting is open unless the result shows a recent date.`;
  const r = await compatWithKeys(a.provider, { system: `${system}\n\n${note}`, user: `${user}\n\nWEB SEARCH RESULTS:\n${resultsToText(found.results)}`, schema, maxTokens });
  return { data: r.data, sources: found.results.map((x) => ({ title: x.title, url: x.url })).slice(0, 25), usage: r.usage, model: r.model };
}

const SITE_NOTE = "\n\nThe company's own website text is included under COMPANY WEBSITE below. Treat it as the main source for what the company says about itself, and cite the page URL it came from. If searching finds little, rely on it.";
/**
 * Web research that can also read the company's own site. With site text, a failed search falls back to
 * the site alone, and siteOnly skips searching altogether (no search or AI web credits used).
 */
async function webOrSite(opts, { siteText, siteOnly } = {}) {
  if (!siteText) return withWebSearch(opts);
  const o = { ...opts, system: `${opts.system}${SITE_NOTE}`, user: `${opts.user}\n\nCOMPANY WEBSITE (text the app read directly from their site):\n${siteText}` };
  const offline = () => structured({ system: o.system.replace(/Use web search\.\s*/g, ""), user: o.user, schema: o.schema, effort: "medium" });
  if (siteOnly) return offline();
  try { return await withWebSearch(o); } catch (e) { const r = await offline(); r.fellBackToSite = String(e.message || e).slice(0, 200); return r; }
}

async function withWebSearch({ system, user, schema, maxUses = 8, effort = "medium", searchQueries, providers }) {
  const a = requireAi();
  if (a.provider !== "claude") return searchThenAnswer({ system, user, schema, searchQueries, providers }, a);
  const messages = [{ role: "user", content: user }];
  let msg;
  for (let i = 0; i < 5; i++) {
    msg = await create({
      max_tokens: 16000,
      system,
      messages,
      output_config: { effort },
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: maxUses }],
    });
    if (msg.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: msg.content });
  }
  checkStop(msg);
  const sources = [];
  for (const b of msg.content) {
    if (b.type === "web_search_tool_result" && Array.isArray(b.content)) for (const r of b.content) if (r.url) sources.push({ title: r.title, url: r.url });
  }
  let data;
  try {
    const parsed = extractJson(textOf(msg));
    const ok = schema.safeParse(parsed);
    data = ok.success ? ok.data : parsed;
  } catch {
    data = { raw: textOf(msg) };
  }
  return { data, sources: dedupeBy(sources, "url").slice(0, 25), usage: msg.usage, model: msg.model };
}

function dedupeBy(arr, k) {
  const seen = new Set();
  return arr.filter((x) => (seen.has(x[k]) ? false : seen.add(x[k])));
}

// ---------- Schemas ----------

const Item = z.object({
  title: z.string().describe("Role, degree, project name, or skill category"),
  organization: z.string().describe("Company, client, school; empty if none"),
  location: z.string(),
  dates: z.string().describe("Exactly as written, e.g. 'Jan 2023 – Present'"),
  bullets: z.array(z.string()),
  details: z.string().describe("Any non-bullet text for this item"),
});
const Section = z.object({
  heading: z.string().describe("Heading exactly as written"),
  kind: z.enum(["summary", "experience", "education", "skills", "projects", "awards", "certifications", "clients", "other"]),
  items: z.array(Item),
  text: z.string().describe("Free text for sections without items, e.g. a summary paragraph"),
});
export const ResumeSchema = z.object({
  contact: z.object({ name: z.string(), headline: z.string(), email: z.string(), phone: z.string(), location: z.string(), links: z.array(z.string()) }),
  sections: z.array(Section),
  format: z.object({
    bulletChar: z.string().describe("Bullet glyph used, e.g. • or -"),
    dateStyle: z.string().describe("e.g. 'Mon YYYY – Mon YYYY'"),
    headingCase: z.enum(["UPPERCASE", "Title Case", "Sentence case"]),
    itemLayout: z.string().describe("How each experience item is laid out, e.g. 'Title | Company | Location | Dates'"),
    approxPages: z.number(),
  }),
});

const ContactPlanSchema = z.object({
  tiers: z.array(z.object({
    id: z.enum(["manager", "head", "recruiter", "founder", "peer"]),
    label: z.string(), why: z.string(),
    titles: z.array(z.string()).describe("3 to 6 exact job titles a person in this tier would have at THIS company, most likely first"),
  })),
});

const StudioSchema = z.object({
  studios: z.array(z.object({
    name: z.string(), website: z.string().describe("The company's own site, or \"\""),
    kind: z.string().describe("Which of the requested lead types this is"),
    location: z.string(), size: z.string().describe("Rough size if found (e.g. \"10-50 people\"), else \"\""),
    whatTheyDo: z.string().describe("One sentence, from what you read"),
    whyFit: z.string().describe("One sentence on why they suit this person's work"),
    howToReach: z.string().describe("The best real route: careers page, a freelance/contact form or email address shown on their site, or who to look for. Never invent an address"),
    url: z.string().describe("The page you found them on"),
  })),
});

const CaptureSchema = z.object({
  company: z.string(), role: z.string(), location: z.string(),
  workplace: z.enum(["Remote", "Hybrid", "On-site", "Unspecified"]),
  type: z.enum(["Full-time", "Part-time", "Contract", "Contract-to-hire", "Freelance", "Internship", "Temporary", "Unspecified"]),
  salary: z.string(),
  status: z.enum(["applied", "interviewing", "offer", "rejected", "ghosted"]).describe("\"applied\" unless the page clearly shows a later stage (interview, offer, rejection)"),
  appliedAt: z.string().describe("YYYY-MM-DD when the page says when they applied (resolve \"3 days ago\" from today's date), else \"\""),
  source: z.string().describe("The site it is listed on (LinkedIn, Indeed, ...) or \"\""),
  notes: z.string().describe("One short line worth keeping (e.g. posted 10h ago, easy apply), or \"\""),
});
const CAPTURE_RULES = "Read what is written; never guess. Use \"\" or \"Unspecified\" for anything not shown. role is the job title exactly as written. If the location says (Remote), workplace is Remote and keep the place in location without the bracket.";

const JobSchema = z.object({
  title: z.string(), company: z.string(), location: z.string(),
  employmentType: z.enum(["Full-time", "Part-time", "Contract", "Contract-to-hire", "Freelance", "Internship", "Temporary", "Unspecified"]),
  workplace: z.enum(["Remote", "Hybrid", "On-site", "Unspecified"]),
  seniority: z.string(), salary: z.string(),
  mustHave: z.array(z.string()), niceToHave: z.array(z.string()),
  keywords: z.array(z.string()).describe("Exact terms an ATS or recruiter would search for, as written in the posting"),
  tools: z.array(z.string()), responsibilities: z.array(z.string()),
  summary: z.string(), redFlags: z.array(z.string()), greenFlags: z.array(z.string()),
});

const EvalSchema = z.object({
  fitScore: z.number().describe("0-100 honest fit"),
  verdict: z.enum(["Strong fit", "Good fit", "Stretch", "Long shot", "Not a fit"]),
  recommendation: z.enum(["Apply now", "Tailor first, then apply", "Apply + get a referral", "Stretch: apply only with a strong reel", "Skip"]),
  headline: z.string().describe("One-sentence bottom line"),
  recruiterSixSeconds: z.string().describe("What a recruiter skimming for 6 seconds would take away"),
  strengths: z.array(z.object({ point: z.string(), evidence: z.string() })),
  gaps: z.array(z.object({ requirement: z.string(), severity: z.enum(["dealbreaker", "major", "minor"]), status: z.enum(["you have it but it's not on the resume", "covered by your tools; name it explicitly", "partially", "missing"]), suggestion: z.string() })),
  sectionFeedback: z.array(z.object({ section: z.string(), feedback: z.string() })),
  portfolioAdvice: z.string().describe("Which reel/portfolio pieces to lead with for this job, and what's missing"),
  questionsForYou: z.array(z.string()).describe("Questions only the person can answer that would strengthen the application (real metrics, unlisted experience)"),
});

const TailorSchema = z.object({
  resume: ResumeSchema,
  summaryOfChanges: z.string(),
  changes: z.array(z.object({ where: z.string(), before: z.string(), after: z.string(), why: z.string() })),
  keywordsAdded: z.array(z.string()),
  keywordsNotAdded: z.array(z.object({ keyword: z.string(), reason: z.string() })),
  placeholdersToFill: z.array(z.string()),
});

const CoverSchema = z.object({
  subject: z.string(), greeting: z.string(), body: z.string().describe("The letter body, paragraphs separated by blank lines"), signoff: z.string(),
  personalTouches: z.array(z.string()).describe("Which details came from the person's profile, so they can check them"),
  companyFacts: z.array(z.string()).describe("Each fact about the company that the letter uses, so the person can verify it; empty if no company research was provided"),
  placeholders: z.array(z.string()),
});

const AnglesSchema = z.object({
  summary: z.string().describe("Two sentences: how this person's interests relate to this role overall, honestly"),
  connections: z.array(z.object({
    interest: z.string().describe("The interest as the person named it"),
    relevance: z.enum(["strong", "moderate", "stretch"]),
    bridge: z.string().describe("The honest link between this interest and what the job needs"),
    resumeLine: z.string().describe("A truthful resume bullet or portfolio caption built from it; bracketed placeholders for numbers"),
    coverHook: z.string().describe("1-2 sentences in the person's voice usable as a cover-letter opening or paragraph"),
    talkingPoint: z.string().describe("What to say about it in an interview or intro call"),
  })),
  unconventional: z.array(z.object({
    idea: z.string(), format: z.string().describe("e.g. spec piece, mini case study, pitch deck, short video, annotated teardown, DM with a link"),
    whatToMake: z.string(), effort: z.enum(["an hour", "an evening", "a weekend"]), whyItWorks: z.string(), firstStep: z.string(),
  })),
  skipped: z.array(z.object({ interest: z.string(), reason: z.string() })),
  openers: z.array(z.string()).describe("3 distinct first lines for a cover letter or message, in the person's voice, each rooted in a real interest"),
});

const AnswerSchema = z.object({
  answer: z.string().describe("The answer, in first person, ready to paste into an application"),
  missing: z.array(z.string()).describe("0-3 short questions whose answers would make this more specific and more truthful"),
});

const VoiceSchema = z.object({
  summary: z.string().describe("3-5 sentences describing how this person writes and talks, in plain words"),
  rules: z.array(z.string()).describe("6-10 concrete do/don't rules for writing as them (sentence length, openings, humor, punctuation, formality, how they handle praise or asks)"),
  signaturePhrases: z.array(z.string()).describe("Words, phrases or constructions they genuinely repeat, quoted from the posts"),
  avoid: z.array(z.string()).describe("Things absent from their writing that AI text usually has"),
  values: z.array(z.string()).describe("What they care about, evidenced by the posts"),
  topics: z.array(z.string()),
  confidence: z.string().describe("How much to trust this given how much text there was"),
});

const CoverReviseSchema = CoverSchema.extend({
  changes: z.array(z.string()).describe("3-6 short plain notes on what changed and why, including any request you declined"),
  questionsForYou: z.array(z.string()).describe("2-4 specific questions whose answers would make the letter more personal; empty if it is already specific"),
});

const ReferralSchema = z.object({
  overview: z.string(),
  targets: z.array(z.object({ who: z.string(), why: z.string(), howToFind: z.string() })),
  searchQueries: z.array(z.object({ where: z.string(), query: z.string(), purpose: z.string() })).describe("LinkedIn searches and Google X-ray queries like site:linkedin.com/in"),
  communities: z.array(z.object({ name: z.string(), how: z.string() })),
  giveFirst: z.array(z.string()).describe("Ways to offer value before asking"),
  messages: z.array(z.object({ channel: z.string(), purpose: z.string(), text: z.string() })),
  timeline: z.array(z.object({ when: z.string(), action: z.string() })),
  avoid: z.array(z.string()),
});

const RankSchema = z.object({
  summary: z.string().describe("2-3 sentences: where the person's network is strongest for this search and where it is thin"),
  ranked: z.array(z.object({
    id: z.string().describe("The id given for the connection, unchanged"),
    tier: z.enum(["A", "B", "C", "skip"]).describe("A = contact this week, B = worth contacting, C = long shot, skip = not relevant"),
    why: z.string().describe("One sentence on why this person matters for this search"),
    relatesTo: z.string().describe("The company or job of theirs this helps with; empty if general"),
    angle: z.string().describe("What to open with or ask, in one sentence"),
  })),
});

const LeadPlanSchema = z.object({
  quality: z.object({ score: z.number().describe("0-100: how likely this lead is to move the search forward"), tier: z.enum(["High", "Medium", "Low"]), reasoning: z.string() }),
  companyRelation: z.string().describe("How this person relates to the companies and jobs the person is pursuing, and what they can realistically do (refer, introduce, give insight, nothing)"),
  bestAsk: z.string().describe("The single most useful, reasonable thing to ask this person for right now"),
  approach: z.array(z.object({ when: z.string(), step: z.string(), detail: z.string() })).describe("3-6 steps in order, with timing"),
  openingMessage: z.object({ channel: z.string(), text: z.string() }),
  followUp: z.string().describe("A short follow-up to send if there's no reply after about a week"),
  talkingPoints: z.array(z.string()),
  risks: z.array(z.string()).describe("Ways this could go wrong or waste time"),
  doNot: z.array(z.string()),
});

const NetworkPlanSchema = z.object({
  summary: z.string().describe("Honest read of the network: strongest paths in, weakest spots"),
  thisWeek: z.array(z.object({ action: z.string(), who: z.string(), company: z.string(), why: z.string(), when: z.string() })).describe("5-10 concrete actions, most valuable first"),
  byCompany: z.array(z.object({ company: z.string(), pathIn: z.string().describe("Who to go through and in what order"), firstContact: z.string(), ask: z.string(), backup: z.string().describe("What to do if that path goes quiet") })),
  gaps: z.array(z.object({ company: z.string(), problem: z.string(), howToFindPeople: z.string() })).describe("Companies being pursued with no usable contact"),
  leadsToDrop: z.array(z.object({ who: z.string(), why: z.string() })),
  cadence: z.string().describe("A sustainable weekly rhythm: how many new notes, follow-ups, chats"),
  watchFor: z.array(z.string()),
});

const FindReferrersSchema = z.object({
  people: z.array(z.object({
    name: z.string(), title: z.string(), company: z.string(),
    role: z.enum(["hiring manager", "team member", "recruiter", "leader", "other"]),
    whyRelevant: z.string().describe("Why this person could plausibly refer or advise, based on what the page says"),
    url: z.string().describe("The public page where you found them, exactly as in the search results"),
    source: z.string().describe("What kind of page: team page, portfolio, talk, interview, public profile…"),
  })),
  notes: z.string().describe("Anything the person should know: how few were found, caveats"),
});

const ReferralMessagesSchema = z.object({
  messages: z.array(z.object({
    id: z.string().describe("The person's id, unchanged"),
    channel: z.string().describe("LinkedIn connection note, LinkedIn message or Email"),
    askLevel: z.enum(["rapport first", "ask for advice", "ask for referral"]),
    text: z.string(),
    why: z.string().describe("One sentence on why this approach fits this person"),
  })),
});

const OutreachSchema = z.object({ variants: z.array(z.object({ label: z.string(), text: z.string() })), tips: z.array(z.string()) });

const CompanySchema = z.object({
  company: z.string(), oneLiner: z.string(), size: z.string(), industry: z.string(), headquarters: z.string(),
  ratings: z.array(z.object({ source: z.string(), rating: z.string(), reviews: z.string(), url: z.string() })),
  pros: z.array(z.string()), cons: z.array(z.string()),
  contractorExperience: z.string().describe("What contractors/freelancers report: pay timeliness, conversion to full-time, treatment"),
  payInsights: z.string(), interviewProcess: z.string(), recentNews: z.array(z.string()),
  redFlags: z.array(z.string()), creativeCulture: z.string().describe("For creative roles: in-house vs agency feel, crunch, credit for work"),
  verdict: z.string(),
});

const BriefSchema = z.object({
  company: z.string(),
  whatTheyDo: z.string().describe("One or two plain sentences"),
  mission: z.string().describe("Their stated mission or purpose in their own words, or 'Not found'"),
  values: z.array(z.object({ value: z.string(), evidence: z.string().describe("Where they say or show it, quoted or closely paraphrased"), source: z.string().describe("URL") })),
  recentWork: z.array(z.string()).describe("Specific recent projects, campaigns, launches, products or news worth referencing"),
  tone: z.string().describe("How they write and talk (formal, playful, technical…), judged from their own site and posts"),
  hooks: z.array(z.object({ angle: z.string(), detail: z.string().describe("A specific, true thing a letter could reference"), source: z.string() })).describe("3-6 concrete things the applicant could genuinely connect with"),
  caution: z.array(z.string()).describe("Things to avoid mentioning or not to assume (layoffs, controversies, unverified claims)"),
  confidence: z.string().describe("How much was actually found, and what could not be found"),
});

const TargetFitSchema = z.object({
  verdict: z.enum(["strong", "good", "possible", "stretch", "long shot", "unclear"]).describe("Honest overall read of how well the person fits this company, given only the evidence supplied. 'unclear' when there is too little data."),
  score: z.number().nullable().describe("0-100 fit estimate, or null when the evidence is too thin to give a number"),
  confidence: z.enum(["high", "medium", "low"]).describe("How much real evidence the verdict rests on"),
  summary: z.string().describe("3-5 plain sentences, candid and kind. Say the uncomfortable parts plainly."),
  whatTheyHireFor: z.string().describe("What this company actually hires for or does that matters to this person, or 'Not found'"),
  strengths: z.array(z.object({ point: z.string(), evidence: z.string().describe("Where in the resume, site or profile this is shown") })),
  gaps: z.array(z.object({ gap: z.string(), severity: z.enum(["minor", "moderate", "major"]), howToClose: z.string() })),
  bestEntryPoints: z.array(z.object({ role: z.string(), why: z.string() })).describe("Roles or routes in (including freelance, contract, internal referral) that fit better than a direct application"),
  peopleToReach: z.array(z.object({ whoToLookFor: z.string().describe("A role type, e.g. 'Creative Director', 'Motion design lead', 'Recruiter for creative roles'"), why: z.string(), howToFind: z.string().describe("A LinkedIn people-search keyword string"), firstMessageIdea: z.string() })).describe("Types of people to look for. Never invent names."),
  nextSteps: z.array(z.string()),
  dataUsed: z.array(z.string()).describe("Which supplied sources the analysis actually used"),
  dataMissing: z.array(z.string()).describe("What was not available and would sharpen the answer"),
});

const WebJobsSchema = z.object({
  jobs: z.array(z.object({ title: z.string(), company: z.string(), location: z.string(), url: z.string(), posted: z.string(), employmentType: z.string(), salary: z.string(), source: z.string(), whyRelevant: z.string() })),
});

const InterviewSchema = z.object({
  likelyQuestions: z.array(z.object({ question: z.string(), whyTheyAsk: z.string(), answerOutline: z.string() })),
  portfolioWalkthrough: z.array(z.string()).describe("Which pieces to show and the story to tell for each"),
  practicalTestTips: z.array(z.string()),
  questionsToAsk: z.array(z.string()),
  thingsToProbe: z.array(z.string()).describe("Red flags or unknowns to ask about (scope, revisions, crunch, contract terms)"),
  rateOrSalaryGuidance: z.string(),
});

const HumanizeSchema = z.object({ text: z.string(), notes: z.array(z.string()) });
const AboutSchema = z.object({ whoIAm: z.string(), whatIDo: z.string(), headline: z.string(), elevatorPitch: z.string(), followUpQuestions: z.array(z.string()) });

function weave(profile, ids) {
  const picked = (profile?.interests || []).filter((i) => (ids || []).includes(i.id));
  if (!picked.length) return "";
  return `\n\nINTERESTS THE PERSON WANTS WOVEN IN (use only where they truly connect, in one or two natural sentences; don't list them):\n${picked.map((i) => `- ${i.title}${i.notes ? `: ${i.notes}` : ""}`).join("\n")}`;
}

function companyBlock(c) {
  if (!c || !(c.mission || c.values?.length || c.hooks?.length || c.recentWork?.length)) return "";
  const l = [];
  if (c.whatTheyDo) l.push(`What they do: ${c.whatTheyDo}`);
  if (c.mission) l.push(`Mission: ${c.mission}`);
  if (c.values?.length) l.push(`Values they state: ${c.values.map((v) => v.value || v).join("; ")}`);
  if (c.recentWork?.length) l.push(`Recent work: ${c.recentWork.join("; ")}`);
  if (c.tone) l.push(`How they write and talk: ${c.tone}`);
  if (c.hooks?.length) l.push(`Specifics the person chose to reference:\n${c.hooks.map((h) => `- ${h.angle}: ${h.detail}`).join("\n")}`);
  return `\n\nCOMPANY RESEARCH (found on the web and their own site; use only what is here)\n${l.join("\n")}\nUse ONE or TWO of these specifics, woven in naturally, and connect them to something the person really cares about or has done. No generic flattery ("I admire your innovative culture"). If a value is relevant, show it through the person's own experience instead of repeating the company's wording back. List every company fact you used in companyFacts.`;
}

// Pages the person asked us to search (Settings → Job sources). They go first in every web search.
const customDomains = () => siteDomains(settings().customSites || []);
const sitesLine = () => { const d = customDomains(); return d.length ? `\nSearch these sites first: ${d.join(", ")}` : ""; };
const siteQueries = (queries) => { const d = customDomains().slice(0, 4); return (queries || []).slice(0, 2).flatMap((q) => d.map((x) => `${q} site:${x}`)); };

// ---------- Tasks ----------

const SYS = "You are a sharp, kind career coach and recruiter who has hired creatives (motion designers, animators, editors, designers) and people in many other fields. You give specific, honest advice.";

function sys(profile, extra = "") {
  return [
    { type: "text", text: `${SYS}\n\n${HONESTY}\n\n${VOICE}${extra ? `\n\n${extra}` : ""}` },
    { type: "text", text: profileBlock(profile), cache_control: { type: "ephemeral" } },
  ];
}

function jobBlock(job) {
  if (!job) return "";
  if (typeof job === "string") return `JOB POSTING\n${job}`;
  return `JOB POSTING\nTitle: ${job.title || ""}\nCompany: ${job.company || ""}\nLocation: ${job.location || ""}\nType: ${job.type || job.employmentType || ""}\nSalary: ${job.salary || ""}\nURL: ${job.url || ""}\n\n${job.description || job.text || ""}`;
}

function resumeBlock(r, { both = false } = {}) {
  if (!r) return "RESUME\n(none provided)";
  if (!r.structured) return `RESUME (text)\n${r.text || r}`;
  // The structured copy was produced by an earlier AI pass and can drop lines, so
  // judgment calls (evaluation) also get the original text as the source of truth.
  return `RESUME (structured JSON)\n${JSON.stringify(r.structured)}${both && r.text ? `\n\nRESUME (full original text; if the two differ, this one is right)\n${r.text}` : ""}`;
}

function nicheBoards(profile) {
  const f = (profile?.focuses || []).find((x) => x.id === profile?.activeFocusId) || profile?.focuses?.[0] || {};
  return f.hints?.sources || presetById("motion").hints.sources;
}

const FocusHints = z.object({
  headline: z.string().describe("Example resume headline for this focus, e.g. 'Social Media Marketer · Short-form video · Community'"),
  craft: z.string().describe("One sentence starting 'Your craft. E.g. …' describing what someone in this focus does"),
  aboutExample: z.string().describe("Three short example bullet points (each starting '- ') of rough notes someone might write about themselves"),
  resumeName: z.string(), jobTitle: z.string().describe("Most typical job title"), filter: z.string().describe("Example job filter text like 'e.g. TikTok, gaming, remote'"),
  recipient: z.string().describe("Example outreach recipient like 'Sam Lee, Head of Social at Glossier'"),
  proof: z.string().describe("What strong proof looks like for this field"), sources: z.string().describe("Comma-separated niche job boards/communities for this field"),
});
const FocusSuggestSchema = z.object({
  focuses: z.array(z.object({
    label: z.string().describe("Short name, 2-4 words"),
    why: z.string().describe("One sentence citing the evidence in the resume for this focus"),
    strength: z.enum(["strong", "solid", "stretch"]).describe("How well the resume supports it"),
    roles: z.array(z.string()), keywords: z.array(z.string()), avoidKeywords: z.array(z.string()), industries: z.array(z.string()), seniority: z.string(),
    hints: FocusHints,
  })),
});

const HiddenSchema = z.object({
  opportunities: z.array(z.object({
    title: z.string(), company: z.string().describe("Person or organisation posting; empty if unknown"), url: z.string(), source: z.string().describe("Where it was found, e.g. a forum, newsletter or studio site"),
    posted: z.string().describe("Date posted if shown, else empty"), location: z.string(), why: z.string().describe("One sentence on why it fits"), evidence: z.string().describe("Short quote or the page that proves it exists"),
  })),
});

export const tasks = {
  async findStudios({ types = [], region = "", keywords = "", size = "", remote = false, role = "", profile }) {
    const kinds = types.slice(0, 6).map((t) => `${String(t.label).slice(0, 60)}${t.desc ? ` (${String(t.desc).slice(0, 160)})` : ""}`);
    const where = [region && `based in or serving ${region}`, remote && "open to remote or freelance work", size && `size: ${size}`].filter(Boolean).join("; ");
    const qs = types.slice(0, 6).flatMap((t) => [`${t.label} ${keywords || role} ${region}`.replace(/\s+/g, " ").trim(), `best ${t.label} ${region} hiring freelance`.replace(/\s+/g, " ").trim()]);
    return withWebSearch({
      system: sys(profile, `Find real companies a job seeker could approach directly, of exactly the lead types requested. Every company must be one you actually found on the web and could open: never invent a company, address or person. Prefer small and mid-size places that hire or hire freelancers, over giants. For each, say what they do, why they suit this person's work, and the best real way in (a careers page, a freelance or contact page, an address shown on their site). Skip staffing firms unless asked for. Finish with ONLY JSON in a \`\`\`json block: {"studios":[{name, website, kind, location, size, whatTheyDo, whyFit, howToReach, url}]}. Aim for 8-15, most promising first.`),
      user: `Lead types wanted: ${kinds.join("; ") || "any creative studio or agency"}\nRole I'm after: ${role || "(from my profile)"}\n${keywords ? `Keywords: ${keywords}\n` : ""}${where ? `Constraints: ${where}\n` : ""}${sitesLine()}\nToday is ${new Date().toDateString()}.`,
      schema: StudioSchema, maxUses: 12, searchQueries: qs.slice(0, 8),
    });
  },
  async contactPlan({ job, profile }) {
    return structured({
      system: sys(profile, "Work out who, inside a company's hiring chain, a job seeker should contact about a specific role. Give 3 to 4 tiers (likely hiring manager, department head, recruiter or talent, and founder/leadership only for small companies). For each, list the exact job titles such a person would plausibly hold at THIS company given its size and the role. Titles only; never invent names."),
      user: `Role: ${job.title || ""}\nCompany: ${job.company || ""}\n${job.description ? `Posting:\n${String(job.description).slice(0, 4000)}` : ""}`,
      schema: ContactPlanSchema, effort: "low", maxTokens: 1500,
    });
  },
  async jobFromScreenshot({ image, mediaType, profile }) {
    if (!image) throw aiError(400, "NO_IMAGE", "Add a screenshot first.");
    return structured({
      system: sys(profile, `Read a screenshot of a job posting or job card and fill in the tracker fields. ${CAPTURE_RULES}`),
      user: `Today is ${new Date().toISOString().slice(0, 10)}. Fill in the fields from the screenshot.`,
      schema: CaptureSchema, effort: "low", maxTokens: 2000,
      images: [{ mediaType: /^image\/(png|jpe?g|webp|gif)$/i.test(mediaType || "") ? mediaType : "image/png", data: String(image).replace(/^data:[^,]*,/, "") }],
    });
  },

  async jobFromText({ text, url, profile }) {
    return structured({
      system: sys(profile, `Read the text of a job posting page and fill in the tracker fields. ${CAPTURE_RULES} Ignore menus, cookie notices and other jobs listed alongside.`),
      user: `Today is ${new Date().toISOString().slice(0, 10)}.${url ? `\nPage: ${url}` : ""}\n\nPAGE TEXT\n${String(text || "").slice(0, 9000)}`,
      schema: CaptureSchema, effort: "low", maxTokens: 2000,
    });
  },
  async hiddenOpps({ profile, queries, days = 30 }) {
    return withWebSearch({
      system: sys(profile, `Find OBSCURE opportunities that never reach the mainstream job boards: people or small companies asking for help in forum threads, social posts (Reddit, X, LinkedIn posts, Mastodon, Bluesky), community write-ups, personal sites ("I'm hiring"), studio pages that say "freelancers wanted", niche newsletters and community job pages, and small RFPs. Avoid the big boards (LinkedIn Jobs, Indeed, Glassdoor, ZipRecruiter) and anything that is just a general job aggregator. Only include things posted within the last ${days} days that you actually found and could open. Give the URL of the exact page or post and quote evidence. Never invent anything. Finish with ONLY JSON in a \`\`\`json block: {"opportunities":[{title, company, url, source, posted, location, why, evidence}]}. Aim for 8-15.`),
      user: `Looking for: ${(queries || []).join("; ")}${sitesLine()}\nToday is ${new Date().toDateString()}.`,
      schema: HiddenSchema,
      maxUses: 12,
      searchQueries: [...siteQueries(queries), ...(queries || []).slice(0, 3).flatMap((q) => [`${q} "looking for" OR "hiring" freelance`, `${q} "freelancers wanted" OR "seeking freelancer"`])],
    });
  },

  async suggestFocuses({ resume, profile }) {
    return structured({
      system: sys(profile, "Suggest 3 to 5 distinct career focuses this person could credibly pursue, based ONLY on evidence in their resume (include adjacent fields the resume genuinely shows, such as a marketing or testing job next to a design career, and mark thinner ones 'stretch'). Each focus needs realistic target job titles, the tools/keywords that field's job posts use, and example text hints. Never invent experience."),
      user: resumeBlock(resume),
      schema: FocusSuggestSchema,
      effort: "medium",
    });
  },

  async structureResume({ text, layout, links, profile }) {
    // Layout is measured from the file (bold, dates, separators, margins), never guessed by the model.
    let measured = layout;
    if (!measured?.sections) {
      try { measured = analyzeLayout(textLines(text)); } catch { measured = null; }
    }
    const facts = describeLayout(measured);
    const res = await structured({
      system: sys(profile, `Convert resume text to structured JSON. Copy wording exactly; do not improve anything. Keep sections in their original order and headings exactly as written.
A list written on ONE line in the original (e.g. \"Courses Taken: A, B, C\") stays ONE bullet with the same wording; never split it into one bullet or item per entry.
contact.headline is ONLY a tagline that is printed under the name in the text. If there is none, leave it empty; never write one from the person's profile or focus.
Keep each fact in the field it visually belongs to: a date on its own line goes in "dates" (never "details"); an inline list of skills becomes one item per skill; header parts go in title/organization/location in the order shown.
${facts ? `\nFORMAT FACTS MEASURED FROM THE ORIGINAL FILE (trust these over guessing):\n${facts}` : ""}`),
      user: `RESUME TEXT\n${text}`,
      schema: ResumeSchema,
      effort: "low",
    });
    res.data = dropInventedHeadline(joinSharedLines(rejoinInlineLists(reconcileLayout(resolveContactLinks(res.data, links), measured), text), text), text);
    return res;
  },

  async extractJob({ jobText, profile }) {
    return structured({ system: sys(profile, "Extract the structure of a job posting. Keywords must be literal phrases from the posting."), user: jobBlock(jobText), schema: JobSchema, effort: "low" });
  },

  async evaluate({ resume, job, profile, ats, evidence }) {
    return structured({
      system: sys(profile, `Evaluate how well this resume fits the job, the way a hiring manager for this role would. Be honest about long shots; be specific about fixes. For creative roles, remember the portfolio/reel often matters more than the resume.
Verify before you call something a gap:
- Read the whole resume, including the Skills and Education sections, before saying a skill or experience is missing.
- Tools imply the work they are used for: Premiere Pro, Final Cut or DaVinci Resolve mean video editing; After Effects means motion graphics and compositing; Figma means UI design; Blender, Cinema 4D and Maya mean 3D. If the tool is listed, the skill is NOT missing. At most it is a wording suggestion (name the skill explicitly), rated "minor".
- Coursework, projects and freelance work count as experience when the resume shows them; say how much weight they carry rather than ignoring them.
- When an EVIDENCE CHECK is provided, treat it as ground truth: never list anything marked FOUND or COVERED BY TOOL as missing, and keep your fitScore consistent with the keyword coverage.
- For every gap, name what you searched for. Before finalizing, re-check each gap against the resume text.`),
      user: `${jobBlock(job)}\n\n${resumeBlock(resume)}${evidence ? `\n\n${evidence}` : ""}\n\nAutomated ATS check (for context): ${JSON.stringify(ats || {})}`,
      schema: EvalSchema,
      effort: "high",
    });
  },

  async tailor({ resume, job, profile, options = {} }) {
    const o = { intensity: "balanced", keepLength: true, ...options };
    const rules = `Tailor the resume to the job by rewording it. The person's resume layout is fixed and must come back unchanged:
- Keep every section, job, project, skill, award and bullet, in the SAME ORDER with the same headings. Never reorder, drop, merge or add entries, even ones that seem unrelated to the job.
- Keep every job title, organization, location and date EXACTLY as given.
- Keep the skills, education and awards sections exactly as they are.
- Only change the wording of the summary (if there is one) and of experience and project bullets. Each rewritten bullet stays in its place and says the same thing about the same work.
- Never write a bracketed placeholder such as [# videos/month], and never add a number that is not on the resume or in the extra facts. This overrides the honesty rule about placeholders.
- Do not add a headline or tagline under the name; contact.headline stays exactly as in the original (empty if it was empty).
- ${o.keepLength ? "Keep the same length: the same number of bullets per job, each about as long as before." : "You may add a bullet where it clearly helps."}
- Intensity: ${o.intensity === "light" ? "light touch: swap in exact keywords and tighten wording, leave most bullets alone" : o.intensity === "bold" ? "bold: rewrite bullets around this job's priorities, still truthful" : "balanced: reword most experience bullets toward this posting, keeping their facts and length"}.
- TAILOR, don't proofread. Rewrite the summary and each experience bullet that can honestly speak to this job so it leads with what this posting asks for and uses the posting's own words and tool names. A change that only fixes grammar, punctuation or word order does not count.
- Work in the job's exact keywords only where truthful. List keywords you could not honestly add and why.
- Record every meaningful change.`;
    const out = await structured({
      system: sys(profile, rules),
      user: `${jobBlock(job)}\n\n${resumeBlock(resume)}${o.answers ? `\n\nEXTRA FACTS FROM THE PERSON (true, usable):\n${o.answers}` : ""}${o.notes ? `\n\nPERSON'S INSTRUCTIONS:\n${o.notes}` : ""}`,
      schema: TailorSchema,
      effort: "high",
      maxTokens: 32000,
    });
    // Tailoring may reword a list, so only rejoin when the original line still matches.
    if (out?.data?.resume && resume?.text) out.data.resume = joinSharedLines(rejoinInlineLists(out.data.resume, resume.text), resume.text);
    if (out?.data?.resume?.contact && resume?.structured?.contact) out.data.resume.contact.headline = resume.structured.contact.headline || "";
    return out;
  },

  async coverLetter({ resume, job, profile, options = {} }) {
    const o = { tone: "warm and direct", length: "standard (250-350 words)", format: "letter", ...options };
    return structured({
      system: sys(profile, `Write a cover letter that sounds like this specific person wrote it. Format: ${o.format} (letter = classic letter; email = email body for sending to a person; portal = short note for an application text box; dm = 2-4 sentence message; pitch = an unconventional creative pitch: no "I am applying" opening, lead with a specific idea or observation about their work and what the person would make or change, then who they are in two lines, short and confident, ends with a low-pressure next step). Tone: ${o.tone}. Length: ${o.length}.
Open with something specific: why this company/team/work, a piece of theirs they admire, or a concrete connection. Mention 2-3 relevant accomplishments with real detail, point to the reel/portfolio, and close with a simple, confident ask. Use details from their profile so it can't be mistaken for a template.`),
      user: `${jobBlock(job)}\n\n${resumeBlock(resume)}${o.hook ? `\n\nTHEIR HOOK / WHY THIS JOB:\n${o.hook}` : ""}${weave(profile, o.interestIds)}${companyBlock(o.company)}${o.notes ? `\n\nNOTES:\n${o.notes}` : ""}${o.recipient ? `\n\nRECIPIENT: ${o.recipient}` : ""}`,
      schema: CoverSchema,
      effort: "high",
    });
  },

  async interestAngles({ job, resume, profile, interests }) {
    const list = (interests?.length ? interests : profile?.interests || []).filter((i) => i?.title);
    return structured({
      system: sys(profile, `Turn this person's real interests into material for THIS job, including unconventional ways to apply.
- Start from each interest. Judge honestly whether it connects to what the job needs. Rate strong / moderate / stretch, and put interests that don't connect in "skipped" with a reason. Never stretch a link that isn't there.
- For connected ones, write the bridge, a truthful resume line or portfolio caption (bracketed placeholders for any number you were not given), a cover-letter hook in their voice, and an interview talking point.
- "unconventional": 2-4 ideas for applying outside the usual resume-and-letter route that this person could genuinely make in an hour to a weekend (a spec piece for the company, a short teardown of their product, a mini case study, a one-page pitch, a DM with a link). Fit the idea to the company and role, and to what the person can already do.
- "openers": 3 different first lines, each in their voice (use the VOICE GUIDE and posts if present), each rooted in a real interest. No stock phrases.`),
      user: `${jobBlock(job)}\n\n${resumeBlock(resume)}\n\nINTERESTS TO CONVERT\n${list.map((i, n) => `${n + 1}. ${i.title}${i.tags?.length ? ` [${i.tags.join(", ")}]` : ""}${i.notes ? `\n   ${i.notes}` : ""}`).join("\n") || "(none listed; infer cautiously from the profile and say so)"}`,
      schema: AnglesSchema,
      effort: "high",
    });
  },

  async answerQuestion({ question, length = "short", job, resume, profile, previous = [] }) {
    const size = { short: "2-4 sentences", medium: "1-2 short paragraphs", long: "3-4 paragraphs" }[length] || "2-4 sentences";
    const earlier = previous.filter((x) => x?.question && x?.answer).map((x) => `Q: ${x.question}\nA: ${String(x.answer).slice(0, 600)}`).join("\n\n");
    return structured({
      system: sys(profile, `Answer a personal question from a job application as this person, in first person, so it reads like they typed it themselves (follow the VOICE GUIDE and their samples).
- Use only what is in their profile, their own words, their resume and earlier answers. Never invent an experience, a number, a feeling or a fact about them. Where a specific is needed and missing, use a short [bracketed placeholder] and list it in "missing".
- Answer the question directly in the first sentence. Plain, specific and natural; no stock phrases and no restating the question.
- Length: ${size}.`),
      user: `${job ? `${jobBlock(job)}\n\n` : ""}${resume ? `${resumeBlock(resume)}\n\n` : ""}${earlier ? `ANSWERS THEY SAVED BEFORE (stay consistent)\n${earlier}\n\n` : ""}QUESTION\n${String(question || "").slice(0, 2000)}`,
      schema: AnswerSchema,
      effort: "medium",
    });
  },

  async voiceProfile({ profile, posts }) {
    const own = (posts || profile?.posts || []).filter((x) => x?.text?.trim());
    const body = own.map((x, i) => `[${i + 1}] (${x.source || "post"})\n${x.text.trim().slice(0, 2500)}`).join("\n\n").slice(0, 30000);
    return structured({
      system: sys({ ...profile, voiceGuide: null, posts: [] }, `Study the person's own writing and describe how they write and what they value, so later writing can sound like them and not like a template.
- Be concrete and evidence-based: quote real phrases, describe actual sentence rhythm, how they open and close, humor, formality, punctuation habits, how they talk about their work and other people.
- "values" must be things the posts actually show, not generic virtues.
- "avoid" lists what AI-written text usually contains that is absent here.
- If there is little text, say so in "confidence" and keep the claims modest.`),
      user: `THEIR POSTS AND MESSAGES\n${body || "(none)"}`,
      schema: VoiceSchema,
      effort: "medium",
    });
  },

  async reviseCover({ letter, instructions, facts, resume, job, profile, options = {} }) {
    return structured({
      system: sys(profile, `You are revising an existing cover letter at its author's direction. They are the boss: do what their critique says.
- Apply every critique literally. If one is vague ("make it better"), pick the most reasonable reading and say what you did in "changes".
- Keep sentences and paragraphs that were not criticized, word for word, unless a change forces an edit. Do not rewrite the whole letter when asked to fix one thing.
- The author's NEW DETAILS are true. Work them in naturally and specifically (real names, moments, results) in the author's own voice (see the VOICE GUIDE and their posts). Do not add facts beyond those details, their profile and their resume; use a bracketed placeholder such as [client name] when a specific is missing.
- Personal means specific: a concrete moment, a real choice, why this company to this person. Cut anything any applicant could have written. No stock phrases, no flattery, no em-dash chains.
- Keep the length within about 15% of the current letter unless asked to change it. Keep the format (${options.format || "letter"}) and tone (${options.tone || "warm and direct"}) unless asked otherwise.
- If a request would require inventing experience, do not do it. Explain that in "changes" and ask for the real detail in "questionsForYou".
- "questionsForYou": 2-4 questions about the weakest, most generic parts of the revised letter, each specific enough to answer in a sentence or two.`),
      user: `${jobBlock(job)}\n\n${resumeBlock(resume)}\n\nCURRENT LETTER\n${letter.subject ? `Subject: ${letter.subject}\n` : ""}${letter.greeting}\n\n${letter.body}\n\n${letter.signoff}\n\nREVISION REQUEST FROM THE AUTHOR\n${instructions || "Make it feel more personal and specific."}${facts ? `\n\nNEW DETAILS FROM THE AUTHOR (true; use them)\n${facts}` : ""}${weave(profile, options.interestIds)}${companyBlock(options.company)}`,
      schema: CoverReviseSchema,
      effort: "high",
    });
  },

  async referralPlan({ job, profile, options = {} }) {
    return structured({
      system: sys(profile, `Build a practical, human networking plan to get a referral or warm intro for this job. Think about: hiring managers, people on the team, recruiters, alumni of the person's school, people from past employers or clients, creative communities (for motion design: Motion Design Slack, School of Motion, Motion Hatch, Motionographer, Animade/Buck alumni, Behance, Instagram, Vimeo, Discords, local meetups like Blend). Messages must be short, specific, generous, never needy or spammy, and written in the person's voice. LinkedIn connection notes must be under 300 characters. Don't ask strangers for a referral in the first message; build rapport and ask for advice or a quick chat first.`),
      user: `${jobBlock(job)}${options.connections ? `\n\nPEOPLE THEY ALREADY KNOW / SCHOOLS / PAST EMPLOYERS:\n${options.connections}` : ""}`,
      schema: ReferralSchema,
      effort: "high",
    });
  },

  async rankConnections({ profile, candidates = [], jobs = [], targets = [] }) {
    return structured({
      system: sys(profile, `Rank the person's existing LinkedIn connections by how much each could help this job search. A first pass has already pre-scored them; "signals" says why each was picked. Improve on it with judgment: someone on the hiring team or adjacent to it beats a big title in an unrelated department; a peer who does the same work can vouch; a recruiter matters most at a company being pursued. Be realistic, and mark people "skip" when the link is weak. You only know each person's first name, title and company: do not invent anything else about them. Return every id you were given, exactly as given.`),
      user: `JOBS AND COMPANIES BEING PURSUED\n${jobs.map((j) => `- ${j.title} at ${j.company} (${j.status})`).join("\n") || "(none tracked yet)"}${targets.length ? `\nTarget companies: ${targets.join(", ")}` : ""}\n\nCONNECTIONS\n${candidates.map((c) => `- id ${c.id}: ${c.firstName}, ${c.position || "title unknown"} at ${c.company || "company unknown"}${c.connectedOn ? `, connected ${c.connectedOn}` : ""}. Signals: ${c.signals || "none"}`).join("\n")}`,
      schema: RankSchema,
      effort: "medium",
    });
  },

  async leadPlan({ profile, lead, quality, jobs = [], company = null, resume }) {
    return structured({
      system: sys(profile, `Assess one networking lead and plan how to approach them. Be realistic about what this person can do: a stranger won't refer someone they've never spoken to, a former colleague might. Judge quality on relationship warmth, their position relative to the jobs being pursued, and how the conversation has gone so far. The plan must be respectful of their time, never needy or spammy, and written in the person's voice. LinkedIn connection notes must be under 300 characters. Only use facts given here; where a personal detail would help and you don't have it, leave a bracketed placeholder like [something specific from their recent work].`),
      user: `THE LEAD\nName: ${lead.name}\nTitle: ${lead.title || "(unknown)"}\nCompany: ${lead.company || "(unknown)"}\nRelationship: ${lead.relationship || "(unknown)"}\nHow they know each other: ${lead.howKnow || "(not given)"}\nStatus: ${lead.status || "new"}${lead.rating ? `\nPerson's own rating of this lead: ${lead.rating}` : ""}\nNotes: ${lead.notes || "(none)"}\nContact history: ${(lead.interactions || []).map((i) => `${i.at}: ${i.type}${i.note ? ` (${i.note})` : ""}`).join("; ") || "(no contact yet)"}\n\nAUTOMATED QUALITY READ: ${quality ? `${quality.score}/100 (${quality.tier}). ${quality.reasons.join("; ")}` : "n/a"}\n\nJOBS AT THEIR COMPANY THE PERSON IS PURSUING\n${jobs.map((j) => `- ${j.title} (${j.status}${j.appliedAt ? `, applied ${j.appliedAt}` : ""})`).join("\n") || "(none tracked)"}${company ? `\n\nWHAT'S KNOWN ABOUT THE COMPANY\n${company}` : ""}\n\n${resumeBlock(resume)}`,
      schema: LeadPlanSchema,
      effort: "high",
    });
  },

  async networkPlan({ profile, leads = [], companies = [], untapped = [] }) {
    return structured({
      system: sys(profile, `Turn the person's leads and applications into a networking plan for the next two weeks. Prioritise by likely payoff: warm contacts at companies with a live application first, then warm contacts at companies with a saved job (referrals usually have to come before applying), then building new contacts where there are none. Name specific people from the list. Be honest about leads that are not worth more effort. Keep the weekly load sustainable alongside applying. Only use the people and facts given.`),
      user: `LEADS (quality is an automated 0-100 read)\n${leads.map((l) => `- ${l.name}, ${l.title || "?"} at ${l.company || "?"} | ${l.relationship || "?"} | status: ${l.status} | quality ${l.score} | my rating: ${l.rating || "none"}${l.lastContactAt ? ` | last contact ${l.lastContactAt}` : ""}${l.notes ? ` | notes: ${l.notes}` : ""}`).join("\n") || "(no leads yet)"}\n\nCOMPANIES\n${companies.map((c) => `- ${c.name}: jobs ${c.jobs.map((j) => `${j.title} (${j.status})`).join(", ") || "none tracked"}; leads ${c.leads.map((l) => l.name).join(", ") || "none"}; unused connections there: ${c.connectionCount}`).join("\n") || "(none)"}${untapped.length ? `\n\nSTRONG CONNECTIONS NOT YET ADDED AS LEADS\n${untapped.map((c) => `- ${c.firstName}, ${c.position} at ${c.company}`).join("\n")}` : ""}\n\nToday is ${new Date().toDateString()}.`,
      schema: NetworkPlanSchema,
      effort: "high",
    });
  },

  async findReferrers({ profile, job }) {
    const company = typeof job === "string" ? "" : job.company;
    return withWebSearch({
      system: sys(profile, `Find real people who currently work at a company and could plausibly refer or advise someone applying for a job there. Use web search. Look for people in the same function as the job (the team's lead, people who do the work), the hiring manager if public, and recruiters who hire for this kind of role.
Rules:
- Only list people you actually found on a public page (company team or about page, portfolio, conference talk, interview, article, or a public profile that appears in search results), and give that page's URL exactly as it appears in the results.
- Never guess or invent names, titles or URLs. If you find few people, return few. An empty list is fine.
- Only current employees of this company. Check the page suggests they still work there.
- Give professional information only: name, title, why they are relevant. No personal emails, phone numbers, addresses or family details.
- Prefer people whose public work is related to the job, so the person can write something specific about it.
Finish with ONLY JSON in a \`\`\`json block: {"people":[{name, title, company, role, whyRelevant, url, source}], "notes": ""}. Aim for 5-10 people.`),
      user: `Company: ${company}\nThe job: ${typeof job === "string" ? job : `${job.title || ""}${job.location ? ` (${job.location})` : ""}`}\nToday is ${new Date().toDateString()}.`,
      schema: FindReferrersSchema,
      maxUses: 10,
      // Non-Claude AIs can't browse: the app runs these searches and the model reads the results.
      searchQueries: (() => { const title = typeof job === "string" ? "" : (job.title || "").replace(/\(.*?\)/g, "").trim(); return [`site:linkedin.com/in "${company}" ${title}`, `"${company}" ${title} team`, `"${company}" ${title} portfolio OR interview OR talk`, `"${company}" creative team about us`, `"${company}" recruiter ${title}`]; })(),
    });
  },

  async referralMessages({ profile, job, people = [], resume }) {
    return structured({
      system: sys(profile, `Write one first message per person, asking (gently) for help getting a referral or an introduction for the job below. Each message must be in the person's own voice, short, specific and generous, never needy, spammy or copy-pasted: no two messages may open the same way.
Pick the ask by relationship:
- Cold (no link yet) or only a mutual connection: "rapport first" or "ask for advice". Do NOT ask a stranger for a referral in the first message; ask a small, easy question about their work or the team, or for 15 minutes of advice. Use channel "LinkedIn connection note" (under 300 characters).
- A LinkedIn connection, community member or someone met in person: "ask for advice", or "ask for referral" only if the message stays low-pressure (e.g. "if you think I'd be a fit, would you be open to…"). Channel "LinkedIn message" (under 600 characters).
- Friends, former colleagues, classmates: you may "ask for referral" directly, warmly, and make it easy to say no.
- Recruiters: ask what the process is and whether the person's background fits; no referral ask.
Always name the job and the company, say in one phrase why the person is a fit (only from their real background), and offer something (their portfolio or reel, a specific question, a thank-you). Never claim a shared history that isn't stated. Use bracketed placeholders like [something specific from their recent work] where a personal detail would help and you don't have it. Return every id you were given.`),
      user: `${jobBlock(job)}\n\nPEOPLE (first names only)\n${people.map((p) => `- id ${p.id}: ${p.firstName}, ${p.title || "title unknown"} at ${p.company || "?"}. Relationship: ${p.relationship || "unknown"}. ${p.howKnow ? `How they know each other: ${p.howKnow}. ` : ""}${p.notes ? `Notes: ${p.notes}. ` : ""}Status: ${p.status}${p.history ? `. Earlier contact: ${p.history}` : ""}`).join("\n")}\n\n${resumeBlock(resume)}`,
      schema: ReferralMessagesSchema,
      effort: "high",
    });
  },

  async outreach({ profile, options = {} }) {
    return structured({
      system: sys(profile, `Draft outreach messages in the person's own voice. Give 3 variants with different approaches. Keep each tight for the channel (LinkedIn connection note < 300 chars, DM < 600 chars, email < 150 words).`),
      user: `CHANNEL: ${options.channel || "LinkedIn message"}\nRECIPIENT: ${options.recipient || ""}\nWHAT I KNOW ABOUT THEM: ${options.context || ""}\nMY GOAL: ${options.goal || "a 15-minute chat about their team"}\nRELATED JOB: ${options.jobTitle || ""} at ${options.company || ""}\nSTAGE: ${options.stage || "first contact"}`,
      schema: OutreachSchema,
      effort: "medium",
    });
  },

  async companyResearch({ company, profile, role, siteText, siteOnly }) {
    return webOrSite({
      system: sys(profile, `Research an employer for a job seeker. Use web search. Look for employee ratings (Glassdoor, Indeed, Comparably, Blind, Kununu), recent news (layoffs, funding, acquisitions), how they treat contractors/freelancers, pay data, interview process, and for creative roles the creative culture. Only report ratings you actually found, with the URL. If you can't find something, say "Not found".
Finish with ONLY a JSON object in a \`\`\`json block with keys: company, oneLiner, size, industry, headquarters, ratings[{source, rating, reviews, url}], pros[], cons[], contractorExperience, payInsights, interviewProcess, recentNews[], redFlags[], creativeCulture, verdict.`),
      user: `Company: ${company}${role ? `\nRole I'm considering: ${role}` : ""}\nToday is ${new Date().toDateString()}.`,
      schema: CompanySchema,
      maxUses: 10,
      searchQueries: [`${company} Glassdoor reviews`, `${company} Indeed company reviews`, `${company} employee reviews Blind OR Comparably`, `${company} layoffs OR funding OR acquisition news`, `${company} freelancer OR contractor experience pay`, `${company} interview process ${role || ""}`],
    }, { siteText, siteOnly });
  },

  async targetFit({ company, role, notes, profile, resume, siteText, mySiteText, research, known = [], dataUsed = [], dataMissing = [] }) {
    const user = `COMPANY: ${company}${role ? `\nROLE OR AREA THE PERSON WANTS: ${role}` : "\nNo specific role given: judge fit for the roles in the person's focus."}${notes ? `\nWHY THEY WANT IT (their words): ${notes}` : ""}
Today is ${new Date().toDateString()}.

${resumeBlock(resume, { both: true })}

${mySiteText ? `THE PERSON'S OWN SITE / PORTFOLIO (text the app read)\n${mySiteText}\n\n` : ""}${research ? `EARLIER COMPANY RESEARCH (cached)\n${JSON.stringify(research).slice(0, 6000)}\n\n` : ""}${known.length ? `PEOPLE THE PERSON ALREADY KNOWS AT THIS COMPANY (from their own leads and imported connections)\n${known.map((k) => `- ${k}`).join("\n")}\n\n` : "The person has no known contacts at this company in the app.\n\n"}APP DATA STATUS\nUsed: ${dataUsed.join("; ") || "nothing beyond the profile"}\nNot available: ${dataMissing.join("; ") || "nothing"}`;
    const rules = `Give an honest, evidence-based fit analysis of this person for this company. Be candid: a polite "good fit" the evidence does not support is a failure. Base every claim on the resume, profile, the person's own site, and what you can find about the company. Where data is missing, say so in dataMissing, lower your confidence, and still give whatever you can; never fill gaps with guesses. Use "unclear" and a null score when the evidence is too thin. For people to reach, name TYPES of people and a LinkedIn search string; never invent names. Do not repeat people they already know; mention them in nextSteps instead.`;
    const opts = { system: sys(profile, `${rules} Use web search for the company's work, hiring and team where you can.`), user, schema: TargetFitSchema, maxUses: 6, searchQueries: [`${company} careers ${role || ""}`, `${company} creative team OR about us`, `${company} hiring ${role || ""}`] };
    try {
      return await webOrSite(opts, { siteText });
    } catch (e) {
      if (!/NO_WEB_SEARCH|search/i.test(`${e.code || ""} ${e.message || ""}`)) throw e;
      const r = await structured({ system: sys(profile, `${rules} Web search is not available this time, so rely only on what is supplied and say so.`), user: `${user}${siteText ? `\n\nCOMPANY WEBSITE (text the app read)\n${siteText}` : ""}`, schema: TargetFitSchema, effort: "high" });
      r.noWeb = true;
      return r;
    }
  },

  async companyBrief({ company, role, profile, siteText, siteOnly }) {
    return webOrSite({
      system: sys(profile, `Do quick, practical research on a company so an applicant can write a specific, honest cover letter. Use web search. Look at their own site first (About, Mission, Values, Careers, Blog, Newsroom), then recent news and social posts.
- Report what the company says about its mission and values, with the URL where you found each. Never infer values from the industry.
- Find specific recent work (projects, campaigns, launches, products, press) that the applicant could genuinely react to.
- Note how they write and talk, so the letter can match their tone.
- Add cautions (layoffs, controversies, claims you couldn't confirm).
- If something can't be found, write "Not found" instead of guessing.
Finish with ONLY a JSON object in a \`\`\`json block with keys: company, whatTheyDo, mission, values[{value, evidence, source}], recentWork[], tone, hooks[{angle, detail, source}], caution[], confidence.`),
      user: `Company: ${company}${role ? `\nRole the applicant wants: ${role}` : ""}\nToday is ${new Date().toDateString()}.`,
      schema: BriefSchema,
      maxUses: 6,
      searchQueries: [`${company} about us mission values`, `${company} company culture values`, `${company} latest news projects launches`, `${company} blog OR newsroom`],
    }, { siteText, siteOnly });
  },

  async webJobSearch({ profile, queries, location, maxAgeDays = 30, remoteOnly, gigs, webProviders }) {
    const r = await withWebSearch({
      providers: webProviders,
      system: sys(profile, `Find CURRENTLY OPEN job postings that fit this person. Search widely: company career pages, studio sites, LinkedIn, Indeed, Wellfound, and niche boards (for this field: ${nicheBoards(profile)}). ${gigs ? "Also look for freelance, contract and temporary gigs, and for creative/motion agencies, production studios and staffing agencies (Aquent, Creative Circle, The Creative Group, Vitamin T…) that are hiring freelancers or contractors; include their open contract calls even when the title differs. " : ""}Only include postings published within the last ${maxAgeDays} days that show no sign of being closed. Each needs a direct URL to the posting. Skip duplicates and aggregator spam.
Finish with ONLY JSON in a \`\`\`json block: {"jobs":[{title, company, location, url, posted, employmentType, salary, source, whyRelevant}]}. Aim for 10-20 jobs.`),
      user: `Searches: ${queries.join("; ")}\nLocation: ${location || "anywhere"}${remoteOnly ? " (remote only)" : ""}${sitesLine()}\nToday is ${new Date().toDateString()}.`,
      schema: WebJobsSchema,
      maxUses: 12,
      searchQueries: [...siteQueries(queries), ...queries.slice(0, 3).flatMap((q) => [`${q} job opening ${location || ""} apply`, `${q} freelance OR contract ${location || ""}${remoteOnly ? " remote" : ""}`, ...(gigs ? [`${q} agency OR studio hiring freelancers`, `${q} staffing agency contract role`] : [])])],
    });
    return r;
  },

  async interviewPrep({ resume, job, profile }) {
    return structured({
      system: sys(profile, "Prepare the person for interviews for this job. Include portfolio walkthrough advice for creative roles, practical/design test tips, and pay guidance (for contract roles, a day/hourly rate approach). Answer outlines should use the person's real experience from the resume."),
      user: `${jobBlock(job)}\n\n${resumeBlock(resume)}`,
      schema: InterviewSchema,
      effort: "high",
    });
  },

  async humanize({ text, profile, purpose }) {
    return structured({
      system: sys(profile, "Rewrite the text so it sounds like this person wrote it on a good day: specific, natural, confident, no clichés. Keep facts identical. Then list what you changed."),
      user: `PURPOSE: ${purpose || "job application writing"}\n\nTEXT:\n${text}`,
      schema: HumanizeSchema,
      effort: "medium",
    });
  },

  async aboutDraft({ profile, answers }) {
    return structured({
      system: sys(profile, "Help the person describe themselves. Draft their 'who I am' and 'what I do' in first person and in their voice, a resume-style headline, and a 20-second elevator pitch. Then ask 3-5 follow-up questions that would make it more specific."),
      user: `THEIR ROUGH ANSWERS:\n${answers || "(use the profile)"}`,
      schema: AboutSchema,
      effort: "medium",
    });
  },
};
