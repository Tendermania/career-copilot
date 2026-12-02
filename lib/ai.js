// AI features. Claude (default) or DeepSeek. Every task returns JSON validated
// against a zod schema: Claude via structured outputs, DeepSeek via JSON mode
// plus validation and one repair round. Web-backed tasks (company research,
// web job search) use Claude's server-side web search tool; DeepSeek's API has
// no web search, so those tasks explain that instead.
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { settings } from "./store.js";

function aiError(status, code, message) {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  e.expose = true; // message is already written for the person using the app
  return e;
}

const PROVIDERS = {
  claude: { label: "Claude", keyField: "anthropicApiKey", webSearch: true, keyHelp: "console.anthropic.com → API keys" },
  deepseek: { label: "DeepSeek", keyField: "deepseekApiKey", webSearch: false, keyHelp: "platform.deepseek.com → API keys" },
  // Ollama, LM Studio, llama.cpp, Jan… anything on this computer that speaks the OpenAI chat API. No key, nothing leaves the machine.
  local: { label: "Local AI", keyField: null, webSearch: false, keyHelp: "" },
};

/** Connection details for the OpenAI-compatible providers (DeepSeek and Local AI). */
function compatConfig(provider, s = settings()) {
  if (provider === "local") return { id: "local", label: "Local AI", baseUrl: (s.localBaseUrl || "").replace(/\/$/, ""), apiKey: s.localApiKey || "", model: s.localModel, timeoutMs: 30 * 60 * 1000 };
  return { id: "deepseek", label: "DeepSeek", baseUrl: (s.deepseekBaseUrl || "").replace(/\/$/, ""), apiKey: s.deepseekApiKey, model: s.deepseekModel, timeoutMs: 10 * 60 * 1000 };
}

/** Which AI provider is active and what it can do. */
export function aiStatus(s = settings()) {
  const id = PROVIDERS[s.aiProvider] ? s.aiProvider : "claude";
  const p = PROVIDERS[id];
  const ready = id === "local" ? !!(s.localBaseUrl && s.localModel) : !!s[p.keyField];
  return { provider: id, label: p.label, ready, webSearch: p.webSearch, local: id === "local", model: id === "deepseek" ? s.deepseekModel : id === "local" ? s.localModel : s.model };
}

export function requireAi(s = settings()) {
  const a = aiStatus(s);
  if (!a.ready) {
    if (a.provider === "local") throw aiError(400, "NO_API_KEY", "Local AI isn't set up yet. In Settings, choose Local AI, enter the address of the program running on this computer (for Ollama: http://localhost:11434/v1) and pick a model. Everything else works without it.");
    throw aiError(400, "NO_API_KEY", `No ${a.label} API key yet. Add one in Settings (${PROVIDERS[a.provider].keyHelp}). Everything else works without it.`);
  }
  return a;
}

let cached = { key: "", client: null };
function client() {
  const s = settings();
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
    p.whoIAm && `Who I am (in their words): ${p.whoIAm}`,
    p.whatIDo && `What I do / my craft: ${p.whatIDo}`,
    p.proudestWork && `Work I'm proudest of: ${p.proudestWork}`,
    p.values && `What matters to me in a job: ${p.values}`,
    p.workStyle && `How I like to work: ${p.workStyle}`,
    p.story && `Career story / context (gaps, pivots, why this field): ${p.story}`,
    p.goals && `Goals: ${p.goals}`,
    p.dealBreakers && `Deal-breakers: ${p.dealBreakers}`,
    p.preferences && `Preferences: ${JSON.stringify(p.preferences)}`,
    p.voiceSamples && `Samples of how I write (match this voice):\n${p.voiceSamples}`,
  ].filter(Boolean);
  return `ABOUT THE PERSON\n${lines.join("\n")}`;
}

// Streams under the hood: the SDK refuses non-streaming requests whose max_tokens
// could take over 10 minutes (tailor uses 32k), and streaming avoids idle timeouts.
async function send(c, body) {
  return c.beta.messages.stream(body).finalMessage();
}

async function create(params) {
  const s = settings();
  const c = client();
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

async function structured({ system, user, schema, effort = "medium", maxTokens = 16000 }) {
  const provider = requireAi().provider;
  if (provider !== "claude") return compatStructured(compatConfig(provider), { system, user, schema, maxTokens });
  const format = zodOutputFormat(schema);
  const msg = await create({
    max_tokens: maxTokens,
    system,
    messages: [{ role: "user", content: user }],
    output_config: { effort, format: { type: format.type, schema: format.schema } },
  });
  checkStop(msg);
  return { data: format.parse(textOf(msg)), usage: msg.usage, model: msg.model };
}

// ---------- OpenAI-compatible providers (DeepSeek, Local AI): chat completions, JSON mode ----------

// mode: "schema" (JSON-schema constrained output), "object" (any JSON object) or "none" (rely on the prompt).
async function compatChat(cfg, messages, maxTokens, { mode = cfg.id === "local" ? "schema" : "object", jsonSchema = null } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs);
  const where = cfg.id === "local" ? ` at ${cfg.baseUrl}` : "";
  const headers = { "Content-Type": "application/json" };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  let r;
  try {
    r = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: cfg.model, messages, ...responseFormat(mode, jsonSchema), max_tokens: maxTokens, stream: true, stream_options: { include_usage: true } }),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    if (e.name === "AbortError") throw aiError(504, "NETWORK", `${cfg.label} took too long to answer. Try again${cfg.id === "local" ? " (a smaller model is faster)" : ""}.`);
    if (cfg.id === "local") throw aiError(504, "NETWORK", `Couldn't reach your local AI${where}. Is Ollama / LM Studio running, with its server turned on? You can test the connection in Settings.`);
    throw aiError(504, "NETWORK", `Couldn't reach ${cfg.label}. Check your internet connection.`);
  }
  if (!r.ok) {
    clearTimeout(timer);
    let detail = "";
    try { detail = (await r.json())?.error?.message || ""; } catch { /* not json */ }
    // Servers differ in what they accept: step down schema -> object -> none. The prompt always asks for JSON anyway.
    if (r.status === 400 && /response_format|json_schema|json_object|grammar|schema/i.test(detail) && mode !== "none") return compatChat(cfg, messages, maxTokens, { mode: mode === "schema" ? "object" : "none", jsonSchema });
    if (r.status === 401) throw aiError(401, "BAD_API_KEY", cfg.id === "local" ? "Your local AI server asked for a key. Add it in Settings → Local AI." : "DeepSeek rejected the API key. Check it in Settings (platform.deepseek.com → API keys).");
    if (r.status === 402) throw aiError(402, "NO_CREDIT", "Your DeepSeek balance is empty. Top up at platform.deepseek.com.");
    if (r.status === 429) throw aiError(429, "RATE_LIMIT", `${cfg.label} is rate limiting requests. Wait a minute and try again.`);
    if (r.status === 404 || (r.status === 400 && /model/i.test(detail))) throw aiError(400, "BAD_MODEL", `${cfg.label} doesn't have the model "${cfg.model}". ${cfg.id === "local" ? "Pick one of your installed models in Settings (or install it first, e.g. “ollama pull " + cfg.model + "”)." : "Check the model name in Settings."}${detail ? ` (${detail})` : ""}`);
    if (r.status >= 500) throw aiError(503, "OVERLOADED", `${cfg.label} is having trouble right now. Try again in a minute.${detail && cfg.id === "local" ? ` (${detail})` : ""}`);
    throw aiError(r.status, "PROVIDER_ERROR", `${cfg.label} error ${r.status}${detail ? `: ${detail}` : ""}`);
  }
  // Read the server-sent events; streaming avoids idle timeouts on long answers.
  let text = "", finish = null, usage = null, model = cfg.model, buf = "";
  const decoder = new TextDecoder();
  try {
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
  } finally {
    clearTimeout(timer);
  }
  if (finish === "length") throw aiError(422, "TOO_LONG", `The answer was too long and got cut off.${cfg.id === "local" ? " Local models stop at their context limit: raise the model's context length (in Ollama or LM Studio), or try a shorter input." : " Try a shorter input."}`);
  if (finish === "content_filter") throw aiError(422, "DECLINED", `${cfg.label} declined this request. Try another provider in Settings.`);
  return { text, usage, model };
}

function responseFormat(mode, jsonSchema) {
  if (mode === "schema" && jsonSchema) return { response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: jsonSchema } } };
  if (mode === "none") return {};
  return { response_format: { type: "json_object" } };
}

const cleanSchema = (js) => { const { $schema, ...rest } = js; return rest; };

// Ollama's own API accepts a JSON schema that the model is forced to follow, and lets us set the context window
// (its OpenAI-compatible endpoint ignores both, which is why small models failed so often).
const ollamaCache = new Map();
async function isOllama(baseUrl) {
  if (ollamaCache.has(baseUrl)) return ollamaCache.get(baseUrl);
  let ok = false;
  try {
    const r = await fetch(`${new URL(baseUrl).origin}/api/version`, { signal: AbortSignal.timeout(2500) });
    ok = r.ok && !!(await r.json().catch(() => ({})))?.version;
  } catch { /* not Ollama, or not running (the chat call will say so) */ }
  ollamaCache.set(baseUrl, ok);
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
  const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs);
  let r;
  try {
    r = await fetch(`${new URL(cfg.baseUrl).origin}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: cfg.model, messages, stream: true, format: jsonSchema, options: { num_ctx: numCtx, num_predict: numPredict, temperature: 0.2 } }),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    if (e.name === "AbortError") throw aiError(504, "NETWORK", "Your local AI took too long to answer. A smaller model is faster.");
    throw aiError(504, "NETWORK", `Couldn't reach Ollama at ${cfg.baseUrl}. Is it running?`);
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

async function compatStructured(cfg, { system, user, schema, maxTokens }) {
  const sysText = (Array.isArray(system) ? system.map((b) => b.text).join("\n\n") : system) +
    `\n\nOUTPUT FORMAT\nReply with ONLY a json object (no prose, no code fences) that matches this JSON Schema exactly. Include every property; use "" or [] when there is nothing to say.\n${JSON.stringify(z.toJSONSchema(schema))}`;
  const messages = [{ role: "system", content: sysText }, { role: "user", content: user }];
  let usage = null, model = null, lastIssues = "";
  const jsonSchema = cleanSchema(z.toJSONSchema(schema));
  const native = cfg.id === "local" && (await isOllama(cfg.baseUrl));
  // Up to 3 calls: empty replies happen occasionally in JSON mode; invalid JSON gets repair rounds.
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = native ? await ollamaChat(cfg, messages, maxTokens, jsonSchema) : await compatChat(cfg, messages, maxTokens, { jsonSchema });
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
  throw aiError(502, "BAD_OUTPUT", cfg.id === "local" ? `Your local model's answer didn't match the expected format${why}. Try a larger model (7B+; llama3.1:8b or qwen2.5:7b), and make sure its context length is 16k or more. Or switch to Claude or DeepSeek in Settings.` : "DeepSeek's answer didn't match the expected format. Try again, or switch to Claude in Settings.");
}

/** Models available on a local server, for the Settings screen. */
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

function extractJson(text) {
  // Reasoning models (Qwen3, DeepSeek-R1…) put their thinking in <think> tags before the answer.
  text = String(text).replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*<\/think>/i, "");
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fence ? fence[1] : text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  return JSON.parse(raw);
}

async function withWebSearch({ system, user, schema, maxUses = 8, effort = "medium" }) {
  const a = requireAi();
  if (!a.webSearch) throw aiError(400, "NO_WEB_SEARCH", `This feature searches the web, which ${a.label} can't do. Switch the AI provider to Claude in Settings to use it.`);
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
  strengths: z.array(z.object({ point: z.string(), evidence: z.string().describe("The resume line or profile detail that proves it, quoted or closely paraphrased") })),
  gaps: z.array(z.object({
    requirement: z.string().describe("The job requirement, in the posting's words"),
    severity: z.enum(["dealbreaker", "major", "minor"]),
    status: z.enum(["on your resume but easy to miss", "you have it but it's not on the resume", "partially", "missing"]).describe("'missing' ONLY if nothing in the resume or profile relates to it"),
    resumeEvidence: z.string().describe("The closest thing in the resume, quoted. Empty string only if truly nothing relates."),
    suggestion: z.string(),
  })),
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
  placeholders: z.array(z.string()),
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

const EVAL_RULES = `Evaluate how well this resume fits the job, the way a fair hiring manager for this role would. Be honest about long shots and specific about fixes.

Evidence rules (these matter more than anything else):
- Before you call any requirement a gap, search the WHOLE resume for it: job titles, summary, skills lists, every bullet, education, projects. Then check the profile.
- Count different wording as the same thing: "social media marketing" covers "social media marketer / management / strategy"; a tool named in a bullet counts as knowing the tool; a job title counts as experience in that function.
- Never say or imply the person has no experience or qualifications in an area that appears anywhere on their resume. If it is there but thin, short on years, or buried, say exactly that: status "partially" or "on your resume but easy to miss", and quote the line in resumeEvidence.
- Use status "missing" only when nothing in the resume or profile relates to the requirement. Use "you have it but it's not on the resume" when the profile shows it and the resume doesn't.
- Every strength needs evidence quoted from the resume. The headline, recruiterSixSeconds and fitScore must agree with the strengths and gaps you list.
- Judge against THIS job, even if it is outside the person's current job focus. The focus only says what they mostly search for; it is not a limit on what they are qualified for.
- The automated checks are literal text searches. A term listed as not found only means that exact wording is absent, not that the person lacks the skill. Lines listed under VERIFIED RESUME EVIDENCE are definitely in the resume.
- For roles where a portfolio or reel matters, say what to lead with; for other roles, use portfolioAdvice for work samples or proof points instead (or say none are needed).`;

export const tasks = {
  async structureResume({ text, profile }) {
    return structured({
      system: sys(profile, "Convert resume text to structured JSON. Copy wording exactly; do not improve anything. Keep sections in their original order and headings exactly as written. Record the visual format conventions you can infer."),
      user: `RESUME TEXT\n${text}`,
      schema: ResumeSchema,
      effort: "low",
    });
  },

  async extractJob({ jobText, profile }) {
    return structured({ system: sys(profile, "Extract the structure of a job posting. Keywords must be literal phrases from the posting."), user: jobBlock(jobText), schema: JobSchema, effort: "low" });
  },

  async evaluate({ resume, job, profile, ats, coverage = [], corrections = [], previous = null }) {
    const found = coverage.length ? `\n\nVERIFIED RESUME EVIDENCE (automated search; each line below IS in the resume)\n${coverage.map((c) => `- ${c.term}: "${c.quote}"`).join("\n")}` : "";
    const redo = corrections.length
      ? `\n\nCORRECTION NEEDED\nYour first evaluation${previous ? ` (headline: "${previous.headline}", score ${previous.fitScore})` : ""} listed these as gaps, but an automated search found matching lines in the resume:\n${corrections.map((c) => `- You said "${c.requirement}" was ${c.status}. Resume line: "${c.quote}"`).join("\n")}\nRe-read the resume and evaluate again from scratch. Where a line covers the requirement, it is a strength, not a gap. Where it only partly covers it, say precisely what is short (years, scale, seniority, a specific tool) and quote the line. Make the score, verdict and headline consistent with that.`
      : "";
    return structured({
      system: sys(profile, EVAL_RULES),
      user: `${jobBlock(job)}\n\n${resumeBlock(resume, { both: true })}${found}\n\nAutomated literal keyword check (context only): ${JSON.stringify(ats || {})}${redo}`,
      schema: EvalSchema,
      effort: "high",
    });
  },

  async tailor({ resume, job, profile, options = {} }) {
    const o = { intensity: "balanced", keepLength: true, ...options };
    const rules = `Tailor the resume to the job while preserving the person's resume FORMAT:
- Keep the same sections, in the same order, with the same headings and the same format conventions (bullet char, date style, heading case, item layout).
- Keep every job title, organization, location and date EXACTLY as given.
- ${o.keepLength ? "Keep roughly the same length: each item keeps its bullet count (±1), bullets stay about as long." : "You may add or remove bullets where it clearly helps."}
- Intensity: ${o.intensity === "light" ? "light touch — swap in exact keywords, reorder bullets, tighten wording" : o.intensity === "bold" ? "bold — rewrite bullets around this job's priorities and rewrite the summary, still truthful" : "balanced — rewrite weak bullets, reorder for relevance, adjust summary and skills ordering"}.
- Work in the job's exact keywords only where truthful. List keywords you could not honestly add and why.
- Put the most relevant experience and skills first within each section.
- Record every meaningful change.`;
    return structured({
      system: sys(profile, rules),
      user: `${jobBlock(job)}\n\n${resumeBlock(resume)}${o.answers ? `\n\nEXTRA FACTS FROM THE PERSON (true, usable):\n${o.answers}` : ""}${o.notes ? `\n\nPERSON'S INSTRUCTIONS:\n${o.notes}` : ""}`,
      schema: TailorSchema,
      effort: "high",
      maxTokens: 32000,
    });
  },

  async coverLetter({ resume, job, profile, options = {} }) {
    const o = { tone: "warm and direct", length: "standard (250-350 words)", format: "letter", ...options };
    return structured({
      system: sys(profile, `Write a cover letter that sounds like this specific person wrote it. Format: ${o.format} (letter = classic letter; email = email body for sending to a person; portal = short note for an application text box; dm = 2-4 sentence message). Tone: ${o.tone}. Length: ${o.length}.
Open with something specific: why this company/team/work, a piece of theirs they admire, or a concrete connection. Mention 2-3 relevant accomplishments with real detail, point to the reel/portfolio, and close with a simple, confident ask. Use details from their profile so it can't be mistaken for a template.`),
      user: `${jobBlock(job)}\n\n${resumeBlock(resume)}${o.hook ? `\n\nTHEIR HOOK / WHY THIS JOB:\n${o.hook}` : ""}${o.notes ? `\n\nNOTES:\n${o.notes}` : ""}${o.recipient ? `\n\nRECIPIENT: ${o.recipient}` : ""}`,
      schema: CoverSchema,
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

  async companyResearch({ company, profile, role }) {
    return withWebSearch({
      system: sys(profile, `Research an employer for a job seeker. Use web search. Look for employee ratings (Glassdoor, Indeed, Comparably, Blind, Kununu), recent news (layoffs, funding, acquisitions), how they treat contractors/freelancers, pay data, interview process, and for creative roles the creative culture. Only report ratings you actually found, with the URL. If you can't find something, say "Not found".
Finish with ONLY a JSON object in a \`\`\`json block with keys: company, oneLiner, size, industry, headquarters, ratings[{source, rating, reviews, url}], pros[], cons[], contractorExperience, payInsights, interviewProcess, recentNews[], redFlags[], creativeCulture, verdict.`),
      user: `Company: ${company}${role ? `\nRole I'm considering: ${role}` : ""}\nToday is ${new Date().toDateString()}.`,
      schema: CompanySchema,
      maxUses: 10,
    });
  },

  async webJobSearch({ profile, queries, location, maxAgeDays = 30, remoteOnly }) {
    const r = await withWebSearch({
      system: sys(profile, `Find CURRENTLY OPEN job postings that fit this person. Search widely: company career pages, studio sites, LinkedIn, Indeed, Wellfound, and niche boards (for motion design: Motionographer jobs, School of Motion job board, ProductionHUB, Mandy, Working Not Working, Dribbble jobs, Behance jobs, Creativepool, Krop). Only include postings published within the last ${maxAgeDays} days that show no sign of being closed. Each needs a direct URL to the posting. Skip duplicates and aggregator spam.
Finish with ONLY JSON in a \`\`\`json block: {"jobs":[{title, company, location, url, posted, employmentType, salary, source, whyRelevant}]}. Aim for 10-20 jobs.`),
      user: `Searches: ${queries.join("; ")}\nLocation: ${location || "anywhere"}${remoteOnly ? " (remote only)" : ""}\nToday is ${new Date().toDateString()}.`,
      schema: WebJobsSchema,
      maxUses: 12,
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
