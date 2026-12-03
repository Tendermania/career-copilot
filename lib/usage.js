// Tracks how much of a metered API (RapidAPI's JSearch) has been used.
//
// RapidAPI sends the plan's quota on every response (X-RateLimit-Requests-Limit / -Remaining / -Reset).
// We keep the latest values, so the numbers shown are the provider's own, not our guess. We also count
// the calls this app made each month; that count only covers this computer.
import { createHash } from "node:crypto";
import { read, write } from "./store.js";

/** A short, non-reversible id for a key, so usage can be tracked per key without storing the key here. */
export const keyId = (key) => createHash("sha256").update(String(key)).digest("hex").slice(0, 8);

const KEY = "usage";
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Record one request to `id`. `headers` is the fetch Headers object from the response, if there was one. */
export function recordCall(id, headers) {
  const all = read(KEY, {}) || {};
  const e = (all[id] ||= { months: {} });
  const month = new Date().toISOString().slice(0, 7);
  e.months[month] = (e.months[month] || 0) + 1;
  if (headers) {
    const h = {};
    for (const [k, v] of headers.entries()) if (/^x-ratelimit/i.test(k)) h[k.toLowerCase()] = v;
    // Monthly quota first; the "free plan hard limit" headers are what RapidAPI uses on some free plans.
    const limit = num(h["x-ratelimit-requests-limit"]) ?? num(h["x-ratelimit-rapid-free-plan-hard-limit-limit"]);
    const remaining = num(h["x-ratelimit-requests-remaining"]) ?? num(h["x-ratelimit-rapid-free-plan-hard-limit-remaining"]);
    const reset = num(h["x-ratelimit-requests-reset"]) ?? num(h["x-ratelimit-rapid-free-plan-hard-limit-reset"]);
    if (limit != null || remaining != null) {
      Object.assign(e, { limit, remaining, resetAt: reset != null ? Date.now() + reset * 1000 : null, at: new Date().toISOString() });
    }
  }
  try { write(KEY, all); } catch { /* usage is best effort */ }
}

/** What to show: the provider's numbers if we have seen them, plus this computer's count for the month. */
export function usageFor(id) {
  const e = (read(KEY, {}) || {})[id];
  const month = new Date().toISOString().slice(0, 7);
  const monthCalls = e?.months?.[month] || 0;
  if (!e) return { known: false, monthCalls };
  // A reset time in the past means the quota has refilled since we last looked.
  const stale = e.resetAt && e.resetAt < Date.now();
  const known = e.limit != null && e.remaining != null && !stale;
  return { known, limit: e.limit ?? null, remaining: known ? e.remaining : null, used: known ? e.limit - e.remaining : null, resetAt: e.resetAt || null, at: e.at || null, monthCalls };
}

/** True when the provider said we have nothing left and the quota hasn't refilled yet. */
export function outOfQuota(id) {
  const u = usageFor(id);
  return u.known && u.remaining <= 0;
}
