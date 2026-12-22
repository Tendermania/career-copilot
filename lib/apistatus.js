// What every connected API looks like right now: which keys are saved, which one is in use, how each one
// last behaved and how much of its allowance is gone. Only calls that cost nothing are made here.
import { read, settings } from "./store.js";
import { SERVICES, keyList } from "./services.js";
import { keyState, noteKey } from "./keypool.js";
import { usageFor } from "./usage.js";
import { COMPAT, fieldsFor } from "./providers.js";

const cache = new Map(); // field:id -> { at, data }
const TTL = 5 * 60 * 1000;
const mask = (k) => (k.length > 4 ? `••••${k.slice(-4)}` : "••••");
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

async function getJson(url, opts = {}) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw Object.assign(new Error(r.status === 401 || r.status === 403 ? "The service rejected this key." : `The service answered ${r.status}.`), { status: r.status });
  return r.json();
}
const bearer = (k) => ({ headers: { Authorization: `Bearer ${k}` } });

// Each returns { used, total, left, unit, plan } (any part may be missing). Throwing means the key failed.
const CHECKS = {
  async apifyApiKey(k) {
    const d = (await getJson("https://api.apify.com/v2/users/me/limits", bearer(k))).data || {};
    const used = num(d.current?.monthlyUsageUsd), total = num(d.limits?.maxMonthlyUsageUsd);
    return { used, total, left: used != null && total != null ? Math.max(0, total - used) : null, unit: "usd", resetAt: d.monthlyUsageCycle?.endAt || null };
  },
  async tinyfishApiKey(k) {
    const headers = { "X-API-Key": k };
    let left = null, used = null, failed = null;
    try { left = num((await getJson("https://agent.tinyfish.ai/v1/wallet", { headers })).available_balance); } catch (e) { failed = e; }
    try {
      const d = new Date();
      const day = (m) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + m, 1)).toISOString().slice(0, 10);
      used = 0;
      for (const product of ["search", "fetch"]) used += num((await getJson(`https://agent.tinyfish.ai/v1/usage?product=${product}&start_date=${day(0)}&end_date=${day(1)}`, { headers })).total_units) || 0;
      failed = null;
    } catch (e) { used = null; if (e.status === 401) failed = e; }
    if (failed) throw failed;
    return { used, left, unit: left != null ? "usd" : "requests" };
  },
  async prospeoApiKey(k) {
    const j = await getJson("https://api.prospeo.io/account-information", { method: "POST", headers: { "X-KEY": k, "Content-Type": "application/json" }, body: "{}" });
    const a = j.response || j;
    const used = num(a.used_credits), left = num(a.remaining_credits ?? a.credits_left);
    return { used, left, total: used != null && left != null ? used + left : null, unit: "credits", plan: a.current_plan || a.plan || "" };
  },
  async tavilyApiKey(k) {
    const j = await getJson("https://api.tavily.com/usage", bearer(k));
    const used = num(j.key?.usage), total = num(j.key?.limit ?? j.account?.plan_limit);
    return { used, total, left: used != null && total != null ? Math.max(0, total - used) : null, unit: "credits" };
  },
  async serperApiKey(k) {
    const j = await getJson("https://google.serper.dev/account", { headers: { "X-API-KEY": k } });
    return { left: num(j.balance), unit: "credits" };
  },
  async anthropicApiKey(k) {
    await getJson("https://api.anthropic.com/v1/models?limit=1", { headers: { "x-api-key": k, "anthropic-version": "2023-06-01" } });
    return {};
  },
  async openrouterApiKey(k) {
    const d = (await getJson("https://openrouter.ai/api/v1/key", bearer(k))).data || {};
    const used = num(d.usage), total = num(d.limit);
    return { used, total, left: total != null && used != null ? Math.max(0, total - used) : null, unit: "usd" };
  },
};
for (const [id, p] of Object.entries(COMPAT)) {
  const f = fieldsFor(id).key;
  if (!CHECKS[f] && !p.local && id !== "custom") CHECKS[f] = async (k, s) => { await getJson(`${(s[fieldsFor(id).base] || p.base).replace(/\/$/, "")}/models`, bearer(k)); return {}; };
}
/** JSearch sends its quota with every search, so there is nothing to ask for. */
const fromHeaders = (key, id) => { const u = usageFor(`jsearch:${id}`); return u.known ? { used: u.used, left: u.remaining, total: u.limit, unit: "requests", resetAt: u.resetAt } : { unit: "requests", monthCalls: u.monthCalls }; };

async function checkKey(field, entry, s, force) {
  if (field === "rapidApiKey" || field === "openwebninjaApiKey") return { usage: fromHeaders(entry.key, entry.id) };
  const run = CHECKS[field];
  if (!run) return { usage: null };
  const id = `${field}:${entry.id}`;
  const hit = cache.get(id);
  if (!force && hit && Date.now() - hit.at < TTL) return hit.data;
  let data;
  try {
    data = { usage: await run(entry.key, s), checked: true };
    noteKey(field, entry.key, true);
  } catch (e) {
    // A network hiccup says nothing about the key, so only a refusal is recorded against it.
    if (e.status) noteKey(field, entry.key, false, e.message);
    data = { usage: null, error: e.status ? e.message : "Couldn't reach the service to check." };
  }
  cache.set(id, { at: Date.now(), data });
  return data;
}

/** The sum across the keys that report numbers: what the service's main bar shows. */
function total(rows) {
  const known = rows.filter((r) => r.on && r.usage && (r.usage.left != null || r.usage.used != null));
  if (!known.length) return null;
  const unit = known[0].usage.unit;
  const sum = (f) => (known.every((r) => r.usage[f] != null) ? known.reduce((t, r) => t + r.usage[f], 0) : null);
  return { used: sum("used"), left: sum("left"), total: sum("total"), unit };
}

export async function apiStatus({ force = false } = {}) {
  const saved = read("settings", {}) || {};
  const s = settings();
  return Promise.all(SERVICES.map(async (svc) => {
    const list = keyList(saved, svc.field);
    const inUse = list.find((k) => k.on);
    const keys = await Promise.all(list.map(async (entry) => {
      const c = entry.on ? await checkKey(svc.field, entry, s, force) : { usage: null };
      const st = keyState(svc.field, entry.key);
      return { id: entry.id, label: mask(entry.key), on: entry.on, fromEnv: entry.fromEnv, inUse: entry === inUse, usage: c.usage, error: c.error || (st && !st.ok ? st.msg : ""), ok: st ? st.ok : null, lastUsed: st?.at || null, calls: st?.calls || 0 };
    }));
    const on = keys.filter((k) => k.on);
    const bad = on.filter((k) => k.ok === false).length;
    const state = !keys.length ? "off" : !on.length ? "off" : bad === on.length ? "bad" : bad ? "warn" : on.some((k) => k.ok) ? "ok" : "saved";
    return { field: svc.field, name: svc.name, group: svc.group, note: svc.note || "", help: svc.help, provider: svc.provider || "", state, keys, usage: total(keys) };
  }));
}
