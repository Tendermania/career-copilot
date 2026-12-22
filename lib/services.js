// Every service that takes an API key, and the rules for which saved key is used.
// Pure functions only (store.js uses them while loading settings).
import { createHash } from "node:crypto";
import { COMPAT, fieldsFor } from "./providers.js";

/** A short, non-reversible id for a key, so it can be referred to without sending or storing it again. */
export const keyId = (key) => createHash("sha256").update(String(key)).digest("hex").slice(0, 8);

export const SERVICES = [
  { field: "anthropicApiKey", env: "ANTHROPIC_API_KEY", name: "Claude (Anthropic)", group: "AI", provider: "claude", help: "https://console.anthropic.com/settings/keys" },
  ...Object.entries(COMPAT).filter(([, p]) => !p.local).map(([id, p]) => ({ field: fieldsFor(id).key, env: `${id.toUpperCase()}_API_KEY`, name: p.label, group: "AI", provider: id, help: p.help })),
  { field: "apifyApiKey", env: "APIFY_API_TOKEN", name: "Apify", group: "LinkedIn", help: "https://console.apify.com/settings/integrations", note: "LinkedIn jobs, people, companies and posts." },
  { field: "rapidApiKey", env: "RAPIDAPI_KEY", name: "RapidAPI (JSearch)", group: "Job search", help: "https://rapidapi.com/letscrape-6bRBa3QguO5/api/jsearch", note: "Job search across LinkedIn, Indeed, Glassdoor and more." },
  { field: "openwebninjaApiKey", env: "OPENWEBNINJA_API_KEY", name: "OpenWeb Ninja (JSearch)", group: "Job search", help: "https://app.openwebninja.com/api/jsearch", note: "The same JSearch job data, bought from its maker." },
  { field: "joobleApiKey", env: "JOOBLE_API_KEY", name: "Jooble", group: "Job search", help: "https://jooble.org/api/about" },
  { field: "findworkApiKey", env: "FINDWORK_API_KEY", name: "Findwork", group: "Job search", help: "https://findwork.dev/developers/" },
  { field: "tinyfishApiKey", env: "TINYFISH_API_KEY", name: "TinyFish", group: "Web search", help: "https://agent.tinyfish.ai/api-keys", note: "Web search and reading pages built with JavaScript." },
  { field: "braveApiKey", env: "BRAVE_API_KEY", name: "Brave Search", group: "Web search", help: "https://brave.com/search/api/" },
  { field: "tavilyApiKey", env: "TAVILY_API_KEY", name: "Tavily", group: "Web search", help: "https://tavily.com" },
  { field: "serperApiKey", env: "SERPER_API_KEY", name: "Serper", group: "Web search", help: "https://serper.dev" },
  { field: "prospeoApiKey", env: "PROSPEO_API_KEY", name: "Prospeo", group: "Contacts", help: "https://prospeo.io", note: "Finds the people in a job's hiring chain." },
];
export const serviceFor = (field) => SERVICES.find((s) => s.field === field);

const clean = (v) => String(v || "").trim();

/** Every key for a field: the one in use first. Each is { key, id, on, fromEnv }. */
export function keyList(saved, field, env = process.env) {
  const svc = serviceFor(field);
  const extra = saved?.extraKeys?.[field] || [];
  const fromEnv = clean(svc && env[svc.env]);
  const all = [...new Set([saved?.[field], ...(saved?.[field] ? [] : [fromEnv]), ...extra, fromEnv].map(clean).filter(Boolean))];
  const off = new Set(saved?.disabledKeys?.[field] || []);
  const active = saved?.activeKeys?.[field];
  const list = all.map((key) => ({ key, id: keyId(key), on: !off.has(keyId(key)), fromEnv: key === fromEnv && key !== clean(saved?.[field]) && !extra.includes(key) }));
  return [...list.filter((k) => k.id === active), ...list.filter((k) => k.id !== active)];
}
