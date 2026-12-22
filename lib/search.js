// Web search for AI providers that have no built-in search (DeepSeek, Gemini, OpenAI-compatible,
// local models). The app runs the searches itself, then hands the results to whichever model you
// picked to read and summarise. Claude doesn't need this: it searches on Anthropic's side.
import { AsyncLocalStorage } from "node:async_hooks";
import { stripHtml } from "./text.js";
import { keysFor } from "./store.js";
import { keyId, recordCall } from "./usage.js";

const UA = { "User-Agent": "Mozilla/5.0 (compatible; CareerCopilot/1.0; personal job search tool)" };

export const SEARCH_PROVIDERS = {
  tinyfish: { label: "TinyFish Search", keyed: true, keyField: "tinyfishApiKey", help: "https://agent.tinyfish.ai/api-keys", minGapMs: 300, note: "Real web search with a free daily allowance. Check TinyFish's current plans." },
  brave: { label: "Brave Search API", keyed: true, keyField: "braveApiKey", help: "https://brave.com/search/api/", minGapMs: 1100, note: "Reliable, but it may need a paid plan or a card on file. Check Brave's current plans before signing up." },
  tavily: { label: "Tavily", keyed: true, keyField: "tavilyApiKey", help: "https://tavily.com", minGapMs: 0, note: "Built for AI use. Check Tavily's current plans and limits before signing up." },
  serper: { label: "Serper (Google results)", keyed: true, keyField: "serperApiKey", help: "https://serper.dev", minGapMs: 0, note: "Google search results through an API. Check Serper's current credits and pricing before signing up." },
  rapidweb: { label: "RapidAPI Web Search", keyed: true, keyField: "rapidApiKey", help: "https://rapidapi.com/letscrape-6bRBa3QguO5/api/real-time-web-search", minGapMs: 0, note: "Google results through RapidAPI, using the RapidAPI key above. You must also subscribe to the \"Real-Time Web Search\" API on RapidAPI (it has a free plan with a small monthly limit)." },
  duckduckgo: { label: "DuckDuckGo (no key, best effort)", keyed: false, minGapMs: 700, note: "Free and needs no account. It gets rate limited or blocked fairly often, so keep it as the last resort behind a keyed provider." },
};

const DEFAULT_ORDER = ["tinyfish", "brave", "tavily", "serper", "rapidweb", "duckduckgo"];
const isReady = (id, s) => !!SEARCH_PROVIDERS[id] && (!SEARCH_PROVIDERS[id].keyed || keysFor(s, SEARCH_PROVIDERS[id].keyField).length > 0);

// A choice made for one request (for example "use only Brave for this company check"). It beats the saved order.
const choice = new AsyncLocalStorage();
export const withSearchChoice = (ids, fn) => (Array.isArray(ids) && ids.length ? choice.run(ids.filter((x) => SEARCH_PROVIDERS[x]), fn) : fn());

/**
 * The providers to try, in order. If you set an order in Settings, that one (providers without a key
 * are skipped). Otherwise every provider that has a key, then DuckDuckGo last.
 */
export function searchOrder(s = {}) {
  const picked = choice.getStore();
  if (picked?.length) { const ok = [...new Set(picked)].filter((id) => isReady(id, s)); if (ok.length) return ok; }
  const saved = Array.isArray(s.searchProviders) ? s.searchProviders.filter((id) => SEARCH_PROVIDERS[id]) : null;
  let ids;
  if (saved?.length) ids = saved;
  else {
    ids = DEFAULT_ORDER.filter((id) => isReady(id, s) && id !== "duckduckgo");
    // An older install picked a single provider: honour it first.
    if (s.searchProvider && s.searchProvider !== "duckduckgo" && isReady(s.searchProvider, s)) ids = [s.searchProvider, ...ids.filter((x) => x !== s.searchProvider)];
    ids.push("duckduckgo");
  }
  return [...new Set(ids)].filter((id) => isReady(id, s));
}

export function searchStatus(s) {
  const order = searchOrder(s);
  const labels = order.map((id) => SEARCH_PROVIDERS[id].label.replace(/ \(.*\)$/, ""));
  return { provider: order[0] || "duckduckgo", providers: order, label: labels.length > 1 ? `${labels[0]} (+${labels.length - 1} more as backup)` : labels[0] || "none", ready: order.length > 0, keyed: !!order[0] && SEARCH_PROVIDERS[order[0]].keyed };
}

/** "https://www.motionographer.com/jobs/" -> "motionographer.com". Lines that aren't a site are dropped. */
export function siteDomains(list = []) {
  const out = [];
  for (const raw of list || []) {
    let t = String(raw || "").trim().toLowerCase();
    if (!t) continue;
    t = t.replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").split(/[/?#\s]/)[0];
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(t) && !out.includes(t)) out.push(t);
  }
  return out.slice(0, 20);
}

// ---------- Errors, cooldowns and pacing ----------

class SearchError extends Error {
  constructor(message, { status = 0, kind = "other", retryAfterMs = 0 } = {}) {
    super(message);
    this.status = status;
    this.kind = kind; // "limit" (rate or quota), "auth" (bad key), "blocked" (human check), "other"
    this.retryAfterMs = retryAfterMs;
  }
}

// A provider that just hit a limit is skipped for a while, so every search doesn't wait on it first.
const cooldown = new Map(); // id -> { until, why }
const COOL = { limit: 90 * 1000, quota: 6 * 3600 * 1000, auth: 3600 * 1000, blocked: 10 * 60 * 1000 };

export function coolOff(id, err) {
  const quota = err.kind === "limit" && (err.status === 402 || /quota|exceed|monthly|credits?|usage limit|out of/i.test(err.message));
  const ms = quota ? COOL.quota : err.kind === "limit" ? Math.max(err.retryAfterMs || 0, COOL.limit) : COOL[err.kind];
  if (ms) cooldown.set(id, { until: Date.now() + ms, why: quota ? "monthly limit reached" : err.kind === "limit" ? "rate limited" : err.kind === "auth" ? "key rejected" : "blocked" });
}
const coolingUntil = (id) => { const c = cooldown.get(id); if (!c) return 0; if (c.until <= Date.now()) { cooldown.delete(id); return 0; } return c.until; };
/** For the Settings screen: which providers are paused right now, and why. */
export const searchHealth = () => Object.fromEntries([...cooldown].filter(([id]) => !id.includes("#") && coolingUntil(id)).map(([id, c]) => [id, { until: c.until, why: c.why }]));
export const _resetSearchState = () => { cooldown.clear(); gates.clear(); };

const gates = new Map();
function gate(id) {
  const gap = SEARCH_PROVIDERS[id].minGapMs || 0;
  if (!gap) return Promise.resolve();
  const prev = gates.get(id) || Promise.resolve();
  const next = prev.then(() => new Promise((r) => setTimeout(r, gap)));
  gates.set(id, next);
  return prev;
}

async function get(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20000);
  try {
    const r = await fetch(url, { ...opts, headers: { ...UA, ...(opts.headers || {}) }, signal: ctrl.signal });
    if (!r.ok) {
      let detail = "";
      try { detail = String((await r.text()) || "").replace(/\s+/g, " ").slice(0, 160); } catch { /* ignore */ }
      const kind = r.status === 429 || r.status === 402 ? "limit" : r.status === 401 || r.status === 403 ? (/quota|limit|exceed|credit/i.test(detail) ? "limit" : "auth") : "other";
      const ra = Number(r.headers.get("retry-after"));
      throw new SearchError(`HTTP ${r.status}${detail ? `: ${detail}` : ""}`, { status: r.status, kind, retryAfterMs: Number.isFinite(ra) && ra > 0 ? ra * 1000 : 0 });
    }
    return r;
  } catch (e) {
    if (e instanceof SearchError) throw e;
    if (e.name === "AbortError") throw new SearchError("timed out");
    const cause = e.cause?.code || e.cause?.message;
    throw cause && e.message === "fetch failed" ? new SearchError(`network error (${String(cause).slice(0, 60)})`) : e;
  } finally {
    clearTimeout(t);
  }
}

const adapters = {
  async tinyfish(q, n, s) {
    const r = await get(`https://api.search.tinyfish.ai?query=${encodeURIComponent(q)}`, { headers: { Accept: "application/json", "X-API-Key": s.tinyfishApiKey } });
    const d = await r.json();
    return (d.results || []).slice(0, n).map((x) => ({ title: x.title, url: x.url, snippet: stripHtml(x.snippet || "") }));
  },
  async brave(q, n, s) {
    const r = await get(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${n}`, { headers: { Accept: "application/json", "X-Subscription-Token": s.braveApiKey } });
    const d = await r.json();
    return (d.web?.results || []).map((x) => ({ title: x.title, url: x.url, snippet: stripHtml(x.description || "") }));
  },
  async tavily(q, n, s) {
    const r = await get("https://api.tavily.com/search", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.tavilyApiKey}` }, body: JSON.stringify({ query: q, max_results: n, search_depth: "basic" }) });
    const d = await r.json();
    return (d.results || []).map((x) => ({ title: x.title, url: x.url, snippet: String(x.content || "").slice(0, 400) }));
  },
  async serper(q, n, s) {
    const r = await get("https://google.serper.dev/search", { method: "POST", headers: { "Content-Type": "application/json", "X-API-KEY": s.serperApiKey }, body: JSON.stringify({ q, num: n }) });
    const d = await r.json();
    return (d.organic || []).map((x) => ({ title: x.title, url: x.link, snippet: x.snippet || "" }));
  },
  // OpenWeb Ninja's Real-Time Web Search on RapidAPI. Same RapidAPI key as JSearch; needs its own (free) subscription.
  async rapidweb(q, n, s) {
    const r = await get(`https://real-time-web-search.p.rapidapi.com/search?q=${encodeURIComponent(q)}&limit=${Math.min(n, 20)}`, { headers: { "x-rapidapi-key": s.rapidApiKey, "x-rapidapi-host": "real-time-web-search.p.rapidapi.com" } });
    recordCall(`rapidweb:${keyId(s.rapidApiKey)}`, r.headers);
    const d = await r.json();
    const list = Array.isArray(d.data) ? d.data : Array.isArray(d.data?.organic_results) ? d.data.organic_results : [];
    return list.map((x) => ({ title: x.title || "", url: x.url || x.link || "", snippet: x.snippet || x.description || "" })).filter((x) => x.url);
  },
  async duckduckgo(q, n) {
    const r = await get(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`);
    const html = await r.text();
    const out = [];
    const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/g;
    for (const m of html.matchAll(re)) {
      let url = m[1].replace(/&amp;/g, "&");
      const wrapped = url.match(/[?&]uddg=([^&]+)/);
      if (wrapped) url = decodeURIComponent(wrapped[1]);
      else if (url.startsWith("//")) url = `https:${url}`;
      if (!/^https?:\/\//.test(url) || /duckduckgo\.com\/y\.js/.test(url)) continue;
      out.push({ title: stripHtml(m[2]), url, snippet: stripHtml(m[3] || "") });
      if (out.length >= n) break;
    }
    if (!out.length && /anomaly|captcha|unusual traffic|blocked/i.test(html)) throw new SearchError("DuckDuckGo is asking for a human check (rate limited)", { kind: "blocked" });
    return out;
  },
};

/**
 * One query: try each provider in order, moving on when one is rate limited, out of quota, blocked or down.
 * A provider with several saved keys tries them one after another before it counts as failed.
 */
async function searchOne(q, n, s, order, errors, used) {
  for (let i = 0; i < order.length; i++) {
    const id = order[i];
    if (coolingUntil(id)) continue;
    const field = SEARCH_PROVIDERS[id].keyField;
    const keys = field ? keysFor(s, field) : [null];
    try {
      let res, lastErr;
      for (const k of keys) {
        const kid = k ? `${id}#${keyId(k)}` : id;
        if (k && keys.length > 1 && coolingUntil(kid)) continue;
        try {
          await gate(id);
          res = await adapters[id](q, n, k ? { ...s, [field]: k } : s);
          break;
        } catch (e) {
          lastErr = e;
          if (e instanceof SearchError && k && keys.length > 1) { coolOff(kid, e); continue; }
          throw e;
        }
      }
      if (res === undefined) { if (lastErr) throw lastErr; continue; }
      used.add(id);
      // A silent empty answer from DuckDuckGo usually means it is blocking us: let the next provider try.
      if (!res.length && id === "duckduckgo" && order.slice(i + 1).some((x) => !coolingUntil(x))) continue;
      return res;
    } catch (e) {
      errors.push(`${SEARCH_PROVIDERS[id].label.replace(/ \(.*\)$/, "")}: ${String(e.message || e)}`);
      if (e instanceof SearchError) coolOff(id, e);
    }
  }
  return [];
}

/**
 * Run several searches and merge the results, with automatic failover between the providers you set up.
 * Throws only if every provider failed for every search.
 * @returns {{results: {title, url, snippet}[], errors: string[], used: string[]}}
 */
export async function searchWeb(queries, s, { perQuery = 6, max = 40 } = {}) {
  const order = searchOrder(s);
  if (!order.length) throw new Error("No web search provider is available. Add a search key in Settings.");
  const list = [...new Set(queries.map((q) => String(q).trim()).filter(Boolean))].slice(0, 12);
  const results = [], errors = [], used = new Set();
  const seen = new Set();
  // A few at a time; each provider also paces itself (Brave allows about one request a second).
  for (let i = 0; i < list.length; i += 3) {
    const part = await Promise.all(list.slice(i, i + 3).map((q) => searchOne(q, perQuery, s, order, errors, used)));
    for (const p of part) for (const r of p) if (r.url && !seen.has(r.url)) { seen.add(r.url); results.push(r); }
  }
  if (!results.length && errors.length) {
    const paused = Object.keys(searchHealth());
    throw new Error(`Web search failed (${[...new Set(errors)].slice(0, 3).join(" · ")}).${paused.length ? ` Paused for a while: ${paused.join(", ")}.` : ""}`);
  }
  return { results: results.slice(0, max), errors: [...new Set(errors)], used: [...used] };
}

/** Search results as text a model can read. */
export function resultsToText(results) {
  return results.map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`).join("\n\n");
}
