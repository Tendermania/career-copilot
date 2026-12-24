// Career Copilot local server: static UI + JSON API. No framework, binds to localhost only.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { dataLocation, moveDataDir, resetDataDir, loadDotEnv, migrateSettings, read, write, remove, isAllowedKey, settings, keysFor, DEFAULT_BOARDS } from "./lib/store.js";
import { analyze } from "./lib/ats.js";
import { findAiTells, findSkills, norm, AI_TELLS } from "./lib/text.js";
import { parseConnections, referralCandidates, keepSourced, overview, buildContext, matchCompany, rankConnections, leadQuality, RELATIONSHIPS, LEAD_STATUSES } from "./lib/network.js";
import { usageFor, keyId } from "./lib/usage.js";
import { readCompanySite, readLinkedInPage, readJobPage, readLogo } from "./lib/sitepage.js";
import { stripHtml } from "./lib/text.js";
import { linkedinJob, linkedinCompany, isLinkedIn, isLinkedInCompany, ApifyError } from "./lib/apify.js";
import { fallbackTiers, findPeople, revealEmail, ProspeoError } from "./lib/prospeo.js";
import { searchJobs, verifyPosting, pruneClosed, assess, SOURCE_INFO, AGENCY_DIRECTORY } from "./lib/jobs.js";
import { experienceYears } from "./lib/fit.js";
import { parseUpload, resumeToDocx, coverLetterToDocx, resumeToText } from "./lib/files.js";
import { analyzeLayout, reconcileLayout, resolveContactLinks, joinSharedLines, textLines } from "./lib/layout.js";
import { buildEvidence, evidenceForPrompt, verifyEvaluation } from "./lib/evidence.js";
import { tasks, aiStatus, requireAi, listLocalModels, pickLocalModel } from "./lib/ai.js";
import { COMPAT, fieldsFor, providerList } from "./lib/providers.js";
import { SEARCH_PROVIDERS, searchOrder, searchHealth, siteDomains, withSearchChoice } from "./lib/search.js";
import { APP_DIR, IS_SEA, embedded } from "./lib/paths.js";
import * as desktop from "./lib/desktop.js";
import { apiStatus } from "./lib/apistatus.js";
import { runTool } from "./lib/litools.js";
import { withKeys } from "./lib/keypool.js";
import { SERVICES, keyList } from "./lib/services.js";
import { PRESETS, suggestFromText, toFocus } from "./lib/focus.js";
import * as mail from "./lib/mail.js";
import { searchHidden, aiToJobs, HIDDEN_SOURCES } from "./lib/hidden.js";

loadDotEnv();

const PUBLIC = path.join(APP_DIR, "public");
const PORT = Number(process.env.PORT) || 5317;
const HOST = process.env.HOST || "127.0.0.1";
const MAX_BODY = 25 * 1024 * 1024;
const COMPANY_TTL = 14 * 86400000;
const SECRET_KEYS = ["anthropicApiKey", ...Object.keys(COMPAT).map((id) => fieldsFor(id).key), "prospeoApiKey", "apifyApiKey", "joobleApiKey", "findworkApiKey", "rapidApiKey", "openwebninjaApiKey", "tinyfishApiKey", "usajobsKey", "braveApiKey", "tavilyApiKey", "serperApiKey"];

const VERSION = "1.3.0";

// ---------- Seed data ----------

export const DEFAULT_FOCUS = { id: "motion", label: PRESETS[0].label, roles: [...PRESETS[0].roles], keywords: [...PRESETS[0].keywords], avoidKeywords: [], industries: [], seniority: "", hints: { ...PRESETS[0].hints } };

function seed() {
  if (!read("profile")) {
    write("profile", {
      name: "", headline: "", location: "", links: [],
      whoIAm: "", whatIDo: "", proudestWork: "", values: "", workStyle: "", story: "", goals: "", dealBreakers: "",
      preferences: { workplace: ["Remote", "Hybrid"], types: ["Full-time", "Contract", "Freelance"], minPay: "", locations: "" },
      voiceSamples: "",
      focuses: [DEFAULT_FOCUS],
      activeFocusId: DEFAULT_FOCUS.id,
    });
  }
  for (const [k, v] of [["resumes", { activeId: null, items: [] }], ["tracker", { items: [] }], ["saved-jobs", { items: [] }], ["documents", { items: [] }], ["companies", {}], ["target-companies", { items: [] }], ["leads", { items: [], targets: [], dismissed: [], plan: null }], ["connections", { importedAt: null, items: [], ai: null }]]) {
    if (!read(k)) write(k, v);
  }
}

// ---------- Helpers ----------

function mask(v) {
  if (!v) return "";
  const s = String(v);
  return s.length <= 8 ? "••••" : `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

function publicSettings() {
  const s = settings();
  const saved = read("settings", {}) || {};
  const out = { ...s };
  for (const k of SECRET_KEYS) {
    out[k] = mask(s[k]);
    out[`${k}Set`] = !!s[k];
    out[`${k}FromEnv`] = !!s[k] && !saved[k];
  }
  out.extraKeys = Object.fromEntries(Object.entries(s.extraKeys || {}).map(([f, list]) => [f, (list || []).map(mask)]));
  out.defaultBoards = DEFAULT_BOARDS;
  return out;
}

function saveSettings(incoming = {}) {
  const saved = read("settings", {}) || {};
  const next = { ...saved };
  const allowed = ["aiProvider", "anthropicApiKey", "model", ...Object.keys(COMPAT).flatMap((id) => Object.values(fieldsFor(id))), "prospeoApiKey", "apifyApiKey", "apifyJobActor", "apifyCompanyActor", "joobleApiKey", "findworkApiKey", "rapidApiKey", "usajobsKey", "usajobsEmail", "searchProvider", "openwebninjaApiKey", "tinyfishApiKey", "braveApiKey", "tavilyApiKey", "serperApiKey", "searchProviders", "disabledSources", "customSites", "greenhouseBoards", "leverBoards", "ashbyBoards", "useFallbacks", "followUpDays", "followUpReminders", "jsearchPages", "openScreen", "autoQuit"];
  for (const k of allowed) {
    if (!(k in incoming)) continue;
    let v = incoming[k];
    // A masked value coming back from the UI means "unchanged".
    if (SECRET_KEYS.includes(k) && typeof v === "string" && v.includes("••")) continue;
    if (k.endsWith("Boards")) v = (Array.isArray(v) ? v : String(v || "").split(/[\s,]+/)).map((x) => x.trim()).filter(Boolean);
    if (k === "useFallbacks") v = !!v;
    if (k === "followUpReminders" || k === "autoQuit") v = !!v;
    if (k === "followUpDays") v = Math.min(60, Math.max(1, Math.round(Number(v)) || 5));
    if (k === "jsearchPages") v = Math.min(5, Math.max(1, Math.round(Number(v)) || 1));
    // Lists: search provider order, switched-off job sources, and extra sites (one per line).
    if (k === "searchProviders" || k === "disabledSources") v = (Array.isArray(v) ? v : String(v || "").split(/[\s,]+/)).map((x) => String(x).trim()).filter(Boolean);
    if (k === "customSites") v = siteDomains(Array.isArray(v) ? v : String(v || "").split(/[\n,]+/));
    if (typeof v === "string") v = v.trim();
    // An emptied board list stays empty; deleting it would bring the built-in boards back.
    if (v === "" || v == null || (Array.isArray(v) && !v.length && !k.endsWith("Boards"))) delete next[k];
    else next[k] = v;
    // A key typed here is the one to use from now on.
    if (MULTI_KEY_FIELDS.includes(k) && next[k]) {
      next.activeKeys = { ...(next.activeKeys || {}), [k]: keyId(next[k]) };
      if (next.disabledKeys?.[k]) next.disabledKeys = { ...next.disabledKeys, [k]: next.disabledKeys[k].filter((id) => id !== keyId(v)) };
    }
  }
  write("settings", next);
  return publicSettings();
}

function activeFocus(profile) {
  const p = profile || {};
  return (p.focuses || []).find((f) => f.id === p.activeFocusId) || (p.focuses || [])[0] || DEFAULT_FOCUS;
}

function activeResume() {
  const r = read("resumes", { items: [] }) || { items: [] };
  return (r.items || []).find((x) => x.id === r.activeId) || (r.items || [])[0] || null;
}

/** RapidAPI quota per saved key (from RapidAPI's own headers), plus a total for the Jobs page. */
function usageStatus(s) {
  const keys = [...keysFor(s, "rapidApiKey"), ...keysFor(s, "openwebninjaApiKey")];
  if (!keys.length) return {};
  const per = keys.map((k, i) => ({ label: mask(k), primary: i === 0, ...usageFor(`jsearch:${keyId(k)}`) }));
  const known = per.filter((p) => p.known);
  const sum = (f) => known.reduce((t, p) => t + (p[f] || 0), 0);
  return { jsearch: { keys: per, known: known.length > 0, limit: sum("limit"), remaining: sum("remaining"), used: sum("used"), monthCalls: per.reduce((t, p) => t + (p.monthCalls || 0), 0), resetAt: known.map((p) => p.resetAt).filter(Boolean).sort()[0] || null, at: known.map((p) => p.at).filter(Boolean).sort().pop() || null } };
}

function sourcesStatus() {
  const s = settings();
  const active = {
    jooble: !!s.joobleApiKey,
    findwork: !!s.findworkApiKey,
    jsearch: keysFor(s, "rapidApiKey").length > 0 || keysFor(s, "openwebninjaApiKey").length > 0,
    usajobs: !!(s.usajobsKey && s.usajobsEmail),
    web: aiStatus(s).ready && aiStatus(s).webSearch,
    greenhouse: (s.greenhouseBoards || []).length > 0,
    lever: (s.leverBoards || []).length > 0,
    ashby: (s.ashbyBoards || []).length > 0,
  };
  const off = new Set(s.disabledSources || []);
  return SOURCE_INFO.map((x) => ({ ...x, active: active[x.id] ?? !x.keyed, enabled: !off.has(x.id) }));
}

function send(res, status, body, headers = {}) {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  res.writeHead(status, {
    "Content-Type": typeof body === "object" && !Buffer.isBuffer(body) ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
    "Content-Length": data.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  res.end(data);
}

function fail(status, message, code) {
  const e = new Error(message);
  e.status = status;
  if (code) e.code = code;
  return e;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw fail(413, "Request too large (25 MB max).");
    chunks.push(c);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw fail(400, "Body must be JSON.");
  }
}

// Turn SDK/API errors into messages a person can act on.
function friendly(e) {
  const status = e.status || 500;
  const name = e.constructor?.name || "";
  if (e.expose || e.code === "NO_API_KEY") return { status: status >= 400 && status < 600 ? status : 500, error: e.message, code: e.code };
  if (name === "AuthenticationError" || status === 401) return { status: 401, error: "Anthropic rejected the API key. Check it in Settings (console.anthropic.com → API keys).", code: "BAD_API_KEY" };
  if (name === "PermissionDeniedError" || status === 403) return { status: 403, error: `Your API key isn't allowed to do this: ${e.message}`, code: "FORBIDDEN" };
  if (name === "NotFoundError" && /model/i.test(e.message)) return { status: 400, error: `Model not available to your key: ${e.message}. Pick another model in Settings.`, code: "BAD_MODEL" };
  if (name === "RateLimitError" || status === 429) return { status: 429, error: "Rate limited by Anthropic. Wait a minute and try again.", code: "RATE_LIMIT" };
  if (status === 529 || /overloaded/i.test(e.message)) return { status: 503, error: "Claude is overloaded right now. Try again in a minute.", code: "OVERLOADED" };
  if (/credit balance|billing/i.test(e.message)) return { status: 402, error: "Your Anthropic account is out of credit. Add credit at console.anthropic.com → Billing.", code: "NO_CREDIT" };
  if (name === "APIConnectionError" || name === "APIConnectionTimeoutError") return { status: 504, error: "Couldn't reach Anthropic. Check your internet connection.", code: "NETWORK" };
  if (/Failed to parse structured output/.test(e.message)) return { status: 502, error: "Claude's answer didn't match the expected format. Try again.", code: "BAD_OUTPUT" };
  return { status: status >= 400 && status < 600 ? status : 500, error: e.message || String(e), code: e.code };
}

// ---------- Format lock for tailoring ----------

const key = (s) => norm(s || "");

/**
 * Keep the original resume's structure: section order and headings, every
 * item's title/organization/location/dates, contact details and format.
 * Returns the locked resume and a report of what had to be restored.
 */
export function enforceFormat(original, tailored) {
  const report = { restored: [], warnings: [] };
  if (!original?.sections || !tailored?.sections) {
    report.warnings.push("Original resume isn't structured, so the format lock couldn't be applied.");
    return { resume: tailored, report };
  }
  const out = { ...tailored, contact: { ...tailored.contact }, format: { ...original.format } };

  for (const f of ["name", "email", "phone", "location"]) {
    if ((original.contact?.[f] || "") !== (tailored.contact?.[f] || "")) {
      if (tailored.contact?.[f]) report.restored.push(`Contact ${f} changed from "${original.contact?.[f] || ""}" to "${tailored.contact[f]}"; kept the original.`);
      out.contact[f] = original.contact?.[f] || "";
    }
  }
  const tLinks = tailored.contact?.links || [];
  const oLinks = original.contact?.links || [];
  if (JSON.stringify(tLinks) !== JSON.stringify(oLinks)) {
    report.restored.push("Contact links changed; kept the original links.");
    out.contact.links = oLinks;
  }
  if (tailored.contact?.headline !== original.contact?.headline) report.warnings.push(`Headline changed: "${original.contact?.headline || ""}" → "${tailored.contact?.headline || ""}". Review it.`);

  const pool = [...tailored.sections];
  const take = (pred) => {
    const i = pool.findIndex(pred);
    return i === -1 ? null : pool.splice(i, 1)[0];
  };
  out.sections = original.sections.map((os, idx) => {
    let ts = take((s) => key(s.heading) === key(os.heading)) || take((s) => s.kind === os.kind && tailored.sections.indexOf(s) === idx) || take((s) => s.kind === os.kind && os.kind !== "other");
    if (!ts) {
      report.warnings.push(`Section "${os.heading}" was missing from the tailored version; restored the original.`);
      return structuredClone(os);
    }
    const s = { ...ts, heading: os.heading, kind: os.kind, ...(os.layout ? { layout: os.layout } : {}) };
    if (ts.heading !== os.heading) report.restored.push(`Heading "${ts.heading}" renamed back to "${os.heading}".`);
    const oi = os.items || [], ti = ts.items || [];
    if (oi.length === ti.length) {
      s.items = ti.map((it, i) => {
        const o = oi[i];
        const fixed = { ...it };
        for (const f of ["title", "organization", "location", "dates"]) {
          if ((it[f] || "") !== (o[f] || "")) {
            report.restored.push(`${os.heading} #${i + 1}: ${f} "${it[f] || ""}" → "${o[f] || ""}" (original kept).`);
            fixed[f] = o[f] || "";
          }
        }
        return fixed;
      });
    } else {
      report.warnings.push(`"${os.heading}" has ${ti.length} items instead of ${oi.length}. Titles/dates were matched by organization where possible; review this section.`);
      s.items = ti.map((it) => {
        const o = oi.find((x) => key(x.organization) && key(x.organization) === key(it.organization) && key(x.title) === key(it.title)) || oi.find((x) => key(x.organization) && key(x.organization) === key(it.organization));
        if (!o) {
          report.warnings.push(`"${it.title}${it.organization ? ` at ${it.organization}` : ""}" isn't in your original resume. Remove it unless it's real.`);
          return it;
        }
        return { ...it, title: o.title, organization: o.organization, location: o.location, dates: o.dates };
      });
    }
    for (let i = 0; i < Math.min(oi.length, s.items.length); i++) {
      const d = (s.items[i].bullets || []).length - (oi[i].bullets || []).length;
      if (Math.abs(d) > 1) report.warnings.push(`${os.heading} #${i + 1} went from ${(oi[i].bullets || []).length} to ${(s.items[i].bullets || []).length} bullets.`);
    }
    return s;
  });
  for (const extra of pool) report.warnings.push(`The AI added a new section "${extra.heading}". It was left out to keep your format; add it by hand if you want it.`);
  return { resume: out, report };
}

// ---------- Job search profile ----------

function searchProfile() {
  const profile = read("profile", {}) || {};
  const focus = activeFocus(profile);
  const resume = activeResume();
  const text = resume ? resume.text || (resume.structured ? resumeToText(resume.structured) : "") : "";
  const skills = [...new Set([...findSkills(text), ...findSkills((focus.keywords || []).join(", "))])];
  const prefs = profile.preferences || {};
  return {
    targetRoles: focus.roles || [], keywords: focus.keywords || [], avoidKeywords: focus.avoidKeywords || [], skills,
    industries: focus.industries || [], seniorityText: focus.seniority || "", years: experienceYears(text), homeLocation: profile.location || "",
    prefs: { workplace: prefs.workplace || [], types: prefs.types || [], minPay: prefs.minPay || "", locations: prefs.locations || "" },
    hasResume: !!text,
  };
}

// ---------- Networking inputs ----------

function pastEmployers(resume) {
  const out = [];
  for (const s of resume?.structured?.sections || []) if (s.kind === "experience") for (const it of s.items || []) if (it.organization) out.push(it.organization);
  return out;
}

function networkInputs(body = {}) {
  const profile = read("profile", {}) || {};
  const sp = searchProfile();
  return {
    profile,
    focus: activeFocus(profile),
    skills: sp.skills,
    tracker: ((read("tracker", { items: [] }) || {}).items || []).filter((t) => !t.archived),
    savedJobs: (read("saved-jobs", { items: [] }) || {}).items || [],
    workingJob: body.job?.company ? body.job : null,
    leadsStore: read("leads", { items: [] }) || { items: [] },
    connections: (read("connections", { items: [] }) || {}).items || [],
    pastEmployers: pastEmployers(activeResume()),
    search: body.search || "",
  };
}
const contextFrom = (n) => buildContext({ ...n, targets: n.leadsStore.targets || [] });

// ---------- Routes ----------

const routes = [];
const route = (method, pattern, fn) => routes.push({ method, pattern, fn });

route("GET", /^\/api\/status$/, async () => {
  await pickLocalModel();
  const s = settings();
  const r = read("resumes", { items: [] }) || { items: [] };
  return {
    ok: true,
    hasAnthropicKey: !!s.anthropicApiKey,
    ai: aiStatus(s),
    providers: providerList(),
    aiReady: aiStatus(s).ready,
    model: s.model,
    useFallbacks: s.useFallbacks,
    followUpDays: s.followUpDays,
    followUpReminders: s.followUpReminders !== false,
    resumes: (r.items || []).length,
    activeResumeId: r.activeId,
    sources: sourcesStatus(),
    agencies: AGENCY_DIRECTORY,
    searchProviders: Object.entries(SEARCH_PROVIDERS).map(([id, p]) => ({ id, label: p.label, note: p.note, help: p.help || "", keyed: p.keyed, keyField: p.keyField || "" })),
    searchOrder: searchOrder(s),
    usage: usageStatus(s),
    searchHealth: searchHealth(),
    aiTells: AI_TELLS,
    version: VERSION,
    build: typeof __BUILD__ !== "undefined" ? __BUILD__ : "from source",
  };
});

route("POST", /^\/api\/local\/models$/, async (req, m, body) => {
  const s = settings();
  // An unchanged (masked) key from the form means "use the saved one".
  const key = typeof body.apiKey === "string" && !body.apiKey.includes("••") ? body.apiKey : s.localApiKey;
  return listLocalModels(body.baseUrl || s.localBaseUrl, key);
});

// More than one key of the same kind (for example a second RapidAPI key). They are used in order; when one runs out the next is tried.
const MULTI_KEY_FIELDS = SERVICES.map((x) => x.field);
route("POST", /^\/api\/keys\/add$/, (req, m, body) => {
  const { field } = body || {};
  const value = String(body?.value || "").trim();
  if (!MULTI_KEY_FIELDS.includes(field)) throw fail(400, "That kind of key can't have extras.");
  if (!value || value.includes("••")) throw fail(400, "Paste the new key first.");
  if (keysFor(settings(), field).includes(value)) throw fail(400, "That key is already saved.");
  const saved = read("settings", {}) || {};
  const extra = { ...(saved.extraKeys || {}) };
  extra[field] = [...(extra[field] || []), value];
  write("settings", { ...saved, extraKeys: extra });
  return { ok: true, count: keysFor(settings(), field).length };
});
// Switch to a key, turn one off and on, or remove it. Keys are named by a short id, never sent back.
route("POST", /^\/api\/keys\/(use|toggle|delete)$/, (req, m, body) => {
  const { field, id } = body || {};
  if (!MULTI_KEY_FIELDS.includes(field)) throw fail(400, "Unknown key type.");
  const saved = read("settings", {}) || {};
  const entry = keyList(saved, field).find((k) => k.id === id);
  if (!entry) throw fail(400, "No such key.");
  const next = { ...saved, extraKeys: { ...(saved.extraKeys || {}) }, disabledKeys: { ...(saved.disabledKeys || {}) }, activeKeys: { ...(saved.activeKeys || {}) } };
  const off = new Set(next.disabledKeys[field] || []);
  if (m[1] === "use") { next.activeKeys[field] = id; off.delete(id); }
  if (m[1] === "toggle") off.has(id) ? off.delete(id) : off.add(id);
  if (m[1] === "delete") {
    if (entry.fromEnv) throw fail(400, "That key comes from your .env file. Remove it there, or turn it off here.");
    if (next[field] === entry.key) delete next[field];
    next.extraKeys[field] = (next.extraKeys[field] || []).filter((k) => k !== entry.key);
    off.delete(id);
  }
  next.disabledKeys[field] = [...off];
  write("settings", next);
  return { ok: true };
});
route("POST", /^\/api\/keys\/remove$/, (req, m, body) => {
  const { field, index } = body || {};
  if (!MULTI_KEY_FIELDS.includes(field)) throw fail(400, "Unknown key type.");
  const saved = read("settings", {}) || {};
  const extra = { ...(saved.extraKeys || {}) };
  const list = [...(extra[field] || [])];
  if (!Number.isInteger(index) || index < 0 || index >= list.length) throw fail(400, "No such key.");
  list.splice(index, 1);
  if (list.length) extra[field] = list; else delete extra[field];
  write("settings", { ...saved, extraKeys: extra });
  return { ok: true };
});

route("GET", /^\/api\/sources$/, () => ({ sources: sourcesStatus() }));

route("GET", /^\/api\/state\/([\w-]+)$/, (req, m) => {
  const k = m[1];
  if (!isAllowedKey(k)) throw fail(404, `Unknown state key "${k}".`);
  if (k === "settings") return publicSettings();
  return read(k, null);
});

route("PUT", /^\/api\/state\/([\w-]+)$/, (req, m, body) => {
  const k = m[1];
  if (!isAllowedKey(k)) throw fail(404, `Unknown state key "${k}".`);
  if (k === "settings") return saveSettings(body);
  if (body == null || typeof body !== "object") throw fail(400, "State must be a JSON object or array.");
  write(k, body);
  return { ok: true };
});

route("GET", /^\/api\/apis$/, async () => ({ services: await apiStatus() }));
route("POST", /^\/api\/apis\/check$/, async () => ({ services: await apiStatus({ force: true }) }));
route("POST", /^\/api\/linkedin\/(\w+)$/, async (req, m, body) => {
  try { return await runTool(m[1], body); } catch (e) { throw e instanceof ApifyError ? fail(e.status, e.message, e.code) : e; }
});

// Email: a read-only look at your inbox for job alerts and replies.
route("GET", /^\/api\/mail$/, () => mail.publicMail());
route("POST", /^\/api\/mail\/account$/, (req, m, body) => { mail.saveAccount(body); return mail.publicMail(); });
route("DELETE", /^\/api\/mail\/account$/, () => { mail.forgetAccount(); return mail.publicMail(); });
route("POST", /^\/api\/mail\/check$/, async () => { const r = await mail.checkMail(); return { ...mail.publicMail(), ...r }; });
route("POST", /^\/api\/mail\/done$/, (req, m, body) => { mail.markFind(String(body.id || "")); return mail.publicMail(); });

route("GET", /^\/api\/screens$/, () => ({ screens: desktop.listScreens(), supported: process.platform === "win32" }));
route("POST", /^\/api\/heartbeat$/, (req, m, body) => { desktop.ping(body); return { ok: true }; });
route("POST", /^\/api\/bye$/, (req, m, body) => { desktop.bye(body); return { ok: true }; });

route("POST", /^\/api\/parse$/, async (req, m, body) => {
  if (!body.data) throw fail(400, "Send {name, mime, data} with the file as base64.");
  return parseUpload(body);
});

// Re-measure formatting and fix an already-structured resume to match it. No AI needed, so it also repairs older resumes.
route("POST", /^\/api\/relayout$/, (req, m, body) => {
  if (!body.structured?.sections) throw fail(400, "Send {structured, text, layout?}.");
  const text = body.text || resumeToText(body.structured);
  const layout = body.layout?.sections ? body.layout : analyzeLayout(textLines(text));
  // originalText: the wording of the upload a tailored copy came from, so lines it shared stay shared.
  const originalText = body.originalText || text;
  // "joined" is what was sent with only shared lines put back together, for tidying saved resumes.
  const joined = joinSharedLines(structuredClone(body.structured), originalText);
  const structured = joinSharedLines(reconcileLayout(resolveContactLinks(body.structured, body.links), layout), originalText);
  return { structured, joined, layout, measured: !!body.layout?.sections };
});

// The uploaded file itself, kept so the original can be viewed and printed exactly as it was made.
// Stored as resumefile-<id>.json so it moves with the data folder like everything else.
const FILE_TYPES = { pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
const fileKey = (id) => {
  if (!/^[a-z0-9]{4,40}$/i.test(id)) throw fail(400, "Bad file id.");
  return `resumefile-${id}`;
};
route("POST", /^\/api\/resume-file$/, (req, m, body) => {
  const ext = String(body.name || "").toLowerCase().split(".").pop();
  const data = String(body.data || "").replace(/^data:[^,]*,/, "");
  if (!FILE_TYPES[ext] || !data) throw fail(400, "Send a PDF or DOCX file.");
  write(fileKey(String(body.id || "")), { name: String(body.name).slice(0, 200), type: ext, data });
  return { ok: true };
});
route("GET", /^\/api\/resume-file\/(\w+)$/, (req, m) => {
  const f = read(fileKey(m[1]));
  if (!f) throw fail(404, "That file isn't saved any more. Upload the resume again.");
  const name = f.name.replace(/[^\w. -]+/g, "-");
  return { __raw: Buffer.from(f.data, "base64"), headers: { "Content-Type": FILE_TYPES[f.type], "Content-Disposition": `${f.type === "pdf" ? "inline" : "attachment"}; filename="${name}"` } };
});

route("DELETE", /^\/api\/resume-file\/(\w+)$/, (req, m) => { remove(fileKey(m[1])); return { ok: true }; });

route("POST", /^\/api\/ats$/, (req, m, body) => {
  let resumeText = body.resumeText;
  if (!resumeText && body.resume) resumeText = typeof body.resume === "string" ? body.resume : resumeToText(body.resume);
  if (!resumeText) throw fail(400, "Send resumeText (or a structured resume).");
  const report = analyze({ resumeText, jobText: body.jobText || "", jobTitle: body.jobTitle || "", fileMeta: body.fileMeta || {}, extraKeywords: body.extraKeywords || [] });
  report.aiTells = findAiTells(resumeText);
  if (report.aiTells.length) {
    report.issues.push({ severity: "low", area: "Tone", message: `Phrases that read as generic or AI-written: ${report.aiTells.slice(0, 8).join(", ")}.`, fix: "Replace them with specifics: what you made, for whom, and what happened." });
  }
  return report;
});


// Suggest job focuses from the resume. Works without AI (keyword scoring); uses AI when a key is set.
route("POST", /^\/api\/focuses\/suggest$/, async (req, m, body) => {
  const r = read("resumes", { items: [] }) || { items: [] };
  const resume = (body.resumeId && (r.items || []).find((x) => x.id === body.resumeId)) || activeResume();
  if (!resume) throw fail(400, "Add a resume first (Resumes tab).", "NO_RESUME");
  const text = resume.text || (resume.structured ? resumeToText(resume.structured) : "");
  const basic = suggestFromText(text).slice(0, 5).map(({ preset, score, hits }) => ({ ...toFocus(preset), why: `Your resume mentions ${hits.slice(0, 4).join(", ")}.`, strength: score >= 6 ? "strong" : score >= 3 ? "solid" : "stretch", presetId: preset.id }));
  if (!aiStatus().ready) return { via: "basic", focuses: basic, presets: PRESETS.map((p) => ({ id: p.id, label: p.label })) };
  try {
    const res = await tasks.suggestFocuses({ resume, profile: read("profile", {}) });
    const focuses = res.data.focuses.map((f) => ({ id: `${f.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 16)}-${Math.random().toString(36).slice(2, 6)}`, ...f }));
    return { via: "ai", focuses, presets: PRESETS.map((p) => ({ id: p.id, label: p.label })), usage: res.usage };
  } catch (e) {
    return { via: "basic", aiError: e.message, focuses: basic, presets: PRESETS.map((p) => ({ id: p.id, label: p.label })) };
  }
});
route("GET", /^\/api\/focuses\/presets$/, () => ({ presets: PRESETS.map((p) => toFocus(p)) }));

// Hidden opportunities: posts and threads that never reach job boards (Hacker News, Mastodon, plus an optional Claude web hunt).
route("POST", /^\/api\/hidden\/search$/, async (req, m, body) => {
  const profile = read("profile", {});
  const focus = activeFocus(profile);
  const queries = body.queries?.length ? body.queries : [...(focus.roles || []).slice(0, 4), ...(focus.keywords || []).slice(0, 4)];
  const days = Number(body.maxAgeDays) || 30;
  const wanted = (body.sources || []).filter((x) => x !== "ai");
  const r = await searchHidden({ queries, days, sources: wanted.length ? wanted : (body.sources?.includes("ai") ? [] : undefined), focus });
  r.at = new Date().toISOString();
  if ((body.sources || []).includes("ai")) {
    const a = aiStatus();
    if (!a.ready) r.status.ai = { ok: false, count: 0, error: "Add an AI key in Settings to use the web hunt." };
    else if (!a.webSearch) r.status.ai = { ok: false, count: 0, error: `The web hunt needs web search. Pick a search provider in Settings.` };
    else {
      try {
        const ai = await tasks.hiddenOpps({ profile, queries, days });
        const extra = aiToJobs(ai.data?.opportunities, r.wanted, focus);
        const seen = new Set(r.jobs.map((j) => j.url)); const fresh = extra.filter((j) => !seen.has(j.url));
        r.jobs = [...r.jobs, ...fresh].sort((x, y) => y.fit.score - x.fit.score); r.total = r.jobs.length; r.status.ai = { ok: true, count: fresh.length };
      } catch (e) { r.status.ai = { ok: false, count: 0, error: String(e.message || e) }; }
    }
  }
  return r;
});
route("GET", /^\/api\/hidden\/sources$/, () => ({ sources: HIDDEN_SOURCES }));

/**
 * If the request carries a company website, read it and hand its text to the task (input.siteText).
 * An unreadable site is reported back but doesn't stop a normal web search, unless the person asked for site-only.
 */
async function loadSite(input) {
  const out = { sources: [], error: "" };
  const web = String(input.companyUrl || "").trim(), li = String(input.linkedinUrl || "").trim();
  if (!web && !li) { delete input.siteOnly; return out; }
  const texts = [], errors = [];
  const readLi = async (u) => {
    const st = settings();
    if (st.apifyApiKey) { try { return await withKeys("apifyApiKey", keysFor(st, "apifyApiKey"), (key) => linkedinCompany(u, { key, actor: st.apifyCompanyActor })); } catch { /* fall back to the public page */ } }
    return readLinkedInPage(u);
  };
  for (const [value, read] of [[web, readCompanySite], [li, readLi]]) {
    if (!value) continue;
    try {
      const site = await read(value);
      texts.push(site.text);
      out.sources.push(...site.pages.map((p) => ({ title: p.title || p.url, url: p.url })));
    } catch (e) { errors.push(String(e.message || e)); }
  }
  if (texts.length) input.siteText = texts.join("\n\n");
  out.error = errors.join(" ");
  if (!texts.length) {
    if (input.siteOnly) throw fail(400, `Couldn't read ${li && !web ? "that LinkedIn page" : "that website"}: ${out.error}`, "SITE_UNREADABLE");
    delete input.siteOnly;
  }
  return out;
}

route("POST", /^\/api\/ai\/(\w+)$/, async (req, m, body) => {
  const name = m[1];
  const fn = tasks[name];
  if (!fn) throw fail(404, `Unknown AI task "${name}".`);
  await pickLocalModel();
  requireAi();
  const input = { ...body };
  if (!input.profile) input.profile = read("profile", {});
  if (["evaluate", "tailor", "coverLetter", "interviewPrep", "interestAngles"].includes(name) && !input.resume) {
    const r = activeResume();
    if (!r) throw fail(400, "Add a resume first (Resumes tab).", "NO_RESUME");
    input.resume = r;
  }
  if (["evaluate", "tailor", "coverLetter", "interviewPrep", "referralPlan", "interestAngles", "findReferrers", "referralMessages"].includes(name) && !input.job) throw fail(400, "Paste or pick a job first.", "NO_JOB");

  if (name === "companyResearch") {
    if (!input.company) throw fail(400, "Which company?");
    const cache = read("companies", {}) || {};
    const ck = key(input.company);
    const hit = cache[ck];
    if (hit && !input.refresh && !input.companyUrl && !input.linkedinUrl && Date.now() - new Date(hit.fetchedAt).getTime() < COMPANY_TTL) return { ...hit, cached: true };
    const site = await loadSite(input);
    const r = await fn(input);
    const entry = { data: r.data, sources: [...(r.sources || []), ...site.sources], fetchedAt: new Date().toISOString(), model: r.model, ...((input.companyUrl || input.linkedinUrl) ? { siteUrl: [input.companyUrl, input.linkedinUrl].map((x) => String(x || "").trim()).filter(Boolean).join(" ") } : {}), ...(site.error ? { siteError: site.error } : {}), ...(r.fellBackToSite ? { fellBackToSite: r.fellBackToSite } : {}) };
    write("companies", { ...(read("companies", {}) || {}), [ck]: entry });
    return { ...entry, cached: false, usage: r.usage };
  }
  if (name === "companyBrief") {
    if (!input.company) throw fail(400, "Which company?");
    const cache = read("briefs", {}) || {};
    const ck = key(input.company);
    const hit = cache[ck];
    if (hit && !input.refresh && !input.companyUrl && !input.linkedinUrl && Date.now() - new Date(hit.fetchedAt).getTime() < COMPANY_TTL) return { ...hit, cached: true };
    const site = await loadSite(input);
    const r = await fn(input);
    const entry = { data: r.data, sources: [...(r.sources || []), ...site.sources], fetchedAt: new Date().toISOString(), model: r.model, ...((input.companyUrl || input.linkedinUrl) ? { siteUrl: [input.companyUrl, input.linkedinUrl].map((x) => String(x || "").trim()).filter(Boolean).join(" ") } : {}), ...(site.error ? { siteError: site.error } : {}), ...(r.fellBackToSite ? { fellBackToSite: r.fellBackToSite } : {}) };
    write("briefs", { ...cache, [ck]: entry });
    return { ...entry, cached: false, usage: r.usage };
  }
  if (name === "targetFit") {
    if (!input.company) throw fail(400, "Which company?");
    const resume = activeResume();
    const dataUsed = [], dataMissing = [];
    if (resume) dataUsed.push("your active resume"); else dataMissing.push("a resume (add one in Resumes)");
    const p = input.profile || {};
    if (p.whoIAm || p.whatIDo || p.proudestWork) dataUsed.push("your profile (about you)"); else dataMissing.push("the About-you fields in Profile");
    // Optionally read the person's own site / portfolio.
    let mySiteText = "";
    if (input.checkMySite) {
      const link = (p.links || []).find((l) => l && !/linkedin\.com/i.test(l));
      if (!link) dataMissing.push("your own site (add a portfolio link in Profile)");
      else try { mySiteText = (await readCompanySite(link)).text; dataUsed.push(`your site (${link})`); } catch (e) { dataMissing.push(`your site could not be read (${String(e.message || e).slice(0, 80)})`); }
    }
    // The company's own site, if given.
    const site = await loadSite(input);
    if (input.siteText) dataUsed.push("the company's website"); else if (site.error) dataMissing.push(`the company site could not be read (${site.error.slice(0, 80)})`);
    const research = (read("companies", {}) || {})[key(input.company)]?.data;
    if (research) dataUsed.push("your saved Company check"); else dataMissing.push("a Company check (ratings, news) for this company");
    // People already known here: from the person's own leads and imported connections (real data, never AI-made).
    const n = networkInputs({ job: { company: input.company, title: input.role || "" } });
    const cand = referralCandidates({ company: input.company, ctx: contextFrom(n), connections: n.connections, leads: n.leadsStore.items || [], dismissed: n.leadsStore.dismissed || [], focus: n.focus });
    const known = [...cand.leads.map((l) => `${l.name}, ${l.title || "?"} (lead; status: ${l.status})`), ...cand.atCompany.slice(0, 10).map((c) => `${c.name}, ${c.position || "?"} (LinkedIn connection)`)];
    if (known.length) dataUsed.push("your leads and LinkedIn connections here"); else dataMissing.push(n.connections.length ? "any connections at this company" : "your LinkedIn connections (import them in Networking)");
    const r = await fn({ ...input, resume, mySiteText, research, known, dataUsed, dataMissing });
    return { ...r, contacts: { leads: cand.leads.slice(0, 10).map((l) => ({ name: l.name, title: l.title, status: l.status })), connections: cand.atCompany.slice(0, 10).map((c) => ({ name: c.name, position: c.position, url: c.url, roleType: c.roleType })), links: cand.links }, sources: [...(r.sources || []), ...site.sources], fetchedAt: new Date().toISOString() };
  }
  if (name === "evaluate") {
    const text = input.resume?.text || (input.resume?.structured ? resumeToText(input.resume.structured) : "");
    input.evidence = evidenceForPrompt(buildEvidence({ resumeText: text, job: input.job || {} }));
    const result = await fn(input);
    result.data = verifyEvaluation(result.data, text, buildEvidence({ resumeText: text, job: input.job || {} }));
    return result;
  }

  if (name === "referralPlan") {
    // Hand the planner the people the person already knows at this company.
    const n = networkInputs({ job: typeof input.job === "object" ? input.job : null });
    const ctx = contextFrom(n);
    const co = typeof input.job === "object" ? matchCompany(input.job.company, ctx) : null;
    if (co) {
      const leads = (n.leadsStore.items || []).filter((l) => matchCompany(l.company, ctx)?.key === co.key && l.rating !== "not");
      const conns = n.connections.filter((c) => matchCompany(c.company, ctx)?.key === co.key).slice(0, 15);
      const known = [...leads.map((l) => `${l.name}, ${l.title || "?"} (${l.relationship || "lead"}; status: ${l.status})`), ...conns.map((c) => `${c.name}, ${c.position || "?"} (LinkedIn connection)`)];
      if (known.length) input.options = { ...(input.options || {}), connections: `${input.options?.connections || ""}\n\nPeople they already know at ${co.name} (use these by name before suggesting strangers):\n- ${[...new Set(known)].join("\n- ")}`.trim() };
    }
  }

  if (name === "findReferrers") {
    if (!input.job?.company) throw fail(400, "Add the company first.", "NO_JOB");
    const r = await fn(input);
    const all = Array.isArray(r.data?.people) ? r.data.people : [];
    const kept = keepSourced(all, r.sources || []);
    r.data = { people: kept, notes: r.data?.notes || "", dropped: all.length - kept.length };
    return r;
  }

  if (name === "referralMessages") {
    const store = read("leads", { items: [] }) || { items: [] };
    const chosen = (body.leadIds || []).slice(0, 12).map((id) => store.items.find((l) => l.id === id)).filter(Boolean);
    if (!chosen.length) throw fail(400, "Pick at least one person first.", "NO_LEADS");
    // First name, title and company only; no surnames, emails or profile links leave this computer.
    const people = chosen.map((l) => ({ id: l.id, firstName: String(l.name).split(" ")[0], title: l.title, company: l.company, relationship: l.relationship, howKnow: l.howKnow, notes: (l.notes || "").slice(0, 300), status: l.status, history: (l.interactions || []).slice(0, 3).map((i) => `${i.at} ${i.type}`).join("; ") }));
    const result = await fn({ profile: input.profile, job: input.job, people, resume: activeResume() });
    const have = new Set(people.map((p) => p.id));
    result.data.messages = (result.data.messages || []).filter((m) => have.has(m.id));
    for (const m of result.data.messages) m.aiTells = findAiTells(m.text || "");
    return result;
  }

  if (name === "rankConnections") {
    const n = networkInputs(body);
    if (!n.connections.length) throw fail(400, "Import your LinkedIn connections first.", "NO_CONNECTIONS");
    const ctx = contextFrom(n);
    const ranked = rankConnections(n.connections, ctx, { dismissed: n.leadsStore.dismissed || [], limit: 45 }).items;
    if (!ranked.length) throw fail(400, "None of your connections match your target companies or field yet. Track some jobs or add target companies first.", "NO_MATCHES");
    // Only first name, title and company leave this computer; no surnames, emails or profile links.
    const result = await fn({
      profile: input.profile,
      candidates: ranked.map((c) => ({ id: c.id, firstName: c.firstName, company: c.company, position: c.position, connectedOn: c.connectedOn, signals: c.reasons.join("; ") })),
      jobs: [...ctx.companies.values()].flatMap((c) => c.jobs.map((j) => ({ title: j.title, company: c.name, status: j.status }))).slice(0, 40),
      targets: n.leadsStore.targets || [],
    });
    const ids = new Set(ranked.map((c) => c.id));
    const byId = Object.fromEntries((result.data.ranked || []).filter((r) => ids.has(r.id)).map((r) => [r.id, { tier: r.tier, why: r.why, relatesTo: r.relatesTo, angle: r.angle }]));
    const store = read("connections", { items: [] }) || { items: [] };
    write("connections", { ...store, ai: { at: new Date().toISOString(), summary: result.data.summary, byId } });
    return { data: { summary: result.data.summary, byId, count: Object.keys(byId).length }, usage: result.usage, model: result.model };
  }

  if (name === "leadPlan") {
    const n = networkInputs(body);
    const lead = (n.leadsStore.items || []).find((l) => l.id === body.leadId);
    if (!lead) throw fail(404, "That lead no longer exists.");
    const ctx = contextFrom(n);
    const quality = leadQuality(lead, ctx);
    const cached = (read("companies", {}) || {})[key(lead.company)]?.data;
    const company = cached && !cached.raw ? [cached.oneLiner, cached.interviewProcess && `Interview process: ${cached.interviewProcess}`, cached.verdict && `Verdict: ${cached.verdict}`].filter(Boolean).join("\n") : null;
    const result = await fn({ profile: input.profile, lead, quality, jobs: quality.jobs, company, resume: activeResume() });
    result.leadId = lead.id;
    result.aiTells = findAiTells(result.data.openingMessage?.text || "");
    return result;
  }

  if (name === "networkPlan") {
    const n = networkInputs(body);
    const ov = overview(n);
    const leads = (n.leadsStore.items || []).map((l) => ({ ...l, score: ov.quality[l.id]?.score ?? 0 })).sort((a, b) => b.score - a.score).slice(0, 30);
    if (!leads.length && !ov.companies.length) throw fail(400, "Add a few leads or track a job first, so there's something to plan around.", "NOTHING_TO_PLAN");
    return fn({ profile: input.profile, leads, companies: ov.companies.slice(0, 20), untapped: ov.suggestions.filter((c) => !c.isLead && c.tier === "strong").slice(0, 10) });
  }

  if (name === "webJobSearch") {
    const focus = activeFocus(input.profile);
    input.queries = input.queries?.length ? input.queries : focus.roles?.slice(0, 3) || ["motion designer"];
  }

  const result = await fn(input);
  if (name === "tailor") {
    const original = input.resume?.structured;
    const { resume, report } = enforceFormat(original, result.data.resume);
    result.data.resume = resume;
    result.formatReport = report;
    // Re-run the deterministic ATS check on before/after so the UI can show the change.
    const jobText = typeof input.job === "string" ? input.job : `${input.job.title || ""}\n${input.job.description || input.job.text || ""}`;
    const jobTitle = typeof input.job === "string" ? "" : input.job.title || "";
    const beforeText = original ? resumeToText(original) : input.resume.text || "";
    result.ats = {
      before: analyze({ resumeText: beforeText, jobText, jobTitle }).overall,
      after: analyze({ resumeText: resumeToText(resume), jobText, jobTitle }).overall,
    };
  }
  if (name === "coverLetter" || name === "humanize") {
    const text = name === "coverLetter" ? result.data.body : result.data.text;
    result.aiTells = findAiTells(text || "");
  }
  return result;
});

// ---------- Networking ----------

route("POST", /^\/api\/network\/import$/, (req, m, body) => {
  if (!body.csv || typeof body.csv !== "string") throw fail(400, "Send {csv} with the contents of LinkedIn's Connections.csv.");
  const { items, skipped } = parseConnections(body.csv);
  if (!items.length) throw fail(400, "No connections found in that file.");
  write("connections", { importedAt: new Date().toISOString(), items, ai: null });
  return { count: items.length, skipped };
});

route("POST", /^\/api\/network\/referral-candidates$/, (req, m, body) => {
  const company = String(body.job?.company || "").trim();
  if (!company) throw fail(400, "Add the company first (pick a job, or type the company name).", "NO_JOB");
  const n = networkInputs({ job: { ...body.job, company } });
  const ctx = contextFrom(n);
  return referralCandidates({ company, ctx, connections: n.connections, leads: n.leadsStore.items || [], dismissed: n.leadsStore.dismissed || [], focus: n.focus });
});

route("POST", /^\/api\/network\/overview$/, (req, m, body) => {
  const store = read("connections", { items: [] }) || { items: [] };
  return { ...overview(networkInputs(body)), importedAt: store.importedAt || null, ai: store.ai || null, relationships: RELATIONSHIPS, statuses: LEAD_STATUSES };
});

route("POST", /^\/api\/jobs\/search$/, async (req, m, body) => {
  const s = settings();
  const profile = searchProfile();
  const q = { ...body };
  if (!q.queries?.length) q.queries = (profile.targetRoles || []).slice(0, 3);
  const wantWeb = (q.sources || []).includes("web");
  const listSources = (q.sources || []).filter((x) => x !== "web");
  const [main, web] = await Promise.all([
    listSources.length || !q.sources?.length ? searchJobs({ ...q, sources: listSources }, s, profile) : Promise.resolve({ jobs: [], status: {}, dropped: {}, total: 0 }),
    wantWeb ? tasks.webJobSearch({ profile: read("profile", {}), queries: q.queries, location: q.location, maxAgeDays: q.maxAgeDays || 30, remoteOnly: q.remoteOnly, gigs: q.gigs, webProviders: Array.isArray(q.webProviders) ? q.webProviders : undefined }).then((r) => ({ ok: true, r }), (e) => ({ ok: false, e })) : null,
  ]);
  if (web) {
    if (web.ok) {
      const list = Array.isArray(web.r.data?.jobs) ? web.r.data.jobs : [];
      const seen = new Set(main.jobs.map((j) => `${key(j.title)}|${key(j.company)}`));
      const fresh = [];
      for (const w of list) {
        if (!w.url || !w.title) continue;
        const k = `${key(w.title)}|${key(w.company)}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const j = { id: `Web:${w.url}`, source: "AI web search", via: w.source || "", title: w.title, company: w.company || "", location: w.location || "", remote: /remote/i.test(w.location || ""), rawType: w.employmentType || "", salary: w.salary || "", postedAt: Date.parse(w.posted) ? new Date(w.posted).toISOString() : null, postedText: w.posted || "", expiresAt: null, url: w.url, applyUrl: w.url, description: w.whyRelevant || "", tags: [] };
        assess(j, profile);
        if (q.types?.length && !q.types.includes(j.type)) continue;
        if (q.employers?.length && !q.employers.includes(j.employerKind)) continue;
        if (q.regions?.length && !q.regions.includes(j.region.id)) continue;
        if (w.whyRelevant) j.fit.why.unshift(w.whyRelevant);
        fresh.push(j);
      }
      // Search results can point at postings that have since closed: open each one before showing it.
      const live = await pruneClosed(fresh, { limit: 30 });
      main.jobs.push(...live.jobs);
      main.jobs.sort((a, b) => b.fit.score - a.fit.score);
      main.dropped = { ...main.dropped, closed: (main.dropped?.closed || 0) + live.closed };
      const added = live.jobs.length;
      main.status.web = { ok: true, count: added };
    } else {
      main.status.web = { ok: false, error: friendly(web.e).error };
    }
  }
  return main;
});

// Fill the tracker from a posting's address. Sites that publish structured job data need no AI; others are read by the AI.
route("POST", /^\/api\/logo$/, async (req, m, body) => ({ data: await readLogo(body.url).catch((e) => { throw fail(400, e.message); }) }));

route("POST", /^\/api\/jobs\/from-url$/, async (req, m, body) => {
  if (isLinkedIn(body.url)) {
    const s = settings();
    if (!s.apifyApiKey) throw fail(400, "LinkedIn blocks direct reading. Add your Apify token in Settings and I'll read LinkedIn posts and pages through it, or use a screenshot.", "NO_APIFY_KEY");
    const url = String(body.url).trim();
    try {
      if (isLinkedInCompany(url)) {
        const c = await withKeys("apifyApiKey", keysFor(s, "apifyApiKey"), (key) => linkedinCompany(url, { key, actor: s.apifyCompanyActor }));
        return { data: { company: c.fields.name, role: "", location: c.fields.location, workplace: "Unspecified", type: "Unspecified", salary: "", status: "applied", appliedAt: "", source: "LinkedIn", notes: c.fields.tagline || "" }, url, via: "apify", description: c.text.slice(0, 12000) };
      }
      const r = await withKeys("apifyApiKey", keysFor(s, "apifyApiKey"), (key) => linkedinJob(url, { key, actor: s.apifyJobActor }));
      return { ...r, via: "apify" };
    } catch (e) { throw e instanceof ApifyError ? fail(e.status, e.message, e.code) : e; }
  }
  const page = await readJobPage(body.url).catch((e) => { throw fail(400, e.message); });
  const j = page.job;
  const org = (typeof j?.hiringOrganization === "string" ? j.hiringOrganization : j?.hiringOrganization?.name) || "";
  if (j?.title && org) {
    const loc = [].concat(j.jobLocation || []).map((l) => [l?.address?.addressLocality, l?.address?.addressRegion, l?.address?.addressCountry?.name || l?.address?.addressCountry].filter((x) => typeof x === "string" && x).join(", ")).filter(Boolean)[0] || "";
    const sal = j.baseSalary?.value;
    const type = [].concat(j.employmentType || []).map((x) => String(x).toLowerCase()).join(" ");
    return { data: {
      company: String(org), role: String(j.title), location: loc,
      workplace: /TELECOMMUTE/i.test(j.jobLocationType || "") ? "Remote" : "Unspecified",
      type: /full/.test(type) ? "Full-time" : /part/.test(type) ? "Part-time" : /contract/.test(type) ? "Contract" : /intern/.test(type) ? "Internship" : /temp/.test(type) ? "Temporary" : "Unspecified",
      salary: sal ? [sal.minValue, sal.maxValue].filter(Boolean).join(" – ") || String(sal.value || "") : "", status: "applied", appliedAt: "",
      source: new URL(page.url).hostname.replace(/^www\./, ""), notes: "",
      logo: [j.hiringOrganization?.logo, j.hiringOrganization?.logo?.url].find((x) => typeof x === "string" && x.startsWith("https://")) || "",
    }, url: page.url, via: "page", description: j.description ? stripHtml(String(j.description)).slice(0, 12000) : "" };
  }
  requireAi();
  const r = await tasks.jobFromText({ text: page.text, url: page.url, profile: read("profile", {}) });
  return { data: r.data, url: page.url, via: "ai", description: page.text.slice(0, 12000) };
});

// Contacts in a job's hiring chain, from Prospeo. The plan (which titles to look for) is free; searches and email reveals use Prospeo credits.
const prospeoFail = (e) => (e instanceof ProspeoError ? fail(e.status, e.message, e.code) : e);
route("POST", /^\/api\/contacts\/plan$/, async (req, m, body) => {
  const job = body.job || {};
  if (!job.company) throw fail(400, "Which company?");
  let tiers = fallbackTiers(job), via = "built-in";
  if (aiStatus().ready) {
    try { tiers = (await tasks.contactPlan({ job, profile: read("profile", {}) })).data.tiers; via = "ai"; } catch { /* the built-in list still works */ }
  }
  return { tiers, via, hasKey: !!settings().prospeoApiKey };
});
route("POST", /^\/api\/contacts\/search$/, async (req, m, body) => {
  const keys = keysFor(settings(), "prospeoApiKey");
  const run = (key) => findPeople({ company: body.company, website: body.website, titles: body.titles || [], seniority: body.seniority || [] }, key);
  try { return await (keys.length ? withKeys("prospeoApiKey", keys, run) : run("")); } catch (e) { throw prospeoFail(e); }
});
route("POST", /^\/api\/contacts\/email$/, async (req, m, body) => {
  const keys = keysFor(settings(), "prospeoApiKey");
  try { return await (keys.length ? withKeys("prospeoApiKey", keys, (key) => revealEmail(body.personId, key)) : revealEmail(body.personId, "")); } catch (e) { throw prospeoFail(e); }
});

// Where the data folder is, and moving it.
route("GET", /^\/api\/data-location$/, () => dataLocation());
route("POST", /^\/api\/data-location$/, (req, m, body) => {
  try { return body.reset ? resetDataDir() : moveDataDir(body.dir, body.mode === "use" ? "use" : "move"); } catch (e) { throw e.status ? fail(e.status, e.message, e.code) : e; }
});

route("POST", /^\/api\/jobs\/verify$/, async (req, m, body) => {
  // items: [{url, applyUrl}] (or the older urls: []). The apply page is checked too when it lives on another site.
  const items = Array.isArray(body.items) ? body.items : Array.isArray(body.urls) ? body.urls.map((url) => ({ url })) : null;
  if (items) {
    const list = items.slice(0, 80).filter((x) => x && x.url);
    const out = {};
    // Small batches so we don't hammer any one site.
    for (let i = 0; i < list.length; i += 8) {
      const part = await Promise.all(list.slice(i, i + 8).map((x) => verifyPosting(x.url, x.applyUrl, { timeout: 10000 })));
      list.slice(i, i + 8).forEach((x, k) => (out[x.url] = part[k]));
    }
    return { results: out };
  }
  if (!body.url) throw fail(400, "Send {url} or {items: [{url, applyUrl}]}.");
  return verifyPosting(body.url, body.applyUrl);
});

route("POST", /^\/api\/export\/docx$/, async (req, m, body) => {
  const safe = (s) => String(s || "").replace(/[^\w.-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || "document";
  let buf, filename;
  if (body.kind === "cover") {
    if (!body.letter?.body) throw fail(400, "Send {kind:'cover', letter:{body,...}}.");
    buf = await coverLetterToDocx(body.letter);
    filename = `${safe(body.filename || `${body.letter.name || "Cover"}-Cover-Letter`)}.docx`;
  } else {
    if (!body.resume?.sections) throw fail(400, "Send {kind:'resume', resume:{contact, sections, format}, template}.");
    buf = await resumeToDocx(body.resume, body.template);
    filename = `${safe(body.filename || `${body.resume.contact?.name || "Resume"}-Resume`)}.docx`;
  }
  return { __raw: buf, headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "Content-Disposition": `attachment; filename="${filename}"` } };
});

// ---------- Static files ----------

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".webmanifest": "application/manifest+json" };

function serveStatic(req, res, pathname) {
  let p = decodeURIComponent(pathname);
  if (p === "/") p = "/index.html";
  if (IS_SEA) { // single-file build: pages are embedded in the executable
    const name = p.replace(/^\//, "");
    const data = embedded(name) || (!path.extname(p) ? embedded("index.html") : null);
    if (!data) return send(res, 404, "Not found");
    return send(res, 200, data, { "Content-Type": MIME[path.extname(embedded(name) ? name : "index.html")] || "application/octet-stream", "Cache-Control": "no-cache" });
  }
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, "Forbidden");
  fs.readFile(file, (err, data) => {
    if (err) {
      // Unknown non-asset paths fall back to the app shell.
      if (!path.extname(p)) return fs.readFile(path.join(PUBLIC, "index.html"), (e2, html) => (e2 ? send(res, 404, "Not found") : send(res, 200, html, { "Content-Type": MIME[".html"] })));
      return send(res, 404, "Not found");
    }
    send(res, 200, data, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
  });
}

// ---------- Server ----------

async function handle(req, res) {
  const url = new URL(req.url, "http://localhost");
  if (!url.pathname.startsWith("/api/")) {
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method not allowed");
    return serveStatic(req, res, url.pathname);
  }
  // Only accept browser calls from our own origin (blocks other sites poking localhost).
  const origin = req.headers.origin;
  if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)) return send(res, 403, { error: "Cross-origin requests are not allowed." });
  if (req.method === "GET" && url.pathname === "/api/live") return desktop.live(req, res);
  const r = routes.find((x) => x.method === req.method && x.pattern.test(url.pathname));
  if (!r) return send(res, 404, { error: `No route for ${req.method} ${url.pathname}` });
  const started = Date.now();
  const done = req.method === "GET" || /\/(heartbeat|bye)$/.test(url.pathname) ? null : desktop.busy();
  try {
    const body = ["POST", "PUT"].includes(req.method) ? await readBody(req) : {};
    const out = await withSearchChoice(body?.webProviders, () => r.fn(req, url.pathname.match(r.pattern), body));
    if (out && out.__raw) return send(res, 200, out.__raw, out.headers);
    send(res, 200, out ?? null);
  } catch (e) {
    const f = friendly(e);
    if (f.status >= 500) console.error(`[${req.method} ${url.pathname}]`, e);
    send(res, f.status, { error: f.error, code: f.code });
  } finally {
    done?.();
    if (process.env.LOG) console.log(`${req.method} ${url.pathname} ${Date.now() - started}ms`);
  }
}

seed();
const server = http.createServer(handle);
// AI calls can run for minutes; don't let Node cut them off.
server.requestTimeout = 15 * 60 * 1000;
server.headersTimeout = 60 * 1000;
// The portable launcher sets OPEN_BROWSER=1 so a double-click opens the app.
function openBrowser(url) {
  if (process.env.OPEN_BROWSER !== "1" && !(IS_SEA && process.env.NO_OPEN !== "1")) return; // the .exe opens your browser itself
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => {}); // no browser launcher available: the address is printed above
    child.unref();
  } catch {
    // Opening the browser is a convenience; the URL is printed either way.
  }
}

// Another program may already be using our port. Leave it alone and take the next free one.
const PORTS = process.env.PORT ? [PORT] : Array.from({ length: 10 }, (_, i) => PORT + i);
let attempt = 0;
const urlFor = (port) => `http://localhost:${port}`;
const isOurs = (port) => fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(2000) }).then(async (r) => r.ok && !!(await r.json()).providers, () => false).catch(() => false);
const show = (url) => {
  openBrowser(url);
  if (process.env.OPEN_BROWSER === "1" || (IS_SEA && process.env.NO_OPEN !== "1")) desktop.moveWindow(settings().openScreen);
};

server.on("error", async (e) => {
  if (e.code !== "EADDRINUSE") throw e;
  // Already running (e.g. double-clicked twice)? Just open it.
  if (await isOurs(PORTS[attempt])) {
    console.log(`Career Copilot is already running at ${urlFor(PORTS[attempt])}. Opening it.`);
    show(urlFor(PORTS[attempt]));
    setTimeout(() => process.exit(0), 800);
    return;
  }
  if (++attempt < PORTS.length) return void server.listen(PORTS[attempt], HOST);
  console.error(`Port ${PORT} is used by another program. Close it, or start with a different PORT (e.g. PORT=5318).`);
  process.exit(1);
});
server.once("listening", async () => {
  const url = urlFor(server.address().port);
  if (migrateSettings()) console.log("Local AI is now the default (your Claude key is kept: switch back any time in Settings).");
  await pickLocalModel();
  const s = settings();
  console.log(`Career Copilot running at ${url}`);
  const a = aiStatus(s);
  console.log(a.ready ? `AI: ${a.label}, ${a.model}${a.provider === "claude" && s.useFallbacks ? " (server-side fallbacks on)" : ""}` : a.provider === "local" ? "AI: local AI not reachable or no model installed. Start Ollama, then check Settings." : `AI: no ${a.label} API key yet. Add one in Settings to turn on AI features.`);
  show(url);
  mail.startMailWatch();
  desktop.watchTabs({ enabled: () => process.env.CC_AUTOQUIT !== "0" && settings().autoQuit !== false });
});
server.listen(PORTS[0], HOST);
