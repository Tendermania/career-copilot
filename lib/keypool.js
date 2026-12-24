// Use the saved keys for a service in order, moving to the next when one is rejected, empty or rate limited,
// and remember how each one last behaved (shown on the Connected APIs card in Settings).
import { read, write } from "./store.js";
import { keyId } from "./services.js";

const STATE = "keystate";

export function noteKey(field, key, ok, msg = "") {
  const all = read(STATE, {}) || {};
  const id = `${field}:${keyId(key)}`;
  const month = new Date().toISOString().slice(0, 7);
  const e = all[id] || {};
  all[id] = { ok, msg: String(msg).slice(0, 200), at: Date.now(), month, calls: (e.month === month ? e.calls || 0 : 0) + 1 };
  try { write(STATE, all); } catch { /* best effort */ }
}

export function keyState(field, key) {
  const e = (read(STATE, {}) || {})[`${field}:${keyId(key)}`];
  if (!e) return null;
  return { ...e, calls: e.month === new Date().toISOString().slice(0, 7) ? e.calls : 0 };
}

/** True when the failure is about this key (so another key may work), not about the request. */
export function isKeyProblem(e) {
  if ([401, 402, 403, 429].includes(e?.status)) return true;
  if (/^(BAD_\w*KEY|NO_CREDIT|RATE_LIMIT|\w*CREDITS?)$/.test(String(e?.code || ""))) return true;
  return /HTTP (401|402|403|429)\b|quota|out of credit|rate.?limit/i.test(String(e?.message || ""));
}

export async function withKeys(field, keys, run) {
  let last;
  for (const key of keys) {
    try {
      const out = await run(key);
      noteKey(field, key, true);
      return out;
    } catch (e) {
      if (!isKeyProblem(e)) throw e;
      noteKey(field, key, false, e.message);
      last = e;
    }
  }
  throw last || new Error("No key is saved for this service.");
}
