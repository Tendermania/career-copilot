import { LEVELS, levelOf, passesLevel, maxLevelFromText } from "./level.js";
// Career Copilot UI. Vanilla JS, no build step. All data lives on your machine
// (the local server writes to ./data); nothing here talks to third parties.

// ================= Utilities =================
import { setupApis } from "./apis.js";
import { setupLinkedIn } from "./linkedin.js";
import { setupInbox } from "./inbox.js";
import { setupAnswers } from "./answers.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const clone = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));
const today = () => new Date().toISOString().slice(0, 10);
const lines = (s) => String(s || "").split(/\n/).map((x) => x.trim()).filter(Boolean);
const csv = (s) => String(s || "").split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
function debounce(fn, ms = 400) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
function ago(iso) {
  if (!iso) return "";
  const d = (Date.now() - new Date(iso).getTime()) / 86400000;
  if (d < 1) return "today";
  if (d < 2) return "yesterday";
  if (d < 30) return `${Math.floor(d)} days ago`;
  return new Date(iso).toLocaleDateString();
}
function fmtDate(iso) {
  return iso ? new Date(iso.length === 10 ? iso + "T12:00:00" : iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
}
const ls = {
  get(k, d = null) { try { const v = localStorage.getItem(`cc:${k}`); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`cc:${k}`, JSON.stringify(v)); } catch { /* private mode */ } },
};

async function api(method, path, body, { signal, raw } = {}) {
  let r;
  try {
    r = await fetch(path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, signal });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    const err = new Error("Can't reach the Career Copilot server. Is `npm start` still running?");
    err.code = "OFFLINE";
    throw err;
  }
  if (!r.ok) {
    let j = {};
    try { j = await r.json(); } catch { /* not json */ }
    const err = new Error(j.error || `Request failed (${r.status})`);
    err.code = j.code;
    err.status = r.status;
    throw err;
  }
  return raw ? r : r.json();
}

function toast(msg, kind = "") {
  const t = document.createElement("div");
  t.className = `toast ${kind}`;
  t.textContent = msg;
  $("#toasts").append(t);
  setTimeout(() => t.remove(), kind === "bad" ? 6000 : 3000);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  toast("Copied");
}

function download(name, data, type = "text/plain") {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

const fileSafe = (s) => String(s || "document").replace(/[^\w.-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");

// ================= State =================
const S = {
  status: { aiReady: false, ai: { provider: "local", label: "Local AI", webSearch: true }, sources: [], aiTells: [] },
  profile: null, resumes: { activeId: null, items: [] }, tracker: { items: [] }, savedJobs: { items: [] }, documents: { items: [] }, companies: {}, settings: null,
  leads: { items: [], targets: [], dismissed: [], plan: null }, net: null, targets: { items: [] },
  ui: { job: ls.get("job", { title: "", company: "", location: "", type: "", salary: "", url: "", description: "" }), resumeId: null, jobsTab: "results", lastHidden: ls.get("lastHidden", null), lastSearch: ls.get("lastSearch", null) },
  pending: {}, results: {}, errors: {},
};
const STORE_KEYS = { profile: "profile", resumes: "resumes", tracker: "tracker", savedJobs: "saved-jobs", documents: "documents", leads: "leads", answers: "answers" };
const savers = {};
function save(key, now = false) {
  savers[key] ||= debounce(() => api("PUT", `/api/state/${STORE_KEYS[key]}`, S[key]).catch((e) => toast(`Couldn't save: ${e.message}`, "bad")), 350);
  if (now) return api("PUT", `/api/state/${STORE_KEYS[key]}`, S[key]);
  savers[key]();
}
const saveJob = debounce(() => ls.set("job", S.ui.job), 300);

async function loadAll() {
  const [status, profile, resumes, tracker, savedJobs, documents, companies, leads, targets, answers] = await Promise.all([
    api("GET", "/api/status"), api("GET", "/api/state/profile"), api("GET", "/api/state/resumes"), api("GET", "/api/state/tracker"),
    api("GET", "/api/state/saved-jobs"), api("GET", "/api/state/documents"), api("GET", "/api/state/companies"), api("GET", "/api/state/leads"), api("GET", "/api/state/target-companies"), api("GET", "/api/state/answers"),
  ]);
  Object.assign(S, {
    status, profile: profile || {}, resumes: resumes || { activeId: null, items: [] }, tracker: tracker || { items: [] },
    savedJobs: savedJobs || { items: [] }, documents: documents || { items: [] }, companies: companies || {},
    leads: { items: [], targets: [], dismissed: [], plan: null, ...(leads || {}) }, targets: { items: [], ...(targets || {}) }, answers: { items: [], ...(answers || {}) },
  });
  S.leads.items ||= [];
  S.profile.focuses ||= [];
  S.resumes.items ||= [];
  S.resumes.trash ||= [];
  S.tracker.items ||= [];
  S.savedJobs.items ||= [];
  S.documents.items ||= [];
}
/** How the UI names whichever AI is switched on: "your local AI", "Claude", "DeepSeek"… */
const aiName = () => { const a = S.status.ai; return !a || a.provider === "local" ? "your local AI" : a.provider === "claude" ? "Claude" : a.label; };
const AiName = () => aiName().replace(/^y/, "Y");
const refreshStatus = async () => { S.status = await api("GET", "/api/status"); };

const HINT_DEFAULT = { headline: "Motion Designer · 2D/3D · Rive & Lottie", craft: "Your craft. E.g. 2D/3D motion for brands and products, UI animation in Rive, editing.",
  aboutExample: "- started in graphic design, moved to motion in 2019\n- love UI animation, did the Rive onboarding for X\n- want a small in-house team, remote", resumeName: "Motion resume 2026", jobTitle: "Motion Designer", filter: "e.g. Rive, games, NYC", recipient: "Sam Lee, Motion Lead at Duolingo" };
/** Example text that follows the active focus (headline, placeholders, outreach examples…). */
function fh(key) {
  const f = activeFocus(), h = f.hints?.[key];
  if (h) return h;
  if (f.id === "motion" || !f.label) return HINT_DEFAULT[key];
  const role = f.roles?.[0] || f.label, kw = (f.keywords || []).slice(0, 2);
  return ({
    headline: `${role}${kw.length ? " · " + kw.join(" & ") : ""}`, craft: `Your craft. What you do day to day as a ${role.toLowerCase()}.`,
    aboutExample: `- how you got started in ${f.label.toLowerCase()}\n- the part of the work you love most\n- what kind of team you want, remote or not`, resumeName: `${f.label} resume 2026`, jobTitle: role,
    filter: `e.g. ${kw.join(", ") || "a skill"}, remote`, recipient: `Sam Lee, hiring manager at a company you like`,
  })[key] || HINT_DEFAULT[key];
}
const activeFocus = () => (S.profile.focuses || []).find((f) => f.id === S.profile.activeFocusId) || S.profile.focuses?.[0] || { label: "Motion graphics", roles: ["Motion Designer"], keywords: [] };
const resumeById = (id) => S.resumes.items.find((r) => r.id === id);
const activeResume = () => resumeById(S.resumes.activeId) || S.resumes.items[0] || null;
const pickedResume = () => resumeById(S.ui.resumeId) || activeResume();
const resumeText = (r) => (r ? r.text || (r.structured ? toText(r.structured) : "") : "");
const jobForAI = (j = S.ui.job) => ({ title: j.title, company: j.company, location: j.location, type: j.type, salary: j.salary, url: j.url, description: j.description });
const hasJob = (j = S.ui.job) => (j.description || "").trim().length > 40;

// ================= AI slots =================
// A slot is a region that shows the loading/error/result of one AI call. Results
// live in S.results, so you can switch tabs while Claude works and come back.
const slots = {};
const slotHTML = (key) => `<div data-slot="${key}"></div>`;

function loadingHTML(key, p) {
  return `<div class="loading" role="status" aria-live="polite"><div class="spinner" aria-hidden="true"></div><div class="grow"><b>${esc(p.label)}</b>
    <div class="small muted"><span data-elapsed="${p.t0}">0</span>s so far · usually ${p.expect < 45 ? "15–45" : "30–90"} seconds. You can use other tabs meanwhile.</div>
    <div class="bar"><span data-bar="${p.t0}" data-expect="${p.expect}"></span></div></div>
    <button class="btn small ghost" data-cancel="${key}">Cancel</button></div>`;
}

function errorHTML(e) {
  if (e.code === "NO_API_KEY") {
    return `<div class="notice info"><div class="grow"><b>This needs an AI (${esc(S.status.ai?.label || "no AI chosen")}).</b><br>AI features use your own key from any major provider (Ollama on this computer, Claude, DeepSeek, ChatGPT, Gemini and more). Everything else (ATS check, job search, tracker) works without one.</div><a class="btn small primary" href="#/settings">Set up AI</a></div>`;
  }
  if (e.code === "NO_WEB_SEARCH") return `<div class="notice info"><div class="grow">${esc(e.message)}</div><a class="btn small" href="#/settings">Settings</a></div>`;
  if (e.code === "NO_RESUME") return `<div class="notice info"><div class="grow">${esc(e.message)}</div><a class="btn small" href="#/resumes">Go to Resumes</a></div>`;
  if (["NO_CONNECTIONS", "NO_MATCHES", "NOTHING_TO_PLAN"].includes(e.code)) return `<div class="notice info"><div class="grow">${esc(e.message)}</div></div>`;
  if (e.code === "NO_JOB") return `<div class="notice info"><div class="grow">${esc(e.message)}</div></div>`;
  if (e.code === "BAD_API_KEY" || e.code === "NO_CREDIT" || e.code === "BAD_MODEL") return `<div class="notice bad"><div class="grow">${esc(e.message)}</div><a class="btn small" href="#/settings">Settings</a></div>`;
  return `<div class="notice bad"><div class="grow"><b>That didn't work.</b> ${esc(e.message)}</div></div>`;
}

function fillSlots(root = document) {
  for (const el of $$("[data-slot]", root)) fillSlot(el);
}
function fillSlot(el) {
  const k = el.dataset.slot;
  if (S.pending[k]) el.innerHTML = loadingHTML(k, S.pending[k]);
  else if (S.errors[k]) el.innerHTML = errorHTML(S.errors[k]);
  else if (S.results[k] != null && slots[k]) {
    // Fresh wrapper each time so re-renders don't stack event listeners.
    const inner = document.createElement("div");
    inner.innerHTML = slots[k].render(S.results[k]);
    el.replaceChildren(inner);
    slots[k].bind?.(inner, S.results[k]);
    initCounters(inner);
  } else el.innerHTML = slots[k]?.empty?.() || "";
}
const refreshSlot = (k) => $$(`[data-slot="${k}"]`).forEach(fillSlot);

// ---- Which web search API a search-backed feature uses. Only providers with a key (or no key needed) are listed. ----
// Shown only when the AI does not search by itself (Claude does) and more than one provider is ready.
function webPick() {
  const ready = S.status.searchOrder || [];
  const sel = S.ui.webPick || (S.ui.webPick = ls.get("webPick", null));
  if (!Array.isArray(sel)) return undefined;
  const ok = ready.filter((id) => sel.includes(id));
  return ok.length && ok.length < ready.length ? ok : undefined; // undefined = use the order saved in Settings
}
function webPickerHTML() {
  const ready = S.status.searchOrder || [];
  if ((S.status.ai?.provider || "local") === "claude" || ready.length < 2) return "";
  const labels = Object.fromEntries((S.status.searchProviders || []).map((x) => [x.id, x.label.replace(/ \(.*\)$/, "")]));
  const sel = webPick() || ready;
  return `<div class="field webpick"><label>Search with <span class="hint">tick one to use only that, or several: if one fails the next is tried</span></label>
    <div class="checks">${ready.map((id) => `<label class="check"><input type="checkbox" data-webpick="${id}" ${sel.includes(id) ? "checked" : ""}>${esc(labels[id] || id)}</label>`).join("")}</div></div>`;
}
document.addEventListener("change", (e) => {
  const t = e.target.closest?.("[data-webpick]");
  if (!t) return;
  const boxes = [...document.querySelectorAll("[data-webpick]")];
  let ids = boxes.filter((b) => b.checked).map((b) => b.dataset.webpick);
  if (!ids.length) { t.checked = true; ids = [t.dataset.webpick]; toast("Keep at least one search source ticked.", "bad"); }
  S.ui.webPick = ids; ls.set("webPick", ids);
  boxes.forEach((b) => (b.checked = ids.includes(b.dataset.webpick)));
});

async function runAI(key, task, body, { label = `${AiName()} is working…`, expect = 60, onDone } = {}) {
  if (S.pending[key]) return;
  { const wp = webPick(); if (wp) body = { ...body, webProviders: wp }; }
  if (!S.status.aiReady) {
    S.errors[key] = Object.assign(new Error("No API key"), { code: "NO_API_KEY" });
    refreshSlot(key);
    return;
  }
  const ctrl = new AbortController();
  S.pending[key] = { label, expect, t0: Date.now(), ctrl };
  delete S.errors[key];
  refreshSlot(key);
  updateNavBusy();
  try {
    const r = await api("POST", `/api/ai/${task}`, body, { signal: ctrl.signal });
    S.results[key] = r;
    delete S.pending[key];
    await onDone?.(r);
    try { archiveResult(task, r, body); } catch (err) { console.warn("Couldn't archive result:", err); }
  } catch (e) {
    if (e.name !== "AbortError") S.errors[key] = e;
  } finally {
    delete S.pending[key];
    refreshSlot(key);
    updateNavBusy();
  }
}

setInterval(() => {
  for (const el of $$("[data-elapsed]")) el.textContent = Math.round((Date.now() - Number(el.dataset.elapsed)) / 1000);
  for (const el of $$("[data-bar]")) {
    const s = (Date.now() - Number(el.dataset.bar)) / 1000;
    el.style.width = `${Math.min(95, (s / Number(el.dataset.expect)) * 85)}%`;
  }
}, 1000);

// ================= Global delegated handlers =================
document.addEventListener("click", (e) => {
  const c = e.target.closest("[data-cancel]");
  if (c) { S.pending[c.dataset.cancel]?.ctrl.abort(); return; }
  const cp = e.target.closest("[data-copy-from]");
  if (cp) {
    const t = $(cp.dataset.copyFrom);
    if (t) copyText(t.value ?? t.innerText);
    return;
  }
  const cpt = e.target.closest("[data-copy]");
  if (cpt) copyText(cpt.dataset.copy);
});

function updateCounter(ta) {
  const c = ta.nextElementSibling?.classList.contains("counter") ? ta.nextElementSibling : null;
  if (!c) return;
  const n = ta.value.length, lim = Number(ta.dataset.limit) || 0;
  const words = ta.value.trim() ? ta.value.trim().split(/\s+/).length : 0;
  c.textContent = lim ? `${n} / ${lim} characters` : `${n} characters · ${words} words`;
  c.classList.toggle("over", !!lim && n > lim);
}
document.addEventListener("input", (e) => {
  if (e.target.matches("textarea[data-count]")) updateCounter(e.target);
});
const counted = (attrs = "", value = "", limit = 0) => `<textarea data-count ${limit ? `data-limit="${limit}"` : ""} ${attrs}>${esc(value)}</textarea><div class="counter"></div>`;
const initCounters = (root) => $$("textarea[data-count]", root).forEach(updateCounter);

// ================= Text helpers (client) =================
function highlightTells(text) {
  let h = esc(text);
  for (const p of S.status.aiTells || []) {
    const re = new RegExp(`(${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/'/g, "(?:'|&#39;|’)")})`, "gi");
    h = h.replace(re, '<mark class="tell" title="Sounds generic / AI-written">$1</mark>');
  }
  return h.replace(/\[[^\]\n]{2,60}\]/g, (m) => `<mark class="ph" title="Fill this in">${m}</mark>`);
}
function tellsIn(text) {
  const t = String(text).toLowerCase();
  const hits = (S.status.aiTells || []).filter((p) => t.includes(p));
  const dashes = (String(text).match(/—/g) || []).length;
  if (dashes >= 3) hits.push(`${dashes} em dashes`);
  return hits;
}
const placeholdersIn = (text) => [...new Set(String(text).match(/\[[^\]\n]{2,60}\]/g) || [])];

function toText(r) {
  if (!r) return "";
  const c = r.contact || {};
  const out = [c.name, c.headline, [c.location, c.phone, c.email, ...(c.links || [])].filter(Boolean).join(" | "), ""];
  for (const s of r.sections || []) {
    out.push((s.heading || "").toUpperCase());
    if (s.text) out.push(s.text);
    for (const it of s.items || []) {
      const head = [it.title, it.organization, it.location, it.dates].filter(Boolean).join(" | ");
      if (head) out.push(head);
      if (it.details) out.push(it.details);
      for (const b of it.bullets || []) out.push(`- ${b}`);
    }
    out.push("");
  }
  return out.filter((x) => x != null).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function wordDiff(a, b) {
  const A = String(a || "").split(/(\s+)/), B = String(b || "").split(/(\s+)/);
  if (A.length * B.length > 250000) return `<del>${esc(a)}</del> <ins>${esc(b)}</ins>`;
  const m = A.length, n = B.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  let i = 0, j = 0, out = "";
  while (i < m && j < n) {
    if (A[i] === B[j]) { out += esc(A[i]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out += `<del>${esc(A[i])}</del>`; i++; }
    else { out += `<ins>${esc(B[j])}</ins>`; j++; }
  }
  while (i < m) out += `<del>${esc(A[i++])}</del>`;
  while (j < n) out += `<ins>${esc(B[j++])}</ins>`;
  return out.replace(/<\/del><del>/g, "").replace(/<\/ins><ins>/g, "");
}

// ================= Resume rendering =================
function applyCase(s, mode) {
  s = String(s || "");
  if (mode === "UPPERCASE") return s.toUpperCase();
  if (mode === "Title Case") return s.replace(/\w\S*/g, (w) => (/^(and|of|the|in|for)$/i.test(w) ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1)));
  if (mode === "Sentence case") return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  return s;
}

function layoutFrom(fmt = {}) {
  const l = String(fmt.itemLayout || "").toLowerCase();
  const tokens = [["title", /title|role|position|degree/], ["organization", /company|organi[sz]ation|org\b|employer|school|client|studio/], ["location", /location|city/], ["dates", /date/]];
  const order = tokens.map(([k, re]) => [k, l.search(re)]).filter((x) => x[1] >= 0).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
  const sep = (l.match(/\s[|•·–—-]\s|,\s/) || [" | "])[0];
  return { order: order.length >= 2 ? order : ["title", "organization", "location", "dates"], sep, datesRight: !order.length || order[order.length - 1] === "dates" };
}

function linkify(s) {
  const t = String(s || "");
  if (/@/.test(t) && !/\s/.test(t)) return `<a href="mailto:${esc(t)}">${esc(t)}</a>`;
  if (/^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(t)) return `<a href="${esc(/^https?:/i.test(t) ? t : `https://${t}`)}">${esc(t)}</a>`;
  return esc(t);
}

// Per-template look. "original" takes its numbers from what was measured in the uploaded file.
const TPL_DEFAULTS = {
  original: { fs: 10.5, lh: 1.25, ff: "Calibri, Carlito, 'Segoe UI', Arial, sans-serif", margin: [54, 54, 54, 54], before: 10, after: 4, gap: 4, nameFs: 18, rule: true },
  classic: { fs: 10.5, lh: 1.3, ff: "Georgia, 'Times New Roman', serif", margin: [54, 54, 54, 54], before: 12, after: 5, gap: 6, nameFs: 17, rule: true },
  modern: { fs: 10.5, lh: 1.3, ff: "Arial, Helvetica, sans-serif", margin: [54, 54, 54, 54], before: 12, after: 5, gap: 6, nameFs: 18, rule: false },
  compact: { fs: 9, lh: 1.22, ff: "Arial, Helvetica, sans-serif", margin: [36, 40, 36, 40], before: 8, after: 3, gap: 3, nameFs: 14, rule: true },
};

// Everything the preview needs to know about the page: size, margins, type, spacing.
function pageSpec(r, template = "original") {
  const d = TPL_DEFAULTS[template] || TPL_DEFAULTS.original;
  const pg = template === "original" ? r?.format?.page : null;
  const hd = template === "original" ? r?.format?.heading : null;
  const A4 = pg?.size === "A4";
  const wPt = pg?.widthPt || (A4 ? 595.3 : 612), hPt = pg?.heightPt || (A4 ? 841.9 : 792);
  const m = pg?.margins ? [pg.margins.top, pg.margins.right, pg.margins.bottom, pg.margins.left] : d.margin;
  const lhRaw = pg?.lineHeight;
  return {
    size: pg?.size || "Letter", wPt, hPt, margin: m,
    fs: pg?.fontSizePt || d.fs, lh: lhRaw ? Math.max(1.05, lhRaw) : d.lh,
    ff: pg?.font ? fontStackClient(pg.font) : d.ff,
    before: pg?.sectionBeforePt != null ? pg.sectionBeforePt : d.before, after: pg?.headingAfterPt != null ? pg.headingAfterPt : d.after,
    nameFs: pg?.nameSizePt || d.nameFs, contactFs: pg?.contactSizePt || 0,
    headerAlign: pg?.headerAlign || (template === "modern" ? "left" : "center"),
    rule: hd ? hd.rule : d.rule, gap: d.gap, headBold: hd ? hd.bold !== false : true,
  };
}
function fontStackClient(name) {
  const alt = { Calibri: "Calibri, Carlito", Arial: "Arial, Arimo, Helvetica", "Times New Roman": "'Times New Roman', Tinos", Cambria: "Cambria, Caladea" }[name] || `'${name}'`;
  return `${alt}, ${/times|georgia|garamond|cambria|palatino/i.test(name) ? "Georgia, serif" : "'Segoe UI', Arial, sans-serif"}`;
}

// Inline lists keep a separator glued to the previous item so a wrapped line never starts with "|".
function inlineList(items, sep) {
  const s = (sep || " | ").trim();
  const glue = s === "," ? ", " : `&nbsp;${esc(s)} `;
  return items.map((t) => `<span class="nw">${esc(t)}</span>`).join(glue);
}

// "Coursework in Studio Art. GPA: 3.9 ..." with no title: lift the opening phrase into the title (same rule as lib/layout.js).
function liftEntryTitles(data) {
  const re = /^((?:coursework|course work|major|minor|concentration|studies|certificate|specialization|focus)\b[^.\n]{0,70}?)\s*[.:]\s+(?=\S)/i;
  for (const sec of data?.sections || []) for (const it of sec.items || []) {
    if (it.title || !it.details) continue;
    const m = String(it.details).match(re);
    if (!m || m[1].split(/\s+/).length > 9) continue;
    it.title = m[1].trim(); it.details = it.details.slice(m[0].length).trim();
  }
  return data;
}

// One block = one unbreakable piece of the page. Spacing is padding, so block heights add up exactly.
// tight < 1 squeezes spacing (then type, slightly) so a resume that was one page stays one page.
function resumeBlocks(r, template = "original", tight = 1) {
  const fmt = r.format || {};
  const c = r.contact || {};
  const original = template === "original";
  r = liftEntryTitles(structuredClone(r));
  const sp = pageSpec(r, template);
  if (tight < 1) {
    sp.lh = Math.max(1.08, sp.lh * tight);
    sp.before *= tight * tight; sp.after *= tight * tight; sp.gap *= tight * tight;
    const type = Math.max(0.93, 1 - (1 - tight) * 0.45);
    sp.fs = Math.round(sp.fs * type * 100) / 100; sp.nameFs *= type; if (sp.contactFs) sp.contactFs *= type;
    sp.margin = sp.margin.map((v) => Math.max(18, v * Math.min(1, tight + 0.08)));
  }
  const scale = sp.fs / (pageSpec(r, template).fs || sp.fs);
  const hcase = original ? fmt.headingCase || "UPPERCASE" : template === "modern" ? "Title Case" : "UPPERCASE";
  const bullet = original && fmt.bulletChar ? fmt.bulletChar.trim().slice(0, 2) : "•";
  const lay = layoutFrom(fmt);
  const contact = [c.location, c.phone, c.email, ...(c.links || [])].filter(Boolean).map(linkify).join(original ? esc(lay.sep.includes("|") ? "  |  " : "  ·  ") : "  ·  ");
  const blocks = [];
  const add = (h, keep = false) => blocks.push({ h, keep });
  const printed = original && fmt.header ? headerLines(c, fmt.header) : "";
  add(`<header class="rb rb-header" style="text-align:${sp.headerAlign};font-size:${sp.fs}pt"><h1 class="rs-name" style="font-size:${sp.nameFs}pt">${esc(c.name)}</h1>${c.headline ? `<p class="rs-headline">${esc(c.headline)}</p>` : ""}${printed ? printed.map((h) => `<p class="rs-contact rs-printed"${sp.contactFs ? ` style="font-size:${sp.contactFs}pt"` : ""}>${h}</p>`).join("") : contact ? `<p class="rs-contact"${sp.contactFs ? ` style="font-size:${sp.contactFs}pt"` : ""}>${contact}</p>` : ""}</header>`);
  for (const s of r.sections || []) {
    const L = s.layout || null;
    add(`<div class="rb rb-h" style="padding-top:${sp.before}pt;padding-bottom:${sp.after}pt"><h2 class="rs-heading${sp.rule ? "" : " no-rule"}${sp.headBold ? "" : " plain"}">${esc(applyCase(s.heading, hcase))}</h2></div>`, true);
    if (s.text) for (const para of String(s.text).split(/\n+/)) add(`<p class="rb rs-text">${esc(para)}</p>`);
    const items = s.items || [];
    if (L?.mode === "inline" && items.length && items.every((it) => it.title && !it.bullets?.length && !it.organization && !it.dates)) {
      // Keep the original's line breaks when the list still has the same number of entries.
      const titles = items.map((it) => it.title);
      const rows = original && L.lineBreaks?.length > 1 && L.lineBreaks.reduce((a, b) => a + b, 0) === titles.length ? L.lineBreaks : [titles.length];
      let at = 0;
      add(`<p class="rb rs-inline">${rows.map((n) => inlineList(titles.slice(at, (at += n)), L.sep)).join("<br>")}</p>`);
      continue;
    }
    items.forEach((it, idx) => {
      const gap = idx === 0 ? 0 : L?.itemGapPt != null && original ? L.itemGapPt : sp.gap;
      let left, right = "", below = "", sub = "";
      if (L?.mode === "labelled" && it.title && !it.organization && !it.dates && !it.bullets?.length) {
        add(`<div class="rb rs-label" style="padding-top:${idx ? 1 : 0}pt"><b>${esc(it.title)}:</b> ${esc(it.details)}</div>`);
        return;
      }
      if (original && L?.order?.length) {
        const fields = [...(it.title && !L.order.includes("title") ? ["title"] : []), ...L.order, ...["title", "organization", "location"].filter((f) => !L.order.includes(f) && !(f === "title" && it.title))];
        const boldSet = new Set(L.boldFields?.length ? L.boldFields : [L.order[0]]);
        const sepTxt = L.sep && L.sep.trim() === "|" ? " | " : L.sep || " | ";
        const present = fields.filter((f) => it[f]);
        const place = L.datesPlacement || "right";
        if (present.length > 1) {
          // Two rows: role (bold) with the dates right-aligned, then company | location in italics underneath.
          left = `<b>${esc(it[present[0]])}</b>`;
          sub = present.slice(1).map((f) => esc(it[f])).join(esc(sepTxt));
          if (it.dates) { if (place === "below") below = esc(it.dates); else right = esc(it.dates); }
        } else {
          left = present.map((f) => (boldSet.has(f) ? `<b>${esc(it[f])}</b>` : esc(it[f]))).join(esc(sepTxt));
          if (it.dates) {
            if (place === "below") below = esc(it.dates);
            else if (place === "inline") left += `${esc(sepTxt)}${esc(it.dates)}`;
            else right = esc(it.dates);
          }
        }
      } else if (original) {
        const ord = lay.datesRight ? lay.order.filter((k) => k !== "dates") : lay.order;
        left = ord.map((k) => it[k]).filter(Boolean).map((v, i) => (i === 0 ? `<b>${esc(v)}</b>` : esc(v))).join(esc(lay.sep));
        right = lay.datesRight ? esc(it.dates || "") : "";
      } else {
        left = [it.title && `<b>${esc(it.title)}</b>`, it.organization && esc(it.organization)].filter(Boolean).join(template === "modern" ? " — " : ", ");
        right = [it.location, it.dates].filter(Boolean).map(esc).join(" · ");
      }
      const hasMore = !!(sub || below || it.details || it.bullets?.length);
      const size = (pt) => (original && pt ? ` style="font-size:${Math.round(pt * scale * 100) / 100}pt"` : "");
      if (original && L?.dateItalic && right) right = `<i>${right}</i>`;
      if (original && L?.titleSizePt && left) left = `<span${size(L.titleSizePt)}>${left}</span>`;
      if (left || right) add(`<div class="rb rs-line" style="padding-top:${gap}pt"><span>${left}</span><span class="rs-right"${size(L?.dateSizePt)}>${right}</span></div>`, hasMore);
      if (sub) add(`<div class="rb rs-sub"${size(L?.subSizePt)}><i>${sub}</i></div>`, !!(below || it.details || it.bullets?.length));
      if (below) add(`<div class="rb rs-dateline">${below}</div>`, !!(it.details || it.bullets?.length));
      if (it.details) add(`<p class="rb rs-details">${esc(it.details)}</p>`, !!it.bullets?.length);
      (it.bullets || []).forEach((b, bi) => add(`<ul class="rb rs-bullets"><li style="padding-top:${original && fmt.page ? 0 : bi ? 1 : 2}pt">${esc(b)}</li></ul>`));
    });
  }
  const css = `--bullet:'${bullet.replace(/'/g, "")} ';--fs:${sp.fs}pt;--lh:${sp.lh};--ff:${sp.ff.replace(/"/g, "'")}`;
  return { blocks, css, sp };
}

// The contact details in the order and with the words the original file printed.
function headerLines(c, header) {
  const links = (c.links || []).filter(Boolean);
  const key = (u) => String(u).replace(/^https?:\/\/(www\.)?/i, "").toLowerCase().split("/")[0];
  const used = new Set();
  const a = (href, text) => `<a href="${esc(href)}">${esc(text)}</a>`;
  const show = (k) => {
    if (["email", "phone", "location"].includes(k)) { used.add(k); return c[k] ? (k === "email" ? linkify(c[k]) : esc(c[k])) : ""; }
    const u = links.find((x) => !used.has(x) && key(x) === k);
    if (!u) return "";
    used.add(u);
    return header.labels?.[k] ? a(/^https?:/i.test(u) ? u : `https://${u}`, header.labels[k]) : linkify(u.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, ""));
  };
  const sep = header.sep.trim() ? `&nbsp;${esc(header.sep.trim())} ` : "&nbsp;&nbsp; ";
  const out = header.lines.map((keys) => keys.map(show).filter(Boolean));
  // Anything added since the upload still shows.
  const rest = ["location", "phone", "email"].filter((f) => c[f] && !used.has(f)).map(show).concat(links.filter((u) => !used.has(u)).map((u) => linkify(u)));
  if (rest.length) (out[out.length - 1] ||= []).push(...rest);
  return out.filter((l) => l.length).map((l) => l.join(sep));
}

// How much to squeeze so the preview has no more pages than the original file.
function fitFor(r, template = "original") {
  const target = template === "original" ? r?.format?.pages : 0;
  if (!target) return 1;
  for (let k = 1; k >= 0.8; k -= 0.02) if (layPages(r, template, k).pages.length <= target) return k;
  return 1;
}

// Measure every block at the real page width, then deal them onto Letter/A4 sheets.
function layPages(r, template, tight) {
  const { blocks, css, sp } = resumeBlocks(r, template, tight);
  const PX = 96 / 72;
  const W = sp.wPt * PX, H = sp.hPt * PX;
  const [mt, mr, mb, ml] = sp.margin.map((v) => v * PX);
  const contentW = W - ml - mr, contentH = H - mt - mb;
  const probe = document.createElement("div");
  probe.className = `rs-measure tpl-${template}`;
  probe.style.cssText = `${css};width:${contentW}px`;
  probe.innerHTML = blocks.map((b) => b.h).join("");
  document.body.appendChild(probe);
  const hs = [...probe.children].map((n) => n.getBoundingClientRect().height);
  probe.remove();
  const pages = [[]];
  let used = 0;
  blocks.forEach((b, i) => {
    const h = hs[i] || 0;
    const cur = pages.at(-1);
    if (used + h > contentH + 0.5 && cur.length) {
      // Don't strand a heading or an entry's title line at the bottom of a page.
      let k = cur.length;
      while (k > 0 && blocks[cur[k - 1]].keep) k--;
      if (k === 0) k = cur.length;
      const moved = cur.splice(k);
      pages.push(moved);
      used = moved.reduce((n, j) => n + hs[j], 0);
    }
    pages.at(-1).push(i);
    used += h;
  });
  return { blocks, css, sp, pages, W, H, mt, mr, mb, ml, lastFill: Math.min(1, used / contentH) };
}

// Borderless: one continuous sheet. Used for print too.
function renderResume(r, template = "original", tight = 1) {
  if (!r) return "";
  const { blocks, css } = resumeBlocks(r, template, tight);
  return `<article class="paper tpl-${template}" style="${css}">${blocks.map((b) => b.h).join("")}</article>`;
}

// Page view: the same sheets that will print.
function paintResume(el, r, template = "original", view = "page") {
  if (!r) { el.innerHTML = ""; return; }
  const tight = fitFor(r, template);
  if (view !== "page") { el.innerHTML = renderResume(r, template, tight); return; }
  const { blocks, css, sp, pages, W, H, mt, mr, mb, ml, lastFill } = layPages(r, template, tight);
  const avail = el.clientWidth || W;
  const zoom = Math.min(1, avail / W);
  const sheets = pages.map((idx, n) => `<div class="sheet" style="width:${W}px;height:${H}px;padding:${mt}px ${mr}px ${mb}px ${ml}px"><div class="paper-inner tpl-${template}" style="${css}">${idx.map((i) => blocks[i].h).join("")}</div><span class="sheet-no">Page ${n + 1} of ${pages.length}</span></div>`).join("");
  const orig = template === "original" ? r.format?.page : null;
  const note = pages.length > 1 && lastFill < 0.2
    ? `Page ${pages.length} is only ${Math.round(lastFill * 100)}% full, so trimming a few lines would bring this to ${pages.length - 1} page${pages.length > 2 ? "s" : ""}.`
    : pages.length === 1 && lastFill > 0.97 ? "This page is completely full; any addition will spill onto a second page." : "";
  const inch = (pt) => `${Math.round((pt / 72) * 100) / 100}″`;
  el.innerHTML = `<div class="page-info small muted"><b>${pages.length} page${pages.length > 1 ? "s" : ""}</b> · ${esc(sp.size)} · margins ${sp.margin.every((v) => v === sp.margin[0]) ? inch(sp.margin[0]) : sp.margin.map(inch).join(" / ")} · ${esc(orig?.font || (sp.ff.split(",")[0].replace(/['"]/g, "")))} ${sp.fs}pt${note ? `<br>${esc(note)}` : ""}</div>
    <div class="sheets" style="zoom:${zoom}">${sheets}</div>`;
}

function printHTML(html, pageCss = "") {
  let st = $("#pagePrintStyle");
  if (!st) { st = document.createElement("style"); st.id = "pagePrintStyle"; document.head.appendChild(st); }
  st.textContent = pageCss ? `@media print { @page { ${pageCss} } }` : "";
  $("#printArea").innerHTML = html;
  setTimeout(() => window.print(), 50);
}

async function exportDocx(payload, name) {
  try {
    const r = await api("POST", "/api/export/docx", payload, { raw: true });
    download(name, await r.blob());
  } catch (e) {
    toast(e.message, "bad");
  }
}

// Shared export bar for a structured resume.
function resumeExportBar(id, fileId = "") {
  const view = S.ui.resumeView || "page";
  const templates = [...(fileId ? ["file"] : []), "original", "classic", "modern", "compact"];
  return `<div class="row" data-export="${id}">
    <div class="seg" role="radiogroup" aria-label="Template">${templates.map((t, i) => `<label><input type="radio" name="tpl-${id}" value="${t}" ${i === 0 ? "checked" : ""}>${t === "file" ? "Your original file" : t === "original" ? (fileId ? "Editable copy" : "Original format") : t[0].toUpperCase() + t.slice(1)}</label>`).join("")}</div>
    <div class="seg" role="radiogroup" aria-label="Preview style">${[["page", "Page view"], ["flow", "Borderless"]].map(([v, l]) => `<label><input type="radio" name="view-${id}" value="${v}" ${view === v ? "checked" : ""}>${l}</label>`).join("")}</div>
    <span class="grow"></span>
    <button class="btn small" data-act="print">Print / PDF</button>
    <button class="btn small" data-act="docx">DOCX</button>
    <button class="btn small" data-act="txt">Plain text</button>
    <button class="btn small ghost" data-act="copy">Copy text</button>
  </div><div class="resume-preview" data-preview="${id}" style="margin-top:12px"></div>`;
}
function bindResumeExport(root, id, getResume, fileId = "") {
  const bar = $(`[data-export="${id}"]`, root);
  const prev = $(`[data-preview="${id}"]`, root);
  if (!bar) return;
  const tpl = () => $(`input[name="tpl-${id}"]:checked`, bar)?.value || "original";
  const view = () => $(`input[name="view-${id}"]:checked`, bar)?.value || "page";
  const fileUrl = `/api/resume-file/${fileId}`;
  const draw = () => {
    S.ui.resumeView = view();
    if (tpl() === "file") prev.innerHTML = `<iframe class="file-preview" title="Your uploaded resume" src="${fileUrl}#view=FitH&navpanes=0"></iframe><p class="small muted">This is the exact file you uploaded. Print / PDF opens it unchanged.</p>`;
    else paintResume(prev, getResume(), tpl(), view());
  };
  bar.addEventListener("change", draw);
  let lastW = 0;
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
    if (!prev.isConnected) return ro.disconnect();
    const w = Math.round(prev.clientWidth);
    if (w && Math.abs(w - lastW) > 4) { lastW = w; draw(); }
  }) : null;
  ro?.observe(prev);
  bar.addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (!act) return;
    const r = getResume();
    const base = fileSafe(`${r.contact?.name || "Resume"}-${activeFocus().roles?.[0] || "Resume"}`);
    if (act === "print" && tpl() === "file") window.open(fileUrl, "_blank");
    else if (act === "print") {
      const tight = fitFor(r, tpl());
      const sp = resumeBlocks(r, tpl(), tight).sp;
      printHTML(renderResume(r, tpl(), tight), `size: ${sp.size === "A4" ? "A4" : "letter"}; margin: ${sp.margin.map((v) => `${v}pt`).join(" ")};`);
    }
    if (act === "docx") exportDocx({ kind: "resume", resume: r, template: tpl() === "file" ? "original" : tpl() }, `${base}.docx`);
    if (act === "txt") download(`${base}.txt`, toText(r));
    if (act === "copy") copyText(toText(r));
  });
  draw();
}

// ================= Shared pickers =================
const pickable = (t) => !t.archived && (t.status === "saved" || !!t.description);
function jobOptions() {
  const saved = S.savedJobs.items.map((j) => `<option value="saved:${esc(j.id)}">${esc(j.title)} — ${esc(j.company)}</option>`).join("");
  const tracked = S.tracker.items.filter(pickable).map((t) => `<option value="tracker:${esc(t.id)}">${esc(t.role)} — ${esc(t.company)} (${t.status === "saved" ? "pending" : "tracker"})</option>`).join("");
  return `<option value="">Pick a saved job…</option>${saved}${tracked}`;
}

function jobPickerHTML(prefix, { compact = false } = {}) {
  const j = S.ui.job;
  return `<div class="job-picker" data-jp="${prefix}">
    ${S.savedJobs.items.length || S.tracker.items.some(pickable) ? `<div class="field"><select data-jsel aria-label="Pick a saved job">${jobOptions()}</select></div>` : ""}
    <div class="grid cols-2"><div class="field"><label>Job title</label><input type="text" data-jf="title" value="${esc(j.title)}" placeholder="${esc(fh("jobTitle"))}"></div>
    <div class="field"><label>Company</label><input type="text" data-jf="company" value="${esc(j.company)}" placeholder="Studio or company"></div></div>
    <div class="field"><label>Job description <span class="hint">paste the whole posting</span></label><textarea data-jf="description" class="${compact ? "" : "tall"}" placeholder="Paste the job posting here…">${esc(j.description)}</textarea></div>
  </div>`;
}
function bindJobPicker(root, onChange = () => {}) {
  for (const jp of $$("[data-jp]", root)) {
    $$("[data-jf]", jp).forEach((el) => el.addEventListener("input", () => { S.ui.job[el.dataset.jf] = el.value; saveJob(); onChange(); }));
    $("[data-jsel]", jp)?.addEventListener("change", (e) => {
      const [kind, id] = e.target.value.split(":");
      const src = kind === "saved" ? S.savedJobs.items.find((x) => x.id === id) : S.tracker.items.find((x) => x.id === id);
      if (!src) return;
      setWorkingJob(kind === "saved" ? src : { title: src.role, company: src.company, location: src.location, type: src.type, salary: src.salary, url: src.url, description: src.description });
      for (const f of ["title", "company", "description"]) $(`[data-jf="${f}"]`, jp).value = S.ui.job[f] || "";
      onChange();
    });
  }
}
function setWorkingJob(j) {
  S.ui.job = { id: j.id, title: j.title || "", company: j.company || "", location: j.location || "", type: j.type || "", salary: payLine(j), url: j.applyUrl || j.url || "", description: j.description || "" };
  saveJob();
}

function resumePickerHTML(label = "Resume version") {
  if (!S.resumes.items.length) return `<div class="notice quiet"><div class="grow">No resume yet.</div><a class="btn small" href="#/resumes">Add one</a></div>`;
  const cur = pickedResume()?.id;
  return `<div class="field"><label>${esc(label)}</label><select data-rsel>${S.resumes.items.map((r) => `<option value="${esc(r.id)}" ${r.id === cur ? "selected" : ""}>${esc(r.name)}${r.id === S.resumes.activeId ? " (active)" : ""}</option>`).join("")}</select></div>`;
}
function bindResumePicker(root, onChange = () => {}) {
  $$("[data-rsel]", root).forEach((el) => el.addEventListener("change", () => { S.ui.resumeId = el.value; onChange(); }));
}

function resumeForAI(r) {
  return r ? { text: r.text || toText(r.structured), structured: r.structured || null } : null;
}

// Structured resume editor (used for editing any version, AI output included).
function structuredEditorHTML(r) {
  const c = r.contact || {};
  let h = `<div class="grid cols-2">
    ${["name", "headline", "email", "phone", "location"].map((f) => `<div class="field"><label>${f[0].toUpperCase() + f.slice(1)}</label><input type="text" data-sp="contact.${f}" value="${esc(c[f])}"></div>`).join("")}
    <div class="field"><label>Links <span class="hint">one per line</span></label><textarea data-sp="contact.links" data-kind="lines" rows="2" style="min-height:60px">${esc((c.links || []).join("\n"))}</textarea></div></div>`;
  (r.sections || []).forEach((s, i) => {
    h += `<div class="card" style="margin-top:12px;background:var(--surface-2)"><div class="card-head"><input type="text" data-sp="sections.${i}.heading" value="${esc(s.heading)}" aria-label="Section heading" style="font-weight:700;max-width:340px"><span class="badge">${esc(s.kind)}</span></div>`;
    if (s.text || !(s.items || []).length) h += `<div class="field"><label>Text</label><textarea data-sp="sections.${i}.text">${esc(s.text)}</textarea></div>`;
    (s.items || []).forEach((it, j) => {
      h += `<div class="card" style="margin-top:8px"><div class="grid cols-4">${["title", "organization", "location", "dates"].map((f) => `<div class="field"><label>${f[0].toUpperCase() + f.slice(1)}</label><input type="text" data-sp="sections.${i}.items.${j}.${f}" value="${esc(it[f])}"></div>`).join("")}</div>
        ${it.details ? `<div class="field"><label>Details</label><textarea data-sp="sections.${i}.items.${j}.details" style="min-height:60px">${esc(it.details)}</textarea></div>` : ""}
        <div class="field"><label>Bullets <span class="hint">one per line</span></label><textarea data-sp="sections.${i}.items.${j}.bullets" data-kind="lines">${esc((it.bullets || []).join("\n"))}</textarea></div>
        <div class="row end"><button class="btn small ghost danger" data-rm-item="${i}.${j}">Remove item</button></div></div>`;
    });
    h += `<div class="row" style="margin-top:8px"><button class="btn small" data-add-item="${i}">+ Add item</button></div></div>`;
  });
  return h;
}
function setPath(obj, path, val) {
  const ks = path.split(".");
  let o = obj;
  for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]] ??= /^\d+$/.test(ks[i + 1]) ? [] : {};
  o[ks.at(-1)] = val;
}
function bindStructuredEditor(root, r, onChange, rerender) {
  root.addEventListener("input", (e) => {
    const el = e.target.closest("[data-sp]");
    if (!el) return;
    setPath(r, el.dataset.sp, el.dataset.kind === "lines" ? lines(el.value) : el.value);
    onChange();
  });
  root.addEventListener("click", (e) => {
    const add = e.target.closest("[data-add-item]");
    const rm = e.target.closest("[data-rm-item]");
    if (add) { r.sections[+add.dataset.addItem].items.push({ title: "", organization: "", location: "", dates: "", bullets: [], details: "" }); onChange(); rerender(); }
    if (rm) { const [i, j] = rm.dataset.rmItem.split(".").map(Number); r.sections[i].items.splice(j, 1); onChange(); rerender(); }
  });
}

function dialog(html, { onOpen } = {}) {
  const d = document.createElement("dialog");
  d.innerHTML = html;
  document.body.append(d);
  d.addEventListener("close", () => d.remove());
  d.addEventListener("click", (e) => { if (e.target === d || e.target.closest("[data-close]")) d.close(); });
  d.showModal();
  onOpen?.(d);
  return d;
}

function scoreRing(v, sm = false) {
  const c = v >= 75 ? "var(--good)" : v >= 50 ? "var(--accent)" : v >= 30 ? "var(--warn)" : "var(--bad)";
  return `<div class="score ${sm ? "sm" : ""}" style="--v:${v};--c:${c}" role="img" aria-label="Score ${v} of 100"><span>${v}</span></div>`;
}
const sevBadge = (s) => `<span class="badge ${s === "high" || s === "dealbreaker" ? "bad" : s === "medium" || s === "major" ? "warn" : "info"}">${esc(s)}</span>`;
const list = (arr, cls = "plain") => (arr?.length ? `<ul class="${cls}">${arr.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p class="muted small">None.</p>`);
const editableList = (arr) => (arr?.length ? `<ul class="plain">${arr.map((x) => `<li contenteditable="true">${esc(x)}</li>`).join("")}</ul>` : `<p class="muted small">None.</p>`);

function saveDocument(type, title, data, jobRef = S.ui.job) {
  const doc = { id: uid(), type, title, createdAt: new Date().toISOString(), job: { title: jobRef.title, company: jobRef.company }, data };
  S.documents.items.unshift(doc);
  save("documents");
  toast("Saved");
  return doc;
}

// ================= Router / navigation =================
const ICONS = {
  answers: '<path d="M4 5h16v11H9l-5 4zM8 9h8M8 12h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  inbox: '<path d="M4 13l2.500-8h11l2.500 8M4 13v6h16v-6M4 13h5l1 2.500h4l1-2.500h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  linkedin: '<rect x="3" y="3" width="18" height="18" rx="4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 10.5V17M8 7.2v.1M12 17v-6.5M12 13c0-1.6 1-2.5 2.4-2.5S16.5 11.400 16.500 13v4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  apis: '<path d="M9 7V3M15 7V3M7 7h10v4a5 5 0 0 1-10 0zM12 16v5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  interests: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  library: '<path d="M4 7l8-4 8 4-8 4zM4 12l8 4 8-4M4 17l8 4 8-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>',
  dashboard: '<path d="M4 13h6V4H4zm10 7h6V11h-6zM4 20h6v-4H4zm10-11h6V4h-6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  profile: '<circle cx="12" cy="8" r="4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  resumes: '<path d="M7 3h7l5 5v13H7z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M14 3v5h5M10 13h6M10 17h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  evaluate: '<path d="M4 18l5-5 4 4 7-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M15 9h5v5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  ats: '<path d="M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8.5 12l2.5 2.5 4.5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  jobs: '<rect x="3" y="7" width="18" height="13" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9 7V5h6v2M3 12h18" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  targets: '<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
  companies: '<path d="M4 21V5l8-2v18M12 8h8v13M7 8h2M7 12h2M7 16h2M15 12h2M15 16h2M2 21h20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  networking: '<circle cx="6" cy="12" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="18" cy="6" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="18" cy="18" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8.3 10.8l7.4-3.6M8.3 13.2l7.4 3.6" stroke="currentColor" stroke-width="1.8"/>',
  cover: '<rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3 7l9 6 9-6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  interview: '<path d="M4 5h16v10H9l-5 4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  tracker: '<path d="M5 4v16M12 4v10M19 4v6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  settings: '<circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
};
const VIEWS = {};
const NAV = [
  ["Overview", ["dashboard", "profile", "interests", "resumes", "tracker"]],
  ["Apply", ["jobs", "linkedin", "inbox", "companies", "targets"]],
  ["Reach out", ["networking", "cover", "interview"]],
  ["Manage", ["library", "settings"]],
];
function view(id, title, render) {
  VIEWS[id] = { id, title, render };
}

function renderNav() {
  const cur = currentRoute().id;
  const due = S.tracker.items.filter(isFollowUpDue).length;
  const leadsDue = S.leads.items.filter(isLeadDue).length;
  $("#sidebar").innerHTML = NAV.map(([g, ids]) => `<div class="nav-group">${g}</div>${ids.map((id) => `<a href="#/${id}" ${id === cur ? 'aria-current="page"' : ""}><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id]}</svg>${VIEWS[id].title}${id === "tracker" && due ? `<span class="badge warn">${due}</span>` : ""}${id === "inbox" && inbox.count() ? `<span class="badge accent">${inbox.count()}</span>` : ""}${id === "networking" && leadsDue ? `<span class="badge warn">${leadsDue}</span>` : ""}<span class="badge accent" data-busy="${id}" hidden>…</span></a>`).join("")}`).join("");
  $("#sidebar").insertAdjacentHTML("beforeend", `<div class="version">v${esc(S.status.version || "")} · ${esc(S.status.build || "")}</div>`);
  updateNavBusy();
  const fp = $("#focusPill");
  fp.innerHTML = (S.profile.focuses || []).map((f) => `<option value="${esc(f.id)}" ${f.id === activeFocus().id ? "selected" : ""}>${esc(f.label)}</option>`).join("") + `<option value="__suggest">＋ Add a focus from my resume…</option>`;
  fp.closest("label").title = "Your active career focus. It sets your job-search roles, ATS keywords, AI writing context and the example text across the app. Switch it any time.";
}

const BUSY_MAP = { interests: ["angles", "voice"], jobs: ["jobs", "studios"], companies: ["company"], targets: ["tfit"], networking: ["referral", "outreach", "leadplan", "netplan", "rankconn", "referrers", "refmsgs"], cover: ["cover", "humanize", "brief", "revise"], interview: ["interview"], profile: ["about"], resumes: ["structure", "evaluate", "tailor", "extract"] };
function updateNavBusy() {
  for (const el of $$("[data-busy]")) el.hidden = !((BUSY_MAP[el.dataset.busy] || []).some((k) => S.pending[k]) || (el.dataset.busy === "targets" && Object.keys(S.pending).some((k) => k.startsWith("tf:"))));
}

// Sections that were folded into others, so old bookmarks and links still land in the right place.
const MOVED = { apis: ["settings", ""], answers: ["interests", ""], evaluate: ["resumes", "tab=tailor"], ats: ["resumes", "tab=ats"] };
function currentRoute() {
  let [id, q] = location.hash.replace(/^#\/?/, "").split("?");
  if (MOVED[id]) [id, q] = [MOVED[id][0], q || MOVED[id][1]];
  id = id.split("/")[0]; // "linkedin/people" is the LinkedIn page
  return { id: VIEWS[id] ? id : "dashboard", params: new URLSearchParams(q || "") };
}
function go(id, params = "") {
  location.hash = `#/${id}${params ? `?${params}` : ""}`;
}
function render() {
  const { id, params } = currentRoute();
  const v = VIEWS[id];
  document.title = `${v.title} · Career Copilot`;
  renderNav();
  // Fresh <main> per render so listeners attached by the previous view don't pile up.
  const old = $("#main");
  const main = old.cloneNode(false);
  old.replaceWith(main);
  v.render(main, params);
  fillSlots(main);
  initCounters(main);
  closeMenu();
}
const rerender = () => {
  const y = window.scrollY;
  render();
  window.scrollTo(0, y);
};
function closeMenu() {
  $("#sidebar").classList.remove("open");
  $("#scrim").hidden = true;
  $("#menuBtn").setAttribute("aria-expanded", "false");
}
const pageHead = (title, sub, actions = "") => `<div class="page-head"><div><h1>${esc(title)}</h1>${sub ? `<p>${sub}</p>` : ""}</div>${actions ? `<div class="row">${actions}</div>` : ""}</div>`;

// ================= Dashboard =================
const STATUSES = ["saved", "applied", "responded", "interviewing", "offer", "accepted", "working", "rejected", "ghosted", "withdrawn", "ended"];
const ROLE_STATUSES = ["accepted", "working"]; // shown in the Current roles area, not on the application board
const STATUS_LABEL = { saved: "Pending", applied: "Applied", interviewing: "Interviewing", offer: "Offer", rejected: "Rejected", ghosted: "Ghosted", responded: "Responded", withdrawn: "Withdrawn", accepted: "Accepted (not started)", working: "Currently working", ended: "Ended" };
// Days after applying that the follow-up reminder appears (Settings, default 5).
const followUpDays = () => Math.min(60, Math.max(1, Number(S.status?.followUpDays) || 5));
const dayAfter = (iso, n) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
// A reminder that was cleared stays cleared for good.
function isFollowUpDue(t) {
  return S.status?.followUpReminders !== false && !t.archived && !t.followUpDone && t.followUpAt && t.followUpAt <= today() && ["saved", "applied", "interviewing"].includes(t.status);
}

view("dashboard", "Dashboard", (main) => {
  const p = S.profile, f = activeFocus();
  const items = S.tracker.items.filter((t) => !t.archived);
  const due = items.filter(isFollowUpDue);
  const counts = Object.fromEntries(STATUSES.map((s) => [s, items.filter((t) => t.status === s).length]));
  const last = S.ui.lastSearch;
  const savedIds = new Set(S.savedJobs.items.map((j) => j.id));
  if (last && !S.results.jobs) S.results.jobs = { ...last, status: {}, dropped: {}, restored: true };
  freshenOnce(S.results.jobs, "lastSearch", "jobs"); // drop matches that closed since the search
  const matches = (S.results.jobs?.jobs || last?.jobs || []).filter((j) => !savedIds.has(j.id) && j.fit?.score >= 40 && !isGone(j)).slice(0, 6);
  const r = activeResume();

  const actions = [];
  if (!S.status.aiReady) actions.push(["Set up your AI (Ollama, or a key for Claude, ChatGPT, Gemini…) to turn on evaluation, tailoring and writing help.", "#/settings", "Settings"]);
  if (!p.name || !p.whoIAm) actions.push(["Tell Career Copilot who you are. It's what makes the writing sound like you.", "#/profile", "Profile"]);
  if (!r) actions.push(["Add your resume (PDF, DOCX or paste).", "#/resumes", "Resumes"]);
  else if (!r.structured && S.status.aiReady) actions.push([`Structure "${r.name}" so tailoring can keep its format.`, "#/resumes", "Resumes"]);
  for (const t of due) actions.push([`Follow up with ${t.company} about ${t.role}${t.contacts ? ` (${t.contacts.split("\n")[0]})` : ""}.`, "#/tracker", "Tracker"]);
  for (const l of S.leads.items.filter(isLeadDue).slice(0, 4)) actions.push([`${l.nextAction || "Follow up"}: ${l.name}${l.company ? ` (${l.company})` : ""}.`, "#/networking", "Leads"]);
  const savedNotApplied = S.savedJobs.items.filter((j) => !items.some((t) => t.jobId === j.id && t.status !== "saved")).length;
  if (savedNotApplied) actions.push([`${savedNotApplied} saved job${savedNotApplied > 1 ? "s" : ""} waiting. Evaluate one and apply.`, "#/jobs?tab=saved", "Saved jobs"]);
  if (!last || Date.now() - new Date(last.at).getTime() > 2 * 86400000) actions.push(["Run a fresh job search. New postings appear daily.", "#/jobs", "Jobs"]);
  const interviewing = items.filter((t) => t.status === "interviewing");
  for (const t of interviewing.slice(0, 2)) actions.push([`Prep for your ${t.company} interview.`, "#/interview", "Interview prep"]);

  main.innerHTML = `${pageHead(p.name ? `Hi ${p.name.split(" ")[0]}` : "Welcome", `Focus: <b>${esc(f.label)}</b> · ${esc((f.roles || []).slice(0, 3).join(", "))}`)}
  ${!S.status.aiReady ? `<div class="notice info" style="margin-bottom:14px"><div class="grow"><b>Running without AI.</b> ATS checks, job search, saving jobs and the tracker all work now. Set up your AI in Settings (Ollama on this computer, or a cloud key) for evaluation, tailoring, cover letters and outreach.</div><a class="btn small primary" href="#/settings">Set up AI</a></div>` : ""}
  <div class="grid cols-4">
    <div class="card"><div class="stat">${items.filter((t) => ["applied", "interviewing"].includes(t.status)).length}</div><div class="stat-label">Active applications</div></div>
    <div class="card"><div class="stat" style="color:${due.length ? "var(--bad)" : "inherit"}">${due.length}</div><div class="stat-label">Follow-ups due</div></div>
    <div class="card"><div class="stat">${counts.interviewing}</div><div class="stat-label">Interviewing</div></div>
    <div class="card"><div class="stat">${S.leads.items.filter((l) => l.rating !== "not" && l.status !== "dead").length}</div><div class="stat-label">Networking leads · ${S.savedJobs.items.length} saved jobs</div></div>
  </div>
  <div class="grid cols-2" style="margin-top:14px">
    <div class="card"><div class="card-head"><h2>Next actions</h2></div>
      ${actions.length ? `<ul class="list">${actions.slice(0, 8).map(([t, href, lbl]) => `<li class="row"><span class="grow">${esc(t)}</span><a class="btn small" href="${href}">${esc(lbl)}</a></li>`).join("")}</ul>` : `<p class="muted">You're on top of things. Nice.</p>`}
    </div>
    <div class="card"><div class="card-head"><h2>Follow-ups due</h2><span class="spacer"></span><a class="btn small ghost" href="#/tracker">Tracker</a></div>
      ${due.length ? `<ul class="list">${due.map((t) => `<li><b>${esc(t.role)}</b> · ${esc(t.company)}<div class="small muted">Due ${fmtDate(t.followUpAt)} · ${STATUS_LABEL[t.status]}${t.appliedAt ? ` · applied ${fmtDate(t.appliedAt)}` : ""}</div></li>`).join("")}</ul>` : `<p class="muted">Nothing due. Set follow-up dates in the tracker (about a week after applying is typical).</p>`}
    </div>
  </div>
  <div class="card" style="margin-top:14px"><div class="card-head"><h2>New matches</h2><span class="muted small">${last ? `from your search ${ago(last.at)}` : ""}</span><span class="spacer"></span><a class="btn small" href="#/jobs">Search jobs</a></div>
    ${matches.length ? `<ul class="list">${matches.map((j) => `<li class="row">${scoreRing(j.fit.score, true)}<div class="grow"><a href="${esc(j.applyUrl || j.url)}" target="_blank" rel="noopener"><b>${esc(j.title)}</b></a> · ${esc(j.company)}<div class="small muted">${esc(j.type)} · ${j.remote ? "Remote" : esc(j.location)}${payLine(j) ? ` · ${esc(payLine(j))}` : ""} · ${esc(j.source)} · ${ago(j.postedAt)}${(S.ui.verify[j.url] || j.verified)?.status === "open" ? " · confirmed open" : ""}</div></div></li>`).join("")}</ul>${S.results.jobs?.freshened === "checking" ? '<p class="small muted" style="margin:10px 0 0">Re-checking that these are still open…</p>' : ""}` : `<p class="muted">No matches yet. Run a search in Jobs.</p>`}
  </div>
  <div class="card" style="margin-top:14px"><div class="card-head"><h2>Pipeline</h2></div>
    <div class="row">${STATUSES.map((s) => `<div style="min-width:110px"><div class="stat">${counts[s]}</div><div class="stat-label">${STATUS_LABEL[s]}</div></div>`).join("")}</div>
  </div>`;
});

// ================= Profile =================
const PROFILE_FIELDS = [
  ["whoIAm", "Who I am", "In your own words. Background, what drives you, what makes you you."],
  ["whatIDo", "What I do", "@craft"],
  ["proudestWork", "Work I'm proudest of", "2-3 projects with what you did and what happened."],
  ["values", "What matters to me in a job", "Team, craft, stability, mission, pay, growth…"],
  ["workStyle", "How I like to work", "Async/sync, solo vs. team, feedback style, pace."],
  ["story", "Career story", "Pivots, gaps, why this field. Used to explain things honestly."],
  ["goals", "Goals", "Next 1-3 years."],
  ["dealBreakers", "Deal-breakers", "Unpaid tests, on-site only, crunch culture…"],
];

view("profile", "Profile", (main) => {
  const p = S.profile;
  p.preferences ||= {};
  const f = activeFocus();
  main.innerHTML = `${pageHead("Who I am", `This is the human part. Everything ${aiName()} writes for you draws on it, so it sounds like you and tells your real story. Saved automatically.`)}
  <div class="split">
    <div class="stack">
      <div class="card"><h2>Basics</h2>
        <div class="field"><label>Name</label><input type="text" data-pk="name" value="${esc(p.name)}"></div>
        <div class="field"><label>Headline</label><input type="text" data-pk="headline" value="${esc(p.headline)}" placeholder="${esc(fh("headline"))}"></div>
        <div class="field"><label>Location</label><input type="text" data-pk="location" value="${esc(p.location)}"></div>
        <div class="field"><label>Links <span class="hint">portfolio, reel, LinkedIn — one per line</span></label><textarea data-pk="links" data-kind="lines" style="min-height:80px">${esc((p.links || []).join("\n"))}</textarea></div>
      </div>
      <div class="card"><h2>Preferences</h2>
        <label>Workplace</label><div class="checks" style="margin-bottom:14px">${["Remote", "Hybrid", "On-site"].map((w) => `<label class="check"><input type="checkbox" data-pref="workplace" value="${w}" ${(p.preferences.workplace || []).includes(w) ? "checked" : ""}>${w}</label>`).join("")}</div>
        <label>Employment types</label><div class="checks" style="margin-bottom:14px">${["Full-time", "Part-time", "Contract", "Contract-to-hire", "Freelance", "Internship"].map((w) => `<label class="check"><input type="checkbox" data-pref="types" value="${w}" ${(p.preferences.types || []).includes(w) ? "checked" : ""}>${w}</label>`).join("")}</div>
        <div class="grid cols-2"><div class="field"><label>Minimum pay</label><input type="text" data-prefk="minPay" value="${esc(p.preferences.minPay)}" placeholder="$85k or $60/hr"></div>
        <div class="field"><label>Locations</label><input type="text" data-prefk="locations" value="${esc(p.preferences.locations)}" placeholder="NYC, US remote"></div></div>
      </div>
      <div class="card"><div class="card-head"><h2>Job focuses</h2><span class="spacer"></span><button class="btn small" id="suggestFocus"><span class="ai-dot"></span>Suggest from resume</button><button class="btn small" id="addFocus">+ New focus</button></div>
        <p class="small muted">A focus is a career direction (e.g. Motion graphics, Social media marketing). Each has its own target roles and keywords, and switching it from the top bar changes job search, ATS keywords, AI writing and the example text across the app.</p>
        <div id="focusSuggest" hidden></div>
        <div class="field"><label>Editing</label><select id="focusSel">${p.focuses.map((x) => `<option value="${esc(x.id)}" ${x.id === f.id ? "selected" : ""}>${esc(x.label)}${x.id === p.activeFocusId ? " (active)" : ""}</option>`).join("")}</select></div>
        <div id="focusForm"></div>
      </div>
    </div>
    <div class="stack">
      <div class="card"><div class="card-head"><h2>About you</h2><span class="spacer"></span><button class="btn small" id="helpWrite"><span class="ai-dot"></span>Help me write this</button></div>
        <div id="aboutHelper" hidden class="stack" style="margin-bottom:14px">
          <div class="field"><label>Rough answers <span class="hint">bullet points, half sentences, anything</span></label><textarea id="aboutAnswers" placeholder="${esc(fh("aboutExample")).replace(/\n/g, "&#10;")}">${esc(S.ui.aboutAnswers || "")}</textarea></div>
          <div class="row"><button class="btn primary" id="aboutRun"><span class="ai-dot"></span>Draft it</button></div>
          ${slotHTML("about")}
        </div>
        ${PROFILE_FIELDS.map(([k, label, hint]) => `<div class="field"><label for="pf-${k}">${label} <span class="hint">${hint === "@craft" ? esc(fh("craft")) : hint}</span></label><textarea id="pf-${k}" data-pk="${k}">${esc(p[k])}</textarea></div>`).join("")}
      </div>
      <div class="card"><h2>Voice samples</h2><p class="small muted">Paste 2-4 things you've written yourself: emails, posts, a past cover letter you liked. ${AiName()} matches this voice.</p>
        <textarea data-pk="voiceSamples" class="tall">${esc(p.voiceSamples)}</textarea>
      </div>
    </div>
  </div>`;

  main.addEventListener("input", (e) => {
    const el = e.target;
    if (el.dataset.pk) { p[el.dataset.pk] = el.dataset.kind === "lines" ? lines(el.value) : el.value; save("profile"); }
    if (el.dataset.prefk) { p.preferences[el.dataset.prefk] = el.value; save("profile"); }
    if (el.id === "aboutAnswers") S.ui.aboutAnswers = el.value;
  });
  main.addEventListener("change", (e) => {
    const el = e.target;
    if (el.dataset.pref) { p.preferences[el.dataset.pref] = $$(`[data-pref="${el.dataset.pref}"]:checked`, main).map((x) => x.value); save("profile"); }
  });

  let editing = f.id;
  const drawFocus = () => {
    const x = p.focuses.find((y) => y.id === editing) || p.focuses[0];
    if (!x) { $("#focusForm").innerHTML = ""; return; }
    $("#focusForm").innerHTML = `
      <div class="field"><label>Label</label><input type="text" data-fk="label" value="${esc(x.label)}"></div>
      <div class="field"><label>Target roles <span class="hint">comma or new line</span></label><textarea data-fk="roles" data-kind="csv" style="min-height:70px">${esc((x.roles || []).join(", "))}</textarea></div>
      <div class="field"><label>Keywords / tools</label><textarea data-fk="keywords" data-kind="csv" style="min-height:70px">${esc((x.keywords || []).join(", "))}</textarea></div>
      <div class="field"><label>Avoid <span class="hint">jobs mentioning these rank lower</span></label><input type="text" data-fk="avoidKeywords" data-kind="csv" value="${esc((x.avoidKeywords || []).join(", "))}" placeholder="unpaid, commission only"></div>
      <div class="grid cols-2"><div class="field"><label>Industries</label><input type="text" data-fk="industries" data-kind="csv" value="${esc((x.industries || []).join(", "))}" placeholder="tech, games, broadcast"></div>
      <div class="field"><label>Seniority</label><input type="text" data-fk="seniority" value="${esc(x.seniority)}" placeholder="mid / senior"></div></div>
      <div class="row">${x.id === p.activeFocusId ? `<span class="badge good">Active</span>` : `<button class="btn small primary" id="activateFocus">Make active</button>`}<span class="grow"></span>${p.focuses.length > 1 ? `<button class="btn small ghost danger" id="delFocus">Delete</button>` : ""}</div>`;
    $("#focusForm").oninput = (e) => {
      const el = e.target.closest("[data-fk]");
      if (!el) return;
      x[el.dataset.fk] = el.dataset.kind === "csv" ? csv(el.value) : el.value;
      save("profile");
      if (el.dataset.fk === "label") renderNav();
    };
    $("#activateFocus")?.addEventListener("click", () => { p.activeFocusId = x.id; save("profile"); rerender(); });
    $("#delFocus")?.addEventListener("click", () => {
      if (!confirm(`Delete the focus "${x.label}"?`)) return;
      p.focuses = p.focuses.filter((y) => y.id !== x.id);
      if (p.activeFocusId === x.id) p.activeFocusId = p.focuses[0]?.id;
      save("profile");
      rerender();
    });
  };
  drawFocus();
  $("#focusSel").addEventListener("change", (e) => { editing = e.target.value; drawFocus(); });
  const syncFocusUI = (activate) => { $("#focusSel").innerHTML = p.focuses.map((x) => `<option value="${esc(x.id)}" ${x.id === editing ? "selected" : ""}>${esc(x.label)}${x.id === p.activeFocusId ? " (active)" : ""}</option>`).join(""); drawFocus(); renderNav(); };
  const addFocusObj = (fo, activate) => {
    const clean = { id: fo.id || uid(), label: fo.label, roles: fo.roles || [], keywords: fo.keywords || [], avoidKeywords: fo.avoidKeywords || [], industries: fo.industries || [], seniority: fo.seniority || "", hints: fo.hints };
    p.focuses.push(clean); editing = clean.id; if (activate) p.activeFocusId = clean.id;
    save("profile"); syncFocusUI(); return clean;
  };
  const drawSuggest = (r) => {
    S.ui.lastSuggest = r;
    const box = $("#focusSuggest"); box.hidden = false;
    const has = (label) => p.focuses.some((x) => x.label.toLowerCase() === label.toLowerCase());
    box.innerHTML = `<div class="notice info" style="margin-bottom:10px"><div class="grow"><b>Based on your resume</b> <span class="badge ${r.via === "ai" ? "accent" : ""}">${r.via === "ai" ? "AI analysis" : "keyword match"}</span>${r.aiError ? `<div class="small" style="color:var(--warn)">AI unavailable: ${esc(r.aiError)}</div>` : ""}${r.via !== "ai" ? `<div class="small muted">Add an AI key in Settings for a deeper read, including adjacent fields.</div>` : ""}</div><button class="btn small ghost" id="closeSuggest">Close</button></div>
      ${r.focuses.map((x, i) => `<div class="change" style="margin-bottom:8px"><div class="row" style="flex-wrap:nowrap"><div class="grow"><b>${esc(x.label)}</b> <span class="badge ${x.strength === "strong" ? "good" : x.strength === "solid" ? "info" : ""}">${esc(x.strength || "")}</span><div class="small muted">${esc(x.why || "")}</div><div class="chips" style="margin-top:6px">${(x.roles || []).slice(0, 4).map((t) => `<span class="chip">${esc(t)}</span>`).join("")}</div></div>
        ${has(x.label) ? `<span class="badge good">Added</span>` : `<div class="row" style="flex-wrap:nowrap"><button class="btn small" data-addf="${i}">Add</button><button class="btn small primary" data-addf="${i}" data-act="1">Add &amp; use</button></div>`}</div></div>`).join("") || `<div class="muted small">No clear matches found in your resume. Pick a preset below.</div>`}
      <div class="small muted" style="margin:12px 0 6px">Or start from a preset:</div><div class="chips" id="presetChips">${(r.presets || []).map((x) => `<button class="chip" type="button" data-preset="${esc(x.id)}" style="cursor:pointer" ${has(x.label) ? "disabled" : ""}>${esc(x.label)}</button>`).join("")}</div>`;
    $("#closeSuggest").onclick = () => { box.hidden = true; S.ui.lastSuggest = null; };
    $$("[data-addf]", box).forEach((b) => (b.onclick = () => { const fo = r.focuses[+b.dataset.addf]; addFocusObj(fo, !!b.dataset.act); toast(b.dataset.act ? `Now focused on ${fo.label}` : `Added ${fo.label}`); if (b.dataset.act) rerender(); else drawSuggest(r); }));
    $$("[data-preset]", box).forEach((b) => (b.onclick = async () => { const all = (await api("GET", "/api/focuses/presets")).presets; const fo = all.find((x) => x.id.startsWith(b.dataset.preset + "-")); if (!fo) return; addFocusObj(fo, false); toast(`Added ${fo.label}`); drawSuggest(r); }));
  };
  $("#suggestFocus").addEventListener("click", async () => {
    const box = $("#focusSuggest"); box.hidden = false; box.innerHTML = `<div class="loading"><div class="spinner"></div><div class="grow">Reading your resume…</div></div>`;
    try { drawSuggest(await api("POST", "/api/focuses/suggest", {})); } catch (e) { box.innerHTML = errorHTML(e); }
  });
  if (S.ui.lastSuggest) drawSuggest(S.ui.lastSuggest);
  if (S.ui.openSuggest) { S.ui.openSuggest = false; $("#suggestFocus").click(); $("#suggestFocus").scrollIntoView({ block: "center" }); }
  $("#addFocus").addEventListener("click", () => {
    const n = { id: uid(), label: "New focus", roles: [], keywords: [], avoidKeywords: [], industries: [], seniority: "" };
    p.focuses.push(n);
    save("profile");
    editing = n.id;
    rerender();
  });
  $("#helpWrite").addEventListener("click", () => { $("#aboutHelper").hidden = !$("#aboutHelper").hidden; });
  if (S.pending.about || S.results.about || S.errors.about) $("#aboutHelper").hidden = false;
  $("#aboutRun").addEventListener("click", () => runAI("about", "aboutDraft", { answers: $("#aboutAnswers").value }, { label: "Drafting your About text…", expect: 40 }));
});

slots.about = {
  render: (r) => {
    const d = r.data;
    return `<div class="card" style="background:var(--surface-2)"><p class="small muted">Edit anything, then use what you like. Nothing is saved until you click “Use”.</p>
      ${[["headline", "Headline"], ["whoIAm", "Who I am"], ["whatIDo", "What I do"], ["elevatorPitch", "Elevator pitch"]].map(([k, l]) => `<div class="field"><label>${l}</label><textarea data-draft="${k}" ${k === "headline" ? 'style="min-height:44px"' : ""}>${esc(d[k])}</textarea>
      <div class="row end" style="margin-top:4px">${k !== "elevatorPitch" ? `<button class="btn small" data-use="${k}">Use</button>` : ""}<button class="btn small ghost" data-copy-from="[data-draft='${k}']">Copy</button></div></div>`).join("")}
      ${d.followUpQuestions?.length ? `<h4>To make it more specific</h4>${list(d.followUpQuestions)}` : ""}</div>`;
  },
  bind: (el) => {
    el.addEventListener("click", (e) => {
      const k = e.target.closest("[data-use]")?.dataset.use;
      if (!k) return;
      S.profile[k] = $(`[data-draft="${k}"]`, el).value;
      save("profile");
      const target = document.querySelector(`[data-pk="${k}"]`);
      if (target) target.value = S.profile[k];
      toast("Added to your profile");
    });
  },
};

// ================= Resumes =================
async function readFileAsBase64(file) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(file);
  });
}

async function addResumeFromFile(file) {
  if (file.size > 15 * 1024 * 1024) return toast("That file is over 15 MB.", "bad");
  toast(`Reading ${file.name}…`);
  try {
    const data = await readFileAsBase64(file);
    const r = await api("POST", "/api/parse", { name: file.name, mime: file.type, data });
    const item = { id: uid(), name: file.name.replace(/\.[^.]+$/, ""), createdAt: new Date().toISOString(), text: r.text, layout: r.layout || null, meta: r.meta, structured: null, source: "upload" };
    if (["pdf", "docx"].includes(r.meta.type)) {
      try { await api("POST", "/api/resume-file", { id: item.id, name: file.name, data }); item.fileId = item.id; } catch (e) { toast(`Couldn't keep the original file: ${e.message}`, "bad"); }
    }
    S.resumes.items.unshift(item);
    if (!S.resumes.activeId) S.resumes.activeId = item.id;
    S.ui.resumeSel = item.id;
    await save("resumes", true);
    toast("Resume added");
    rerender();
    if (S.status.aiReady) structureResume(item);
  } catch (e) {
    toast(e.message, "bad");
  }
}

function structureResume(item) {
  return runAI("structure", "structureResume", { text: item.text, layout: item.layout || null, links: item.meta?.links || [] }, {
    label: `Reading the structure of “${item.name}”…`, expect: 40,
    onDone: (r) => {
      item.structured = r.data;
      save("resumes");
      if (currentRoute().id === "resumes") rerender();
    },
  });
}

// ================= Interests & voice =================
const POST_SOURCES = ["LinkedIn", "X / Twitter", "Reddit", "Instagram", "Discord / Slack", "Email", "Blog / newsletter", "Text / DM", "Journal", "Other"];
const COVER_DEFAULTS = () => ({ tone: "warm and direct", length: "standard (250-350 words)", format: "letter", hook: "", recipient: "", notes: "" });
const wordCount = (s) => String(s || "").trim().split(/\s+/).filter(Boolean).length;
const VOICE_LISTS = [["rules", "Rules for writing as me"], ["signaturePhrases", "Words and phrases I really use"], ["avoid", "Things I never say"], ["values", "What I value"], ["topics", "Topics I come back to"]];

view("interests", "Interests & voice", (main) => {
  const p = S.profile;
  p.interests ||= [];
  p.posts ||= [];
  const idraft = S.ui.intDraft ||= { title: "", notes: "", tags: "" };
  const pdraft = S.ui.postDraft ||= { source: "LinkedIn", text: "", multi: false };
  const sel = S.ui.intSel ||= null; // null = all
  const picked = (i) => sel == null || sel.includes(i.id);
  const totalWords = p.posts.reduce((n, x) => n + wordCount(x.text), 0);
  const g = p.voiceGuide;
  const { ask, about } = answers.cards();
  main.innerHTML = `${pageHead("Interests & voice", `Who you are beyond the resume: what you care about, facts about you and how you actually write. ${AiName()} answers application questions from it and keeps every draft sounding like you. Saved automatically.`)}
  <div class="split"><div class="stack">
    ${about}
    <div class="card"><h2>Things I'm into</h2>
      <p class="small muted">Hobbies, obsessions, side projects, odd skills, opinions, things you make for fun. They don't need to look like work. ${AiName()} only uses the ones that honestly connect to a job.</p>
      <div class="field"><label>What <span class="hint">a short name</span></label><input type="text" id="intTitle" value="${esc(idraft.title)}" placeholder="e.g. Making tiny arcade games, 90s anime title sequences, restoring synths"></div>
      <div class="field"><label>Details <span class="hint">what you do, how deep you go, anything you've made or learned</span></label><textarea id="intNotes" style="min-height:70px">${esc(idraft.notes)}</textarea></div>
      <div class="field"><label>Tags <span class="hint">optional, comma separated</span></label><input type="text" id="intTags" value="${esc(idraft.tags)}" placeholder="games, music, hands-on"></div>
      <div class="row add-row"><button class="btn primary" id="intAdd">Add</button></div>
      <div id="intList" style="margin-top:14px">${p.interests.length ? p.interests.map((i) => `<div class="card" style="margin-top:10px;background:var(--surface-2)" data-int="${esc(i.id)}">
        <div class="row" style="flex-wrap:nowrap"><input type="text" data-ik="title" value="${esc(i.title)}" aria-label="Interest" style="font-weight:700" class="grow"><button class="btn small ghost danger" data-int-del="${esc(i.id)}">Delete</button></div>
        <div class="field" style="margin-top:8px"><textarea data-ik="notes" style="min-height:56px" aria-label="Details">${esc(i.notes)}</textarea></div>
        <div class="field" style="margin:0"><input type="text" data-ik="tags" value="${esc((i.tags || []).join(", "))}" placeholder="tags" aria-label="Tags"></div></div>`).join("") : `<p class="small muted">Nothing here yet.</p>`}</div>
    </div>
    <div class="card"><h2>Turn them into angles for a job</h2>
      <p class="small muted">Pick a job and ${aiName()} finds the honest connections, writes a resume line, a cover-letter hook and a talking point for each, and suggests unconventional ways to apply (a spec piece, a teardown, a pitch).</p>
      ${jobPickerHTML("int", { compact: true })}${resumePickerHTML()}
      ${p.interests.length ? `<label>Use these interests</label><div class="checks" style="margin-bottom:12px">${p.interests.map((i) => `<label class="check"><input type="checkbox" data-isel="${esc(i.id)}" ${picked(i) ? "checked" : ""}>${esc(i.title)}</label>`).join("")}</div>` : `<div class="notice info small" style="margin-bottom:10px">Add an interest above first, or run it anyway and ${aiName()} will cautiously work from your profile.</div>`}
      <button class="btn primary" id="angRun"><span class="ai-dot"></span>Find angles</button>
      ${slotHTML("angles")}
    </div>
  </div><div class="stack">
    ${ask}
    <div class="card"><h2>My posts and writing</h2>
      <p class="small muted">Paste things you've actually written: social posts, replies, emails to friends, journal entries, a newsletter. ${AiName()} learns how you write and talk, and what you value, and uses it in everything it drafts. The more real and casual, the better.</p>
      <div class="grid cols-2"><div class="field"><label>Where from</label><select id="postSrc">${POST_SOURCES.map((x) => `<option ${pdraft.source === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
      <div class="field" style="align-self:end"><label class="check" style="margin:0;min-height:38px"><input type="checkbox" id="postMulti" ${pdraft.multi ? "checked" : ""}>Several posts, separated by a line with ---</label></div></div>
      <div class="field"><label>Text</label><textarea id="postText" class="tall">${esc(pdraft.text)}</textarea></div>
      <div class="row"><button class="btn primary" id="postAdd">Add to my writing</button><span class="small muted">${p.posts.length} saved · ${totalWords.toLocaleString()} words${totalWords < 600 ? " (about 1,000+ words gives the best read)" : ""}</span></div>
      ${p.posts.length ? `<div id="postList" style="margin-top:12px">${p.posts.map((x) => `<details class="card" style="margin-top:8px;background:var(--surface-2)"><summary class="row" style="cursor:pointer;flex-wrap:nowrap"><span class="badge">${esc(x.source || "post")}</span><span class="grow small" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(x.text.replace(/\s+/g, " ").slice(0, 110))}</span><span class="small muted">${wordCount(x.text)}w</span></summary>
        <p class="small" style="white-space:pre-wrap">${esc(x.text)}</p><div class="row end"><button class="btn small ghost danger" data-post-del="${esc(x.id)}">Delete</button></div></details>`).join("")}</div>` : ""}
    </div>
    <div class="card"><div class="card-head"><h2>My voice and values</h2><span class="spacer"></span><button class="btn small primary" id="voiceRun" ${p.posts.length || p.voiceSamples ? "" : "disabled"}><span class="ai-dot"></span>${g ? "Re-analyze" : "Analyze my writing"}</button></div>
      ${slotHTML("voice")}
      ${g ? `<p class="small muted">${g.updatedAt ? `Updated ${esc(fmtDate(g.updatedAt))}. ` : ""}${esc(g.confidence || "")} Edit anything that doesn't sound like you; every draft follows this.</p>
        <div class="field"><label>Summary</label><textarea data-vg="summary" style="min-height:90px">${esc(g.summary)}</textarea></div>
        ${VOICE_LISTS.map(([k, label]) => `<div class="field"><label>${label} <span class="hint">one per line</span></label><textarea data-vg="${k}" data-kind="lines" style="min-height:70px">${esc((g[k] || []).join("\n"))}</textarea></div>`).join("")}`
        : `<p class="small muted">Add some posts, then analyze. The result is a guide you can edit. It also uses the voice samples on your Profile page.</p>`}
    </div>
  </div></div>`;

  bindJobPicker(main);
  bindResumePicker(main);
  answers.bind(main);
  const flush = () => save("profile");
  main.addEventListener("input", (e) => {
    const el = e.target;
    if (el.id === "intTitle") idraft.title = el.value;
    if (el.id === "intNotes") idraft.notes = el.value;
    if (el.id === "intTags") idraft.tags = el.value;
    if (el.id === "postText") pdraft.text = el.value;
    const card = el.closest("[data-int]");
    if (card && el.dataset.ik) {
      const it = p.interests.find((x) => x.id === card.dataset.int);
      if (it) { it[el.dataset.ik] = el.dataset.ik === "tags" ? el.value.split(",").map((x) => x.trim()).filter(Boolean) : el.value; flush(); }
    }
    if (el.dataset.vg) { p.voiceGuide[el.dataset.vg] = el.dataset.kind === "lines" ? lines(el.value) : el.value; flush(); }
  });
  main.addEventListener("change", (e) => {
    const el = e.target;
    if (el.id === "postSrc") pdraft.source = el.value;
    if (el.id === "postMulti") pdraft.multi = el.checked;
    if (el.dataset.isel) {
      const all = p.interests.map((x) => x.id);
      const cur = new Set(S.ui.intSel == null ? all : S.ui.intSel);
      el.checked ? cur.add(el.dataset.isel) : cur.delete(el.dataset.isel);
      S.ui.intSel = all.every((id) => cur.has(id)) ? null : [...cur];
    }
  });
  main.addEventListener("click", (e) => {
    const t = e.target;
    if (t.id === "intAdd") {
      if (!idraft.title.trim()) return toast("Give it a short name first.", "bad");
      p.interests.unshift({ id: uid(), title: idraft.title.trim(), notes: idraft.notes.trim(), tags: idraft.tags.split(",").map((x) => x.trim()).filter(Boolean), createdAt: new Date().toISOString() });
      S.ui.intDraft = { title: "", notes: "", tags: "" };
      save("profile"); rerender();
    }
    const di = t.closest("[data-int-del]");
    if (di && confirm("Delete this interest?")) { p.interests = p.interests.filter((x) => x.id !== di.dataset.intDel); if (S.ui.intSel) S.ui.intSel = S.ui.intSel.filter((id) => id !== di.dataset.intDel); save("profile"); rerender(); }
    if (t.id === "postAdd") {
      const parts = pdraft.multi ? pdraft.text.split(/\n\s*-{3,}\s*\n/) : [pdraft.text];
      const fresh = parts.map((x) => x.trim()).filter((x) => x.length > 15);
      if (!fresh.length) return toast("Paste some text first (at least a sentence).", "bad");
      for (const text of fresh.reverse()) p.posts.unshift({ id: uid(), source: pdraft.source, text: text.slice(0, 8000), createdAt: new Date().toISOString() });
      S.ui.postDraft = { source: pdraft.source, text: "", multi: pdraft.multi };
      save("profile"); toast(`Added ${fresh.length} post${fresh.length > 1 ? "s" : ""}`); rerender();
    }
    const dp = t.closest("[data-post-del]");
    if (dp && confirm("Delete this post?")) { p.posts = p.posts.filter((x) => x.id !== dp.dataset.postDel); save("profile"); rerender(); }
    if (t.closest("#voiceRun")) {
      save("profile", true).then(() => runAI("voice", "voiceProfile", { posts: p.posts.length ? p.posts : [{ source: "Writing sample", text: p.voiceSamples }] }, {
        label: "Reading how you write…", expect: 40,
        onDone: (r) => { p.voiceGuide = { ...r.data, updatedAt: new Date().toISOString() }; save("profile"); if (currentRoute().id === "interests") rerender(); },
      }));
    }
    if (t.closest("#angRun")) {
      if (!hasJob()) return toast("Paste the job description first.", "bad");
      const use = p.interests.filter((i) => S.ui.intSel == null || S.ui.intSel.includes(i.id));
      save("profile", true).then(() => runAI("angles", "interestAngles", { resume: resumeForAI(pickedResume()), job: jobForAI(), interests: use }, { label: "Finding the honest connections and ways in…", expect: 60 }));
    }
  });
});

slots.voice = {
  render: (r) => `<div class="notice good small" style="margin:8px 0"><div class="grow"><b>Voice guide updated.</b> ${esc(r.data.confidence || "")}</div></div>`,
};

slots.angles = {
  render: (r) => {
    const d = r.data;
    const rel = (x) => `<span class="badge ${x === "strong" ? "good" : x === "moderate" ? "info" : "warn"}">${esc(x)}</span>`;
    return `<hr><p>${esc(d.summary)}</p>
    ${d.connections.length ? `<h4>Your interests, converted</h4>${d.connections.map((c, i) => `<div class="card" style="margin-top:8px;background:var(--surface-2)">
      <div class="row">${rel(c.relevance)}<b class="grow">${esc(c.interest)}</b></div>
      <p class="small">${esc(c.bridge)}</p>
      <div class="small muted">Resume / portfolio line</div><p contenteditable="true">${esc(c.resumeLine)}</p>
      <div class="small muted">Cover letter hook</div><p contenteditable="true">${esc(c.coverHook)}</p>
      <div class="small muted">Interview talking point</div><p class="small">${esc(c.talkingPoint)}</p>
      <div class="row"><button class="btn small" data-ang-hook="${i}">Use as cover letter hook</button><button class="btn small" data-ang-fact="${i}">Add line to tailoring facts</button><button class="btn small ghost" data-copy="${esc(c.resumeLine)}">Copy line</button></div></div>`).join("")}` : ""}
    ${d.unconventional.length ? `<h4 style="margin-top:16px">Unconventional ways to apply</h4>${d.unconventional.map((u, i) => `<div class="card" style="margin-top:8px;background:var(--surface-2)">
      <div class="row"><b class="grow">${esc(u.idea)}</b><span class="badge">${esc(u.format)}</span><span class="badge info">${esc(u.effort)}</span></div>
      <p class="small"><b>Make:</b> ${esc(u.whatToMake)}</p><p class="small"><b>Why it works:</b> ${esc(u.whyItWorks)}</p><p class="small"><b>First step:</b> ${esc(u.firstStep)}</p>
      <div class="row"><button class="btn small" data-ang-pitch="${i}">Write the pitch message</button></div></div>`).join("")}` : ""}
    ${d.openers.length ? `<h4 style="margin-top:16px">Opening lines in your voice</h4><ul class="list">${d.openers.map((o) => `<li class="row"><span class="grow" contenteditable="true">${esc(o)}</span><button class="btn small ghost" data-copy="${esc(o)}">Copy</button></li>`).join("")}</ul>` : ""}
    ${d.skipped.length ? `<h4 style="margin-top:16px">Left out (no honest connection)</h4>${list(d.skipped.map((s) => `${s.interest}: ${s.reason}`))}` : ""}`;
  },
  bind: (el, r) => {
    const d = r.data;
    const toCover = (hook, format) => { const o = S.ui.coverOpts ||= COVER_DEFAULTS(); o.hook = hook; if (format) o.format = format; go("cover"); };
    el.addEventListener("click", (e) => {
      const h = e.target.closest("[data-ang-hook]"), f = e.target.closest("[data-ang-fact]"), pi = e.target.closest("[data-ang-pitch]");
      if (h) toCover(d.connections[+h.dataset.angHook].coverHook);
      if (pi) { const u = d.unconventional[+pi.dataset.angPitch]; toCover(`${u.idea}. ${u.whatToMake}`, "pitch"); }
      if (f) {
        const t = S.ui.tailorOpts ||= { intensity: "balanced", keepLength: true, facts: "", notes: "" };
        t.facts = `${t.facts ? `${t.facts}\n` : ""}${d.connections[+f.dataset.angFact].resumeLine}`;
        toast("Added to Extra facts in Resumes → Tailor to a job. Replace any [brackets] with real numbers first.");
      }
    });
  },
};

const RES_TABS = [["my", "My resumes"], ["tailor", "Tailor to a job"], ["ats", "ATS check"]];
function openResumes(tab) {
  S.ui.resTab = tab;
  if (location.hash === "#/resumes") rerender(); else location.hash = "#/resumes";
}
view("resumes", "Resumes", (main, params) => {
  if (params.get("tab")) { S.ui.resTab = params.get("tab"); history.replaceState(null, "", "#/resumes"); }
  const items = S.resumes.items;
  const tab = S.resumes.items.length && RES_TABS.some(([id]) => id === S.ui.resTab) ? S.ui.resTab : "my";
  const head = `${pageHead("Resumes", "Keep several versions, tailor one to a job and check how it reads. Uploads stay on this computer.")}
  <div class="tabs" role="tablist">${RES_TABS.map(([id, label]) => `<button type="button" role="tab" aria-selected="${id === tab}" data-restab="${id}">${label}</button>`).join("")}</div>`;
  const bindTabs = () => $$("[data-restab]", main).forEach((b) => b.addEventListener("click", () => openResumes(b.dataset.restab)));
  if (tab !== "my") {
    main.innerHTML = `${head}<div id="resBody"></div>`;
    bindTabs();
    (tab === "tailor" ? tailorTab : atsTab)(main, $("#resBody"));
    return;
  }
  S.ui.resumeSel = resumeById(S.ui.resumeSel)?.id || S.resumes.activeId || items[0]?.id;
  const sel = resumeById(S.ui.resumeSel);
  const picked = (S.ui.resPicked ||= new Set());
  for (const id of [...picked]) if (!resumeById(id)) picked.delete(id);
  main.innerHTML = `${head}
  <div class="split">
    <div class="stack">
      <div class="card"><h2>Add a resume</h2>
        <div class="dropzone" id="drop" tabindex="0" role="button" aria-label="Upload a resume file"><b>Drop a PDF, DOCX or TXT</b><br><span class="small">or click to choose</span></div>
        <input type="file" id="file" accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" hidden>
        <details style="margin-top:12px"><summary class="small" style="cursor:pointer">Paste text instead</summary>
          <div class="field" style="margin-top:8px"><label>Name</label><input type="text" id="pasteName" placeholder="${esc(fh("resumeName"))}"></div>
          <div class="field"><textarea id="pasteText" class="tall" placeholder="Paste your resume text…"></textarea></div>
          <button class="btn" id="pasteSave">Save pasted resume</button>
        </details>
      </div>
      <div class="card"><h2>Versions</h2>
        ${items.length ? `<div class="pick-bar"><label class="check"><input type="checkbox" id="resPickAll" ${picked.size === items.length ? "checked" : ""}>Select all</label><span class="grow"></span>${picked.size ? `<button class="btn small danger" id="resTrashPicked">Move ${picked.size} to trash</button>` : ""}</div>
        <ul class="list">${items.map((r) => `<li><div class="ver-row"><input type="checkbox" data-rpick="${esc(r.id)}" ${picked.has(r.id) ? "checked" : ""} aria-label="Select ${esc(r.name)}">
          <button class="btn ghost small grow ver-name" data-open="${esc(r.id)}"><b>${esc(r.name)}</b></button>
          ${r.id === sel?.id ? '<span class="badge accent">open</span>' : ""}</div>
          <div class="small muted ver-meta">${fmtDate(r.createdAt)} · ${esc(r.source === "tailored" ? `tailored${r.job?.company ? ` for ${r.job.company}` : ""}` : r.meta?.type?.toUpperCase() || "pasted")}${r.structured ? " · structured" : ""}${r.id === S.resumes.activeId ? " · <b>active</b>" : ""}</div></li>`).join("")}</ul>` : `<p class="muted">No resumes yet.</p>`}
      </div>
      ${S.resumes.trash.length ? `<details class="card trash" ${S.ui.trashOpen ? "open" : ""}><summary><b>Trash (${S.resumes.trash.length})</b></summary>
        <ul class="list">${S.resumes.trash.map((r) => `<li><div class="ver-row"><span class="grow"><b>${esc(r.name)}</b><span class="small muted block">Deleted ${fmtDate(r.deletedAt)}</span></span>
          <button class="btn small" data-restore-res="${esc(r.id)}">Restore</button><button class="btn small ghost danger" data-purge="${esc(r.id)}">Delete forever</button></div></li>`).join("")}</ul>
        <div class="row end" style="margin-top:10px"><button class="btn small ghost danger" id="emptyTrash">Empty trash</button></div></details>` : ""}
    </div>
    <div class="stack">${sel ? resumeDetailHTML(sel) : `<div class="card empty">Add a resume to see it here.</div>`}</div>
  </div>`;

  bindTabs();
  const drop = $("#drop"), file = $("#file");
  drop.addEventListener("click", () => file.click());
  drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); file.click(); } });
  file.addEventListener("change", () => file.files[0] && addResumeFromFile(file.files[0]));
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("drag"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("drag"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("drag"); const f = e.dataTransfer.files[0]; if (f) addResumeFromFile(f); });
  $("#pasteSave").addEventListener("click", async () => {
    const text = $("#pasteText").value.trim();
    if (text.length < 50) return toast("Paste the full resume text first.", "bad");
    const item = { id: uid(), name: $("#pasteName").value.trim() || "Pasted resume", createdAt: new Date().toISOString(), text, meta: { type: "txt", hasTables: false, hasImages: false, multiColumn: false, pages: null, textLength: text.length }, structured: null, source: "paste" };
    items.unshift(item);
    if (!S.resumes.activeId) S.resumes.activeId = item.id;
    S.ui.resumeSel = item.id;
    await save("resumes", true);
    rerender();
    if (S.status.aiReady) structureResume(item);
  });
  main.addEventListener("change", (e) => {
    if (e.target.id === "resPickAll") { if (e.target.checked) items.forEach((r) => picked.add(r.id)); else picked.clear(); rerender(); }
    const id = e.target.dataset.rpick;
    if (id) { if (e.target.checked) picked.add(id); else picked.delete(id); rerender(); }
  });
  $(".trash", main)?.addEventListener("toggle", (e) => { S.ui.trashOpen = e.target.open; });
  main.addEventListener("click", (e) => {
    if (e.target.closest("#resTrashPicked")) {
      const names = items.filter((r) => picked.has(r.id)).map((r) => `• ${r.name}`);
      if (confirm(`Move these to the trash? You can restore them later.\n\n${names.join("\n")}`)) trashResumes([...picked]);
      return;
    }
    const back = e.target.closest("[data-restore-res]");
    if (back) return restoreResume(back.dataset.restoreRes);
    const purge = e.target.closest("[data-purge]");
    if (purge) {
      const r = S.resumes.trash.find((x) => x.id === purge.dataset.purge);
      if (r && confirm(`Permanently delete “${r.name}”? This can't be undone.`)) purgeResumes([r.id]);
      return;
    }
    if (e.target.closest("#emptyTrash")) {
      if (confirm(`Permanently delete everything in the trash (${S.resumes.trash.length})? This can't be undone.`)) purgeResumes(S.resumes.trash.map((r) => r.id));
      return;
    }
    const o = e.target.closest("[data-open]");
    if (o) { S.ui.resumeSel = o.dataset.open; S.ui.resumeTab = null; rerender(); }
  });
  if (sel) bindResumeDetail(main, sel);
});

// Deleting moves a resume to the trash; only "Delete forever" removes it and its uploaded file.
function trashResumes(ids) {
  const gone = S.resumes.items.filter((r) => ids.includes(r.id));
  S.resumes.trash.unshift(...gone.map((r) => ({ ...r, deletedAt: new Date().toISOString() })));
  S.resumes.items = S.resumes.items.filter((r) => !ids.includes(r.id));
  if (ids.includes(S.resumes.activeId)) S.resumes.activeId = S.resumes.items[0]?.id || null;
  if (ids.includes(S.ui.resumeSel)) S.ui.resumeSel = null;
  S.ui.resPicked?.clear();
  save("resumes");
  toast(`Moved ${gone.length > 1 ? `${gone.length} resumes` : `“${gone[0]?.name}”`} to the trash`);
  rerender();
}
function restoreResume(id) {
  const r = S.resumes.trash.find((x) => x.id === id);
  if (!r) return;
  delete r.deletedAt;
  S.resumes.trash = S.resumes.trash.filter((x) => x !== r);
  S.resumes.items.unshift(r);
  S.resumes.activeId ||= r.id;
  S.ui.resumeSel = r.id;
  save("resumes");
  toast(`Restored “${r.name}”`);
  rerender();
}
function purgeResumes(ids) {
  const gone = S.resumes.trash.filter((r) => ids.includes(r.id));
  S.resumes.trash = S.resumes.trash.filter((r) => !ids.includes(r.id));
  const kept = [...S.resumes.items, ...S.resumes.trash];
  for (const f of new Set(gone.map((r) => r.fileId).filter(Boolean))) if (!kept.some((r) => r.fileId === f)) api("DELETE", `/api/resume-file/${f}`).catch(() => {});
  save("resumes");
  rerender();
}
function resumeDetailHTML(r) {
  const pdfFile = r.fileId && r.meta?.type === "pdf" ? r.fileId : "";
  const tab = S.ui.resumeTab || (r.structured || pdfFile ? "preview" : "text");
  const m = r.meta || {};
  const warn = [m.hasTables && "tables", m.hasImages && "images", m.multiColumn && "multiple columns"].filter(Boolean);
  return `<div class="card"><div class="card-head res-head"><input type="text" id="resName" value="${esc(r.name)}" aria-label="Version name" style="font-weight:700;max-width:360px"><span class="spacer"></span>
      ${r.id === S.resumes.activeId ? '<span class="badge good" title="Used by job search, cover letters and tailoring">Active</span>' : '<button class="btn small" id="resActive">Set as active</button>'}<button class="btn small" id="resDup">Duplicate</button><button class="btn small ghost danger" id="resDel">Move to trash</button></div>
    <div class="row small muted" style="margin-bottom:10px">${m.type ? `<span class="badge">${esc(m.type.toUpperCase())}</span>` : ""}${m.pages ? `<span>${m.pages} page${m.pages > 1 ? "s" : ""}</span>` : ""}<span>${(r.text || "").split(/\s+/).filter(Boolean).length} words</span>
      ${warn.length ? `<span class="badge warn">has ${warn.join(", ")}</span>` : ""}<button class="btn small primary" id="resTailor">Tailor to a job</button><a href="#/resumes?tab=ats" class="small">ATS check →</a>${r.fileId ? `<a href="/api/resume-file/${r.fileId}" target="_blank" class="small">Open original file</a>` : ""}</div>
    ${(m.warnings || []).map((w) => `<div class="notice warn small" style="margin-bottom:8px">${esc(w)}</div>`).join("")}
    ${!r.structured ? `<div class="notice info" style="margin-bottom:10px"><div class="grow">To use templates, the format lock and tailoring, ${aiName()} reads this resume into sections (wording copied exactly, nothing improved).</div><button class="btn small primary" id="resStructure"><span class="ai-dot"></span>Structure it</button></div>${slotHTML("structure")}` : ""}
    <div class="tabs" role="tablist">${[["preview", "Preview & export", !!(r.structured || pdfFile)], ["edit", "Edit", true], ["text", "Plain text", true]].filter((x) => x[2]).map(([k, l]) => `<button role="tab" aria-selected="${k === tab}" data-rtab="${k}">${l}</button>`).join("")}</div>
    <div id="resTab">
      ${tab === "preview" && r.structured ? `${r.structured.format ? `<p class="small muted">Detected format: ${esc(r.structured.format.headingCase)} headings · bullet “${esc(r.structured.format.bulletChar)}” · ${esc(r.structured.format.dateStyle)} · ${esc(r.structured.format.itemLayout)}${r.structured.format.page ? "" : " · page layout not measured"} <button class="btn small ghost" id="resRestructure" title="Re-check line breaks, separators and date placement against your original, without using AI">Fix formatting</button></p>${slotHTML("structure")}` : ""}${resumeExportBar("res", pdfFile)}` : ""}
      ${tab === "preview" && !r.structured && pdfFile ? `<iframe class="file-preview" title="Your uploaded resume" src="/api/resume-file/${pdfFile}#view=FitH&navpanes=0"></iframe>` : ""}
      ${tab === "edit" ? (r.structured ? `<div id="resEditor">${structuredEditorHTML(r.structured)}</div><p class="small muted" style="margin-top:8px">Changes save automatically.</p>` : `<div class="field"><label>Resume text</label><textarea id="resText" class="xtall">${esc(r.text)}</textarea></div>`) : ""}
      ${tab === "text" ? `<div class="row" style="margin-bottom:8px"><button class="btn small" data-copy-from="#plainText">Copy</button><button class="btn small" id="dlTxt">Download .txt</button></div><textarea id="plainText" class="xtall mono" readonly>${esc(r.structured ? toText(r.structured) : r.text)}</textarea>` : ""}
    </div></div>`;
}

function bindResumeDetail(main, r) {
  $("#resTailor")?.addEventListener("click", () => { S.ui.resumeId = r.id; openResumes("tailor"); });
  $("#resName").addEventListener("input", (e) => { r.name = e.target.value; save("resumes"); });
  $("#resDel").addEventListener("click", () => trashResumes([r.id]));
  $("#resActive")?.addEventListener("click", () => { S.resumes.activeId = r.id; save("resumes"); toast("Active resume set"); rerender(); });
  $("#resDup").addEventListener("click", () => {
    const c = { ...clone(r), id: uid(), name: `${r.name} (copy)`, createdAt: new Date().toISOString() };
    S.resumes.items.unshift(c);
    S.ui.resumeSel = c.id;
    save("resumes");
    rerender();
  });
  $("#resStructure")?.addEventListener("click", () => structureResume(r));
  $("#resRestructure")?.addEventListener("click", async () => {
    try {
      const x = await api("POST", "/api/relayout", { structured: r.structured, text: r.text, layout: r.layout || null, links: r.meta?.links || [] });
      r.structured = x.structured;
      if (x.measured) r.layout = x.layout;
      save("resumes");
      toast(x.measured ? "Formatting re-applied from the original file" : "Formatting re-checked from the text. Re-upload the file for exact page size, margins and fonts.");
      rerender();
    } catch (e) { toast(e.message, "bad"); }
  });
  $$("[data-rtab]", main).forEach((b) => b.addEventListener("click", () => { S.ui.resumeTab = b.dataset.rtab; rerender(); }));
  // Older resumes, fixed once and without fuss: a LinkedIn / portfolio address hidden behind a word, and facts that
  // share a line in the original ("GPA | Relevant Courses") but were stored as two bullets.
  if (r.structured && !(S.ui.tidied ||= {})[r.id]) {
    S.ui.tidied[r.id] = true;
    const originalText = (r.source === "tailored" && S.resumes.items.find((x) => x.id === r.parentId)?.text) || r.text;
    api("POST", "/api/relayout", { structured: r.structured, text: r.text, originalText, layout: r.layout || null, links: r.meta?.links || [] }).then((x) => {
      let changed = false;
      if (r.meta?.links?.length && JSON.stringify(x.structured.contact?.links) !== JSON.stringify(r.structured.contact?.links)) { r.structured.contact.links = x.structured.contact.links; changed = true; }
      x.joined.sections.forEach((sec, i) => (sec.items || []).forEach((it, j) => {
        const mine = r.structured.sections[i]?.items?.[j];
        if (!mine || (JSON.stringify([mine.bullets, mine.details]) === JSON.stringify([it.bullets, it.details]))) return;
        Object.assign(mine, { bullets: it.bullets, details: it.details });
        changed = true;
      }));
      if (changed) { save("resumes"); if (currentRoute().id === "resumes") rerender(); }
    }).catch(() => {});
  }
  if (r.structured) bindResumeExport(main, "res", () => r.structured, r.fileId && r.meta?.type === "pdf" ? r.fileId : "");
  const ed = $("#resEditor");
  if (ed) bindStructuredEditor(ed, r.structured, () => { if (r.source === "tailored") r.text = toText(r.structured); save("resumes"); }, rerender);
  $("#resText")?.addEventListener("input", (e) => { r.text = e.target.value; save("resumes"); });
  $("#dlTxt")?.addEventListener("click", () => download(`${fileSafe(r.name)}.txt`, r.structured ? toText(r.structured) : r.text));
}

// ================= ATS =================
async function atsFor(r, job = S.ui.job, extra = S.ui.extraKeywords || []) {
  return api("POST", "/api/ats", {
    resumeText: r.structured && r.source === "tailored" ? toText(r.structured) : r.text || toText(r.structured),
    jobText: job?.description || "", jobTitle: job?.title || "", fileMeta: r.meta || {}, extraKeywords: extra,
  });
}

function atsCompactHTML(rep) {
  const k = rep.keyword;
  return `<div class="row" style="align-items:flex-start;flex-wrap:nowrap">${scoreRing(rep.overall)}<div class="grow">
    <b>ATS score ${rep.overall}/100</b><div class="small muted">${k ? `Keyword match ${k.score}% · ` : ""}${rep.issues.filter((i) => i.severity === "high").length} high-priority issue(s)</div>
    ${k ? `<div class="chips" style="margin-top:8px">${(k.details || []).filter((d) => d.kind !== "phrase").sort((a, b) => a.found - b.found).slice(0, 14).map(termChip).join("")}</div><div class="small muted" style="margin-top:4px">Red = a tool or skill from the posting that isn't on your resume.</div>` : `<div class="small muted" style="margin-top:6px">Add a job description for keyword matching.</div>`}
    <a class="small" href="#/resumes?tab=ats">Full ATS report →</a></div></div>`;
}

const KIND_LABEL = { skill: "Tool / skill", keyword: "Key term (AI-picked)", phrase: "Wording from the posting" };
function termChip(d) {
  const tip = d.found ? `Found on your resume: “${d.quote}”${d.reworded ? " (worded differently)" : ""}` : `${KIND_LABEL[d.kind]}. The posting mentions it ${d.mentions || 1} time${d.mentions === 1 ? "" : "s"}; it isn't on your resume.`;
  return `<span class="chip ${d.found ? "good" : "bad"}" title="${esc(tip)}">${esc(d.term)}${d.mentions > 1 ? `<span class="n">×${d.mentions}</span>` : ""}</span>`;
}

function keywordCardHTML(k) {
  const det = k.details || [...k.matched.map((term) => ({ term, kind: "phrase", found: true })), ...k.missing.map((term) => ({ term, kind: "phrase", found: false }))];
  const by = (kinds, found) => det.filter((d) => kinds.includes(d.kind) && d.found === found).sort((a, b) => (b.mentions || 0) - (a.mentions || 0));
  const hard = ["skill", "keyword"];
  const missHard = by(hard, false), haveHard = by(hard, true), missWords = by(["phrase"], false), haveWords = by(["phrase"], true);
  const chips = (arr, none) => (arr.length ? `<div class="chips">${arr.map(termChip).join("")}</div>` : `<p class="muted small" style="margin:0">${none}</p>`);
  return `<div class="card" style="margin-top:14px"><h2>How your resume matches this job</h2>
    <p class="small muted" style="margin-top:0">Applicant tracking systems and recruiters search for the exact words a posting uses. <span class="chip good">Green</span> = found on your resume. <span class="chip bad">Red</span> = not found. <span class="n-demo">×3</span> = how many times the posting uses it. Hover a chip for details. “Not found” only means that wording is missing, not that you lack the skill.</p>
    <div class="stack">
      <div><h4>Tools & skills the job asks for</h4>
        <p class="small" style="margin:0 0 6px"><b>Not on your resume (${missHard.length})</b> <span class="muted">· these matter most. Add the ones that are true for you.</span></p>${chips(missHard, "Nothing missing. Every tool and skill the posting lists is on your resume.")}
        <p class="small" style="margin:12px 0 6px"><b>Already on your resume (${haveHard.length})</b></p>${chips(haveHard, "None found.")}</div>
      <div><h4>Other wording from the posting</h4>
        <p class="small" style="margin:0 0 6px"><b>Not on your resume (${missWords.length})</b> <span class="muted">· phrases the posting repeats. Lower priority; use them only where natural.</span></p>${chips(missWords, "Nothing missing.")}
        <p class="small" style="margin:12px 0 6px"><b>Already on your resume (${haveWords.length})</b></p>${chips(haveWords, "None found.")}</div>
    </div>
    ${k.reworded?.length ? `<p class="small" style="margin-top:12px"><b>Counted, but worded differently on your resume:</b> ${k.reworded.map((x) => `${esc(x)} <span class="muted">(“${esc(k.evidence[x]?.quote || "")}”)</span>`).join(" · ")}. Matching the posting's wording helps literal keyword searches.</p>` : ""}
    <p class="small" style="margin-top:10px">${k.requiredYears ? `Job asks for <b>${k.requiredYears}+ years</b>; your dates span about <b>${k.estimatedYears ?? "?"}</b>. ` : ""}${k.titleMatch ? "The job title appears on your resume." : k.titleEvidence?.level === "partial" ? `Your resume shows “${esc(k.titleEvidence.phrase)}” but not the full job title.` : k.titleMatch === false ? "The job title isn't on your resume." : ""}</p></div>`;
}

const linkBadge = (ok, how) => (!ok ? '<span class="badge bad">missing</span>' : how === "hyperlink" ? '<span class="badge good" title="The address is read from the link behind the word">found (hyperlink)</span>' : how === "word" ? '<span class="badge warn" title="The word is there but its address couldn\'t be read in this copy. Re-upload the original file.">word only</span>' : '<span class="badge good">yes</span>');

function atsReportHTML(rep) {
  const k = rep.keyword;
  const part = (l, v) => `<div>${esc(l)}</div><div class="row" style="flex-wrap:nowrap"><div class="meter grow"><span style="width:${v}%;background:${v >= 75 ? "var(--good)" : v >= 50 ? "var(--accent)" : "var(--warn)"}"></span></div><b style="width:2.5em;text-align:right">${v}</b></div>`;
  const yes = (b) => (b ? '<span class="badge good">yes</span>' : '<span class="badge bad">missing</span>');
  return `<div class="grid cols-2">
    <div class="card"><div class="row" style="flex-wrap:nowrap">${scoreRing(rep.overall)}<div><h2 style="margin:0">ATS score</h2><p class="small muted" style="margin:0">${k ? "Half format/content, half keyword match with this job." : "Format and content only. Add a job for keyword matching."}</p></div></div>
      <div class="kv" style="margin-top:14px">${part("Parsing", rep.parts.parsing)}${part("Sections", rep.parts.sections)}${part("Contact", rep.parts.contact)}${part("Writing", rep.parts.writing)}${k ? part("Keywords", k.score) : ""}</div></div>
    <div class="card"><h2>Contact & sections</h2><div class="kv">
      <div>Email</div><div>${yes(rep.contact.email)}</div><div>Phone</div><div>${yes(rep.contact.phone)}</div><div>Portfolio / reel</div><div>${linkBadge(rep.contact.portfolio, rep.contact.portfolioHow)}</div><div>LinkedIn</div><div>${linkBadge(rep.contact.linkedin, rep.contact.linkedinHow)}</div>
      ${Object.entries(rep.headings).map(([h, v]) => `<div>“${h[0].toUpperCase() + h.slice(1)}” heading</div><div>${yes(v)}</div>`).join("")}</div>
      <p class="small muted" style="margin-top:10px">${rep.stats.words} words · ${rep.stats.bullets} bullets · ${rep.stats.quantified} with numbers · ${rep.stats.actionStart} start with an action verb</p></div>
  </div>
  ${k ? keywordCardHTML(k) : ""}
  <div class="card" style="margin-top:14px"><h2>Issues to fix (${rep.issues.length})</h2>
    ${rep.issues.length ? `<ul class="list">${rep.issues.map((i) => `<li class="issue">${sevBadge(i.severity)}<div><b>${esc(i.area)}:</b> ${esc(i.message)}</div><div class="fix">${esc(i.fix)}</div></li>`).join("")}</ul>` : `<p class="muted">No issues found.</p>`}</div>
  <div class="grid cols-2" style="margin-top:14px">
    <div class="card"><h2>Skills found</h2><div class="chips">${rep.stats.skillsFound.map((x) => `<span class="chip">${esc(x)}</span>`).join("") || '<span class="muted small">None recognized</span>'}</div>
      ${rep.aiTells?.length ? `<h4 style="margin-top:14px">Generic / AI-sounding phrases</h4><div class="chips">${rep.aiTells.map((x) => `<span class="chip bad">${esc(x)}</span>`).join("")}</div>` : ""}</div>
    <div class="card"><h2>ATS tips</h2>${list(rep.tips)}</div>
  </div>`;
}

function atsTab(main, box) {
  const r = pickedResume();
  box.innerHTML = `<p class="muted tab-intro">How applicant tracking systems will read your resume: parsing risks, headings, contact links, keywords, and writing. Instant and free; no AI needed.</p>
  <div class="split">
    <div class="stack">
      <div class="card"><h2>Resume</h2>${resumePickerHTML()}
        <div class="field"><label>Or check a file without saving it</label><input type="file" id="atsFile" accept=".pdf,.docx,.txt"></div>
        ${S.ui.atsFile ? `<div class="notice info small"><div class="grow">Checking file <b>${esc(S.ui.atsFile.meta.name)}</b></div><button class="btn small ghost" id="atsFileClear">Use saved resume</button></div>` : ""}
      </div>
      <div class="card"><h2>Job <span class="hint">optional</span></h2>${jobPickerHTML("ats", { compact: true })}
        <div class="row"><button class="btn primary" id="atsRun">Run check</button><button class="btn" id="atsExtract"><span class="ai-dot"></span>Sharpen keywords with AI</button></div>
        ${S.ui.extraKeywords?.length ? `<p class="small muted" style="margin-top:8px">Using ${S.ui.extraKeywords.length} AI-extracted keywords. <a href="#" id="clearExtra">Clear</a></p>` : ""}
        ${slotHTML("extract")}
      </div>
    </div>
    <div id="atsOut">${r || S.ui.atsFile ? '<div class="loading"><div class="spinner"></div>Checking…</div>' : '<div class="card empty">Add a resume first.</div>'}</div>
  </div>`;
  const run = async () => {
    const res = S.ui.atsFile ? { text: S.ui.atsFile.text, meta: S.ui.atsFile.meta } : pickedResume();
    if (!res) return;
    try {
      const rep = await atsFor(res);
      $("#atsOut").innerHTML = atsReportHTML(rep);
    } catch (e) {
      $("#atsOut").innerHTML = errorHTML(e);
    }
  };
  bindResumePicker(main, () => { S.ui.atsFile = null; run(); });
  bindJobPicker(main, debounce(run, 600));
  $("#atsRun").addEventListener("click", run);
  $("#atsFile").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const parsed = await api("POST", "/api/parse", { name: f.name, mime: f.type, data: await readFileAsBase64(f) });
      S.ui.atsFile = parsed;
      rerender();
    } catch (err) { toast(err.message, "bad"); }
  });
  $("#atsFileClear")?.addEventListener("click", () => { S.ui.atsFile = null; rerender(); });
  $("#clearExtra")?.addEventListener("click", (e) => { e.preventDefault(); S.ui.extraKeywords = []; rerender(); });
  $("#atsExtract").addEventListener("click", () => {
    if (!hasJob()) return toast("Paste a job description first.", "bad");
    runAI("extract", "extractJob", { jobText: jobForAI() }, {
      label: "Pulling the exact keywords from the posting…", expect: 30,
      onDone: (x) => { S.ui.extraKeywords = [...new Set([...(x.data.keywords || []), ...(x.data.tools || [])])]; S.ui.jobInfo = x.data; if (currentRoute().id === "resumes" && S.ui.resTab === "ats") rerender(); },
    });
  });
  run();
}
slots.extract = { render: (r) => `<div class="small muted" style="margin-top:8px">${esc(r.data.summary || "")} ${r.data.employmentType ? `· ${esc(r.data.employmentType)}` : ""} ${r.data.workplace ? `· ${esc(r.data.workplace)}` : ""}</div>` };

// ================= Evaluate & Tailor =================
function tailorTab(main, box) {
  const t = S.ui.tailorOpts ||= { intensity: "balanced", keepLength: true, facts: "", notes: "" };
  box.innerHTML = `<p class="muted tab-intro">Pick or paste a job, then press <b>Tailor resume</b>. ${esc(AiName())} rewrites your resume for that job and keeps its format; you approve each change.</p>
  <div class="split tailor-split">
    <div class="card"><h2>1. The job</h2>${jobPickerHTML("ev")}
      <div class="row"><button class="btn" id="tPending" title="Keep this job in your tracker as something you haven't applied to yet">Save as pending</button><a class="small" href="#/tracker">Open tracker</a></div></div>
    <div class="stack">
      <div class="card"><h2>2. Your resume</h2>${resumePickerHTML()}<div id="evAts"></div>
        <div class="row" style="margin-top:12px"><button class="btn primary" id="tRun"><span class="ai-dot"></span>Tailor resume</button><button class="btn" id="evRun" title="Fit score, what a recruiter sees in 6 seconds, strengths, gaps and questions only you can answer"><span class="ai-dot"></span>Evaluate my fit</button></div>
        <p class="small muted" style="margin:8px 0 0">Titles, companies, dates and section order are locked to your original.</p></div>
      <details class="card tailor-opts" ${S.ui.tailorOptsOpen || t.facts || t.notes ? "open" : ""}><summary>Tailoring options</summary>
        <label style="margin-top:8px">Intensity</label><div class="seg" role="radiogroup">${[["light", "Light"], ["balanced", "Balanced"], ["bold", "Bold"]].map(([v, l]) => `<label><input type="radio" name="intensity" value="${v}" ${t.intensity === v ? "checked" : ""}>${l}</label>`).join("")}</div>
        <p class="small muted" style="margin-top:6px">Light: swap in exact keywords, reorder. Balanced: rewrite weak bullets. Bold: rebuild around this job (still truthful).</p>
        <label class="check"><input type="checkbox" id="keepLen" ${t.keepLength ? "checked" : ""}>Keep the same length</label>
        <div class="field" style="margin-top:8px"><label>Extra facts <span class="hint">true things not on your resume; answers to ${esc(aiName())}'s questions go here too</span></label><textarea id="tFacts" style="min-height:80px">${esc(t.facts)}</textarea></div>
        <div class="field"><label>Instructions <span class="hint">optional</span></label><input type="text" id="tNotes" value="${esc(t.notes)}" placeholder="Lead with UI animation work"></div></details>
    </div>
  </div>
  <div style="margin-top:14px">${slotHTML("structure")}${slotHTML("tailor")}</div>
  <div style="margin-top:14px">${slotHTML("evaluate")}</div>`;
  $(".tailor-opts", box).addEventListener("toggle", (e) => { S.ui.tailorOptsOpen = e.target.open; });

  const drawAts = async () => {
    const r = pickedResume();
    const box = $("#evAts");
    if (!r || !box) return;
    try { box.innerHTML = atsCompactHTML(await atsFor(r)); } catch (e) { box.innerHTML = errorHTML(e); }
  };
  bindJobPicker(main, debounce(drawAts, 600));
  bindResumePicker(main, drawAts);
  drawAts();
  $("#tPending").addEventListener("click", () => {
    const j = S.ui.job;
    if (!j.title.trim() || !j.company.trim()) return toast("Add the job title and company first.", "bad");
    const had = trackedFor(j);
    const t = trackJob(j, "saved", { resumeId: pickedResume()?.id || "" });
    if (!t.description && j.description) { t.description = j.description; save("tracker"); }
    toast(had ? `Already in your tracker (${STATUS_LABEL[t.status]})` : "Saved to your tracker as pending");
    renderNav();
  });
  $("#evRun").addEventListener("click", async () => {
    const r = pickedResume();
    if (!r) return toast("Add a resume first.", "bad");
    if (!hasJob()) return toast("Paste the job description first.", "bad");
    S.ui.evalAnswers = [];
    runAI("evaluate", "evaluate", { resume: resumeForAI(r), job: jobForAI() }, { label: "Reading the job like a hiring manager would, and checking every claim against your resume…", expect: 75 });
  });
  main.addEventListener("input", (e) => {
    if (e.target.id === "tFacts") t.facts = e.target.value;
    if (e.target.id === "tNotes") t.notes = e.target.value;
  });
  main.addEventListener("change", (e) => {
    if (e.target.name === "intensity") t.intensity = e.target.value;
    if (e.target.id === "keepLen") t.keepLength = e.target.checked;
  });
  $("#tRun").addEventListener("click", async () => {
    const r = pickedResume();
    if (!r) return toast("Add a resume first.", "bad");
    if (!hasJob()) return toast("Paste the job description first.", "bad");
    if (!S.status.aiReady) return runAI("tailor", "tailor", {});
    if (!r.structured) {
      await runAI("structure", "structureResume", { text: r.text, layout: r.layout || null }, { label: "Step 1 of 2: reading your resume's structure…", expect: 40, onDone: (x) => { r.structured = x.data; save("resumes"); } });
      if (!r.structured) return;
    }
    const answers = [t.facts, ...(S.ui.evalAnswers || []).filter((a) => a?.a?.trim()).map((a) => `Q: ${a.q}\nA: ${a.a}`)].filter(Boolean).join("\n\n");
    const job = clone(S.ui.job);
    const original = clone(r.structured);
    runAI("tailor", "tailor", { resume: resumeForAI(r), job: jobForAI(job), options: { intensity: t.intensity, keepLength: t.keepLength, answers, notes: t.notes } }, {
      label: `${r.structured ? "" : "Step 2 of 2: "}Tailoring “${r.name}” to ${job.title || "this job"}… (this is the longest step)`, expect: 90,
      onDone: (x) => { S.ui.tailorBase = { resumeId: r.id, resumeName: r.name, original, job }; S.ui.tailorChanges = computeChanges(original, x.data.resume, x.data.missingSkills); },
    });
  });
}

// What was actually searched for in the resume, so a "missing" claim can be checked at a glance.
function evidencePanel(v, d) {
  if (!v?.items) return "";
  const chip = (i) => `<span class="chip ${i.status === "direct" ? "good" : i.status === "implied" ? "info" : "bad"}" title="${esc(i.line ? `${i.via}: ${i.line}` : "Searched the whole resume; not found")}">${esc(i.skill)}${i.status === "implied" ? ` ← ${esc(i.via)}` : ""}</span>`;
  const fixes = [...(v.removed || []).map((r) => `Removed “${r.requirement}” as a gap: ${r.evidence}`), ...(v.downgraded || []).map((r) => `“${r.requirement}” is covered (${r.evidence}); reduced to a wording suggestion`)];
  return `<hr><h4>Evidence check <span class="hint">searched your resume text for every skill the posting names${v.coverage != null ? ` · ${v.coverage}% covered` : ""}</span></h4>
    ${v.items.length ? `<div class="chips">${v.items.map(chip).join("")}</div><p class="small muted" style="margin-top:6px">Green = named on your resume. Blue = covered by a tool you list. Red = not found anywhere. Hover a chip for the line it came from.</p>` : `<p class="small muted">The posting doesn't name specific tools or skills I can check.</p>`}
    ${fixes.length ? `<div class="notice good small" style="margin-top:8px"><div class="grow"><b>Corrected after checking:</b><ul class="plain">${fixes.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>${v.scoreAdjustment ? `<span class="muted">Fit score raised by ${v.scoreAdjustment} (from ${esc(d.verification_originalFit)}) to account for this.</span>` : ""}</div></div>` : ""}`;
}

slots.evaluate = {
  render: (r) => {
    const d = r.data;
    const vClass = /Strong|Good/.test(d.verdict) ? "good" : /Stretch/.test(d.verdict) ? "warn" : "bad";
    return `<div class="card"><div class="row" style="flex-wrap:nowrap;align-items:flex-start">${scoreRing(Math.round(d.fitScore))}<div class="grow">
      <div class="row"><span class="badge ${vClass}">${esc(d.verdict)}</span><span class="badge accent">${esc(d.recommendation)}</span></div>
      <p style="margin:8px 0 0;font-size:1.05rem" contenteditable="true">${esc(d.headline)}</p></div></div>
      ${evidencePanel(d.verification, d)}
      <hr><h4>What a recruiter sees in 6 seconds</h4><p contenteditable="true">${esc(d.recruiterSixSeconds)}</p>
      <div class="grid cols-2"><div><h4>Strengths</h4><ul class="list">${d.strengths.map((s) => `<li><b contenteditable="true">${esc(s.point)}</b><div class="small muted" contenteditable="true">${esc(s.evidence)}</div></li>`).join("")}</ul></div>
      <div><h4>Gaps</h4><ul class="list">${d.gaps.map((g) => `<li><div class="row">${sevBadge(g.severity)}<b class="grow">${esc(g.requirement)}</b></div><div class="small muted">${esc(g.status)}</div><div class="small" contenteditable="true">${esc(g.suggestion)}</div></li>`).join("") || '<li class="muted">No major gaps.</li>'}</ul></div></div>
      <hr><h4>Section by section</h4><ul class="list">${d.sectionFeedback.map((s) => `<li><b>${esc(s.section)}:</b> <span contenteditable="true">${esc(s.feedback)}</span></li>`).join("")}</ul>
      <hr><h4>Portfolio / reel</h4><p contenteditable="true">${esc(d.portfolioAdvice)}</p>
      ${d.questionsForYou?.length ? `<hr><h4>Questions only you can answer</h4><p class="small muted">Your answers are passed to tailoring as true facts. Skip any you'd rather not answer.</p>
        ${d.questionsForYou.map((q, i) => `<div class="field"><label class="q">${esc(q)}</label><textarea data-ans="${i}" style="min-height:56px">${esc(S.ui.evalAnswers?.[i]?.a || "")}</textarea></div>`).join("")}` : ""}
      <div class="row end"><button class="btn small" data-track="saved">Save as pending</button><button class="btn small" data-track="applied">I applied</button><button class="btn small" id="evSave">Save evaluation</button></div></div>`;
  },
  bind: (el, r) => {
    S.ui.evalAnswers ||= [];
    el.addEventListener("input", (e) => {
      const i = e.target.dataset.ans;
      if (i != null) S.ui.evalAnswers[i] = { q: r.data.questionsForYou[i], a: e.target.value };
    });
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-track]");
      if (!b) return;
      const j = S.ui.job;
      if (!j.title && !j.company) return toast("Add the job title and company first.", "bad");
      trackJob({ id: j.id || `manual:${uid()}`, title: j.title, company: j.company, url: j.url, location: j.location, type: j.type, salary: j.salary, description: j.description }, b.dataset.track, { resumeId: pickedResume()?.id || "" });
      toast(b.dataset.track === "applied" ? `Marked as applied. Follow-up reminder set for ${followUpDays()} days from now.` : "Added to tracker");
      renderNav();
    });
    $("#evSave", el)?.addEventListener("click", () => saveOrUpdateDoc("evaluation", `Evaluation: ${S.ui.job.title || "job"} @ ${S.ui.job.company || ""}`, { ...r.data, edited: el.innerText }));
  },
};

// --- Tailoring diff ---
function sim(a, b) {
  const A = new Set(String(a).toLowerCase().match(/[a-z0-9+#]+/g) || []), B = new Set(String(b).toLowerCase().match(/[a-z0-9+#]+/g) || []);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return n / (A.size + B.size - n);
}

function computeChanges(orig, tail, missingSkills = []) {
  const ch = [];
  const add = (c) => ch.push({ id: ch.length, accepted: null, edited: null, ...c }); // null = not decided yet
  if ((orig.contact?.headline || "") !== (tail.contact?.headline || "")) add({ kind: "field", field: "headline", label: "Headline", before: orig.contact?.headline || "", after: tail.contact?.headline || "" });
  (tail.sections || []).forEach((ts, i) => {
    const os = orig.sections?.[i] || { items: [] };
    if ((os.text || "") !== (ts.text || "")) add({ kind: "field", field: "text", i, label: `${ts.heading}`, before: os.text || "", after: ts.text || "" });
    const oi = os.items || [], ti = ts.items || [];
    if (oi.length !== ti.length) { add({ kind: "items", i, label: `${ts.heading} · whole section`, before: oi, after: ti }); return; }
    ti.forEach((it, j) => {
      const o = oi[j];
      const name = `${ts.heading} · ${it.title || it.organization || `item ${j + 1}`}`;
      if ((o.details || "") !== (it.details || "")) add({ kind: "field", field: "details", i, j, label: `${name} · details`, before: o.details || "", after: it.details || "" });
      const ob = o.bullets || [], tb = it.bullets || [];
      const used = new Set();
      tb.forEach((b, k) => {
        let best = -1, bs = 0;
        ob.forEach((x, m) => { if (used.has(m)) return; const s = x === b ? 2 : sim(x, b); if (s > bs) { bs = s; best = m; } });
        if (bs < 0.2) best = -1;
        if (best >= 0) used.add(best);
        const before = best >= 0 ? ob[best] : "";
        if (before !== b) add({ kind: "bullet", i, j, k, label: `${name} · ${before ? "bullet" : "new bullet"}`, before, after: b });
      });
      ob.forEach((x, m) => { if (!used.has(m)) add({ kind: "removed", i, j, label: `${name} · removed bullet`, before: x, after: "" }); });
    });
  });
  // Skills the posting asks for that the resume doesn't mention: offered one by one, never added unasked.
  if ((tail.sections || []).some((s) => s.kind === "skills")) for (const term of missingSkills) add({ kind: "skill", label: `Skills · add “${term}” (only if you really have it)`, before: "", after: term, accepted: false });
  return ch;
}

// Appends one skill to the end of the last skills line, using that line's own separator, so the layout stays put.
function addSkill(resume, term) {
  const s = [...(resume.sections || [])].reverse().find((x) => x.kind === "skills");
  if (!s || !term) return;
  const join = (line) => `${line.replace(/[\s.,;|]+$/, "")}${/ \| /.test(line) ? " | " : / · /.test(line) ? " · " : ", "}${term}`;
  const it = s.items?.at(-1);
  if (!it) s.text = s.text ? join(s.text) : term;
  else if (it.bullets?.length) it.bullets[it.bullets.length - 1] = join(it.bullets.at(-1));
  else if (it.details) it.details = join(it.details);
  else it.title = it.title ? join(it.title) : term;
}

function applyChanges(tail, changes) {
  const out = clone(tail);
  const val = (c) => (c.accepted !== false ? c.edited ?? c.after : c.before);
  for (const c of changes) {
    if (c.kind === "field") {
      if (c.field === "headline") out.contact.headline = val(c);
      else if (c.j == null) out.sections[c.i].text = val(c);
      else out.sections[c.i].items[c.j][c.field] = val(c);
    }
    if (c.kind === "items" && c.accepted === false) out.sections[c.i].items = clone(c.before);
  }
  out.sections.forEach((s, i) => (s.items || []).forEach((it, j) => {
    const bc = changes.filter((c) => c.kind === "bullet" && c.i === i && c.j === j);
    const rm = changes.filter((c) => c.kind === "removed" && c.i === i && c.j === j);
    if (!bc.length && !rm.length) return;
    const nb = [];
    (tail.sections[i].items[j].bullets || []).forEach((b, k) => {
      const c = bc.find((x) => x.k === k);
      const v = c ? val(c) : b;
      if (v && v.trim()) nb.push(v.trim());
    });
    rm.filter((c) => c.accepted === false).forEach((c) => nb.push(c.before));
    it.bullets = nb;
  }));
  for (const c of changes) if (c.kind === "skill" && c.accepted) addSkill(out, (c.edited ?? c.after).trim());
  return out;
}

const itemsText = (items) => (items || []).map((it) => [[it.title, it.organization, it.dates].filter(Boolean).join(" | "), ...(it.bullets || []).map((b) => `- ${b}`)].join("\n")).join("\n\n");

function changeHTML(c) {
  const st = c.accepted === false ? "rejected" : c.accepted ? "accepted" : "";
  let body;
  if (c.kind === "items") body = `<div class="grid cols-2"><div><h4>Before</h4><div class="out-block small">${esc(itemsText(c.before))}</div></div><div><h4>After</h4><div class="out-block small">${esc(itemsText(c.after))}</div></div></div>`;
  else if (c.kind === "removed") body = `<div class="text"><del>${esc(c.before)}</del></div>`;
  else body = `<div class="text">${c.before ? wordDiff(c.before, c.edited ?? c.after) : `<ins>${esc(c.edited ?? c.after)}</ins>`}</div>
    <details><summary class="small" style="cursor:pointer">Edit wording</summary><textarea data-edit="${c.id}" style="margin-top:6px">${esc(c.edited ?? c.after)}</textarea></details>`;
  const ph = placeholdersIn(c.edited ?? c.after);
  return `<div class="change ${st}" data-change="${c.id}"><div class="row"><span class="where grow">${esc(c.label)}</span>
    ${ph.length && c.accepted !== false ? `<span class="badge info" title="Replace with a real number before using">fill in ${ph.length}</span>` : ""}
    <div class="seg" role="radiogroup" aria-label="Accept or reject"><label><input type="radio" name="ch-${c.id}" value="1" ${c.accepted === true ? "checked" : ""}>${c.kind === "removed" ? "Remove" : c.kind === "skill" ? "Add" : "Accept"}</label><label><input type="radio" name="ch-${c.id}" value="0" ${c.accepted === false ? "checked" : ""}>${c.kind === "removed" ? "Keep" : c.kind === "skill" ? "Skip" : "Reject"}</label></div></div>${body}</div>`;
}

slots.tailor = {
  render: (r) => {
    const d = r.data, base = S.ui.tailorBase || {}, changes = S.ui.tailorChanges || [];
    const fr = r.formatReport || { restored: [], warnings: [] };
    const delta = r.ats ? r.ats.after - r.ats.before : 0;
    return `<div class="grid cols-2">
      <div class="card" style="background:var(--surface-2)"><h3>What changed</h3><p contenteditable="true">${esc(d.summaryOfChanges)}</p>
        ${r.ats ? `<p><b>ATS score:</b> ${r.ats.before} → ${r.ats.after} <span class="badge ${delta >= 0 ? "good" : "bad"}">${delta >= 0 ? "+" : ""}${delta}</span></p>` : ""}
        <h4>Keywords added</h4><div class="chips">${d.keywordsAdded.map((k) => `<span class="chip good">${esc(k)}</span>`).join("") || '<span class="small muted">None</span>'}</div>
        ${d.keywordsNotAdded.length ? `<h4 style="margin-top:10px">Not added (and why)</h4><ul class="plain small">${d.keywordsNotAdded.map((k) => `<li><b>${esc(k.keyword)}</b>: ${esc(k.reason)}</li>`).join("")}</ul>` : ""}</div>
      <div class="card" style="background:var(--surface-2)"><h3>Format lock</h3>
        ${fr.restored.length || fr.warnings.length ? "" : `<p class="small">Your format came back intact: same sections, titles, companies and dates.</p>`}
        ${fr.warnings.map((w) => `<div class="notice warn small" style="margin-bottom:6px">${esc(w)}</div>`).join("")}
        ${fr.restored.length ? `<details><summary class="small" style="cursor:pointer">${fr.restored.length} thing(s) restored to your original</summary><ul class="plain small">${fr.restored.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></details>` : ""}
        ${d.placeholdersToFill.length ? `<h4 style="margin-top:10px">Fill these in with real numbers</h4><div class="chips">${d.placeholdersToFill.map((p) => `<span class="chip">${esc(p)}</span>`).join("")}</div>` : ""}</div>
    </div>
    <div class="card" style="margin-top:14px"><div class="card-head"><h3>Review changes (${changes.length})</h3><span class="spacer"></span><button class="btn small" data-all="1">Accept all</button><button class="btn small" data-all="0">Reject all</button></div>
      <p class="small muted">Saving keeps every rewording you haven't rejected. Skills are added only when you press Add.</p>
      ${changes.length ? changes.map(changeHTML).join("") : `<p class="muted">No wording changes.</p>`}
      ${d.changes?.length ? `<details style="margin-top:10px"><summary class="small" style="cursor:pointer">${AiName()}'s reasons for each change</summary><ul class="list small">${d.changes.map((c) => `<li><b>${esc(c.where)}</b>: ${esc(c.why)}</li>`).join("")}</ul></details>` : ""}
    </div>
    <div class="card" style="margin-top:14px"><div class="card-head result-head"><h3>Result</h3><span class="spacer"></span><button class="btn primary" id="tSave">Save as new version</button></div>
      <p class="small muted">Tailored from “${esc(base.resumeName || "")}” for ${esc(base.job?.title || "this job")}${base.job?.company ? ` at ${esc(base.job.company)}` : ""}.</p>
      ${resumeExportBar("tail")}</div>`;
  },
  bind: (el, r) => {
    const changes = S.ui.tailorChanges || [];
    const final = () => applyChanges(r.data.resume, changes);
    const redrawPreview = () => $("[data-export='tail'] input:checked", el)?.dispatchEvent(new Event("change", { bubbles: true }));
    el.addEventListener("change", (e) => {
      const m = e.target.name?.match(/^ch-(\d+)$/);
      if (!m) return;
      const c = changes[+m[1]];
      c.accepted = e.target.value === "1";
      e.target.closest(".change").outerHTML = changeHTML(c);
      redrawPreview();
    });
    el.addEventListener("input", debounce((e) => {
      const id = e.target.dataset.edit;
      if (id == null) return;
      changes[+id].edited = e.target.value;
      const box = e.target.closest(".change");
      $(".text", box).innerHTML = changes[+id].before ? wordDiff(changes[+id].before, e.target.value) : `<ins>${esc(e.target.value)}</ins>`;
      redrawPreview();
    }, 250));
    el.addEventListener("click", (e) => {
      const all = e.target.closest("[data-all]");
      if (!all) return;
      const yes = all.dataset.all === "1";
      const picked = changes.filter((c) => !yes || c.kind !== "skill"); // skills are a claim about you: one at a time
      picked.forEach((c) => (c.accepted = yes));
      toast(picked.length ? `${yes ? "Accepted" : "Rejected"} ${picked.length} change${picked.length > 1 ? "s" : ""}` : "There are no wording changes to decide");
      refreshSlot("tailor");
    });
    bindResumeExport(el, "tail", final);
    $("#tSave", el).addEventListener("click", () => {
      const res = final();
      const left = placeholdersIn(toText(res));
      if (left.length && !confirm(`${left.length} placeholder(s) like ${left[0]} still need real numbers. Save anyway? (You can edit the new version in Resumes.)`)) return;
      const base = S.ui.tailorBase || {};
      const item = { id: uid(), name: `${base.resumeName || "Resume"} → ${base.job?.company || base.job?.title || "tailored"}`, createdAt: new Date().toISOString(), text: toText(res), structured: res, meta: { type: "tailored" }, source: "tailored", parentId: base.resumeId, job: { title: base.job?.title, company: base.job?.company } };
      S.resumes.items.unshift(item);
      save("resumes");
      S.ui.resumeSel = item.id;
      let note = "Saved as a new version";
      if (base.job?.title && base.job?.company) {
        const had = trackedFor(base.job);
        const t = trackJob(base.job, "saved");
        t.resumeId = item.id;
        save("tracker");
        renderNav();
        if (!had) note += ", and added the job to your tracker as pending";
      }
      toast(note);
      if (confirm("Saved. Open it in Resumes?")) openResumes("my");
    });
  },
};

// ================= Jobs =================
const JOB_TYPES = ["Full-time", "Part-time", "Contract", "Contract-to-hire", "Freelance", "Internship", "Temporary", "Unspecified"];
const jobIndex = new Map();
S.ui.verify = {};

function searchDefaults() {
  const f = activeFocus();
  const src = (S.status.sources || []).filter((s) => s.active && s.enabled !== false && s.id !== "web").map((s) => s.id);
  return { queries: (f.roles || []).slice(0, 3).join(", "), location: "", remoteOnly: false, maxAgeDays: 14, types: [], gigs: true, sources: src };
}

async function runSearch() {
  const f = S.ui.searchForm;
  const key = "jobs";
  if (S.pending[key]) return;
  const ctrl = new AbortController();
  const web = f.sources.includes("web");
  S.pending[key] = { label: web ? `Searching job boards, plus ${aiName()} searching studio sites and niche boards…` : "Searching job boards…", expect: web ? 90 : 20, t0: Date.now(), ctrl };
  delete S.errors[key];
  refreshSlot(key);
  updateNavBusy();
  try {
    const r = await api("POST", "/api/jobs/search", { queries: csv(f.queries), location: f.location, remoteOnly: f.remoteOnly, maxAgeDays: Number(f.maxAgeDays), types: f.types, gigs: !!f.gigs, sources: f.sources, webProviders: web ? webPick() : undefined }, { signal: ctrl.signal });
    refreshStatus().catch(() => {}); // updates the "requests left" numbers
    r.at = new Date().toISOString();
    S.results.jobs = r;
    for (const j of r.jobs) if (j.verified) S.ui.verify[j.url] = j.verified;
    S.ui.lastSearch = { at: r.at, jobs: r.jobs.slice(0, 120).map((j) => ({ ...j, description: j.description.slice(0, 1500) })) };
    ls.set("lastSearch", S.ui.lastSearch);
  } catch (e) {
    if (e.name !== "AbortError") S.errors[key] = e;
  } finally {
    delete S.pending[key];
    refreshSlot(key);
    updateNavBusy();
  }
}

function agencyPanelHTML(f) {
  const list = S.status.agencies || [];
  if (!list.length) return "";
  const role = csv(f.queries)[0] || "motion designer";
  const link = (a) => `https://www.google.com/search?q=${encodeURIComponent(`${a.name.replace(/\s*\(.*\)/, "")} ${role} contract OR freelance jobs`)}`;
  const group = (title, help, items) => (items.length ? `<h4 style="margin:12px 0 2px">${title}</h4><p class="small muted" style="margin:0 0 8px">${help}</p>
    <div class="row" style="gap:8px">${items.map((a) => `<a class="btn small" target="_blank" rel="noopener" href="${esc(link(a))}" title="${esc(a.note)}">${esc(a.name)}</a>`).join("")}</div>` : "");
  return `<details class="card" style="margin-top:14px"><summary><b>Staffing agencies</b><span class="muted small">Recruiters who place freelance and contract designers</span></summary>
    <p class="small muted" style="margin:10px 0 0">Click a name to search its “${esc(role)}” jobs in a new tab.</p>
    ${group("Agencies", "Sign up with a few. Their recruiters contact you when a contract opens.", list.filter((a) => a.kind === "staffing"))}
    ${group("Freelance job boards", "Studios post their own freelance openings here.", list.filter((a) => a.kind !== "staffing"))}</details>`;
}

const REGION_CLASS = { us: "good", abroad: "warn", mixed: "info", global: "info", unknown: "" };
function regionBadge(j) {
  const r = j.region || { id: "unknown", label: "Location unclear", note: "Search again to see where this job is based." };
  const flag = { us: "🇺🇸 ", abroad: "🌍 ", global: "🌐 " }[r.id] || "";
  return `<span class="badge ${REGION_CLASS[r.id] || ""}" title="${esc(r.note)}">${flag}${esc(r.label)}</span>`;
}
const EMPLOYER_LABEL = { staffing: "Staffing agency", agency: "Agency / studio" };
function employerBadge(j) {
  const l = EMPLOYER_LABEL[j.employerKind];
  return l ? `<span class="badge accent" title="${j.employerKind === "staffing" ? "A staffing or recruiting firm placing contractors with its clients" : "A creative agency or studio that may hire freelancers"}">${l}</span>` : "";
}

document.addEventListener("input", (e) => { const t = e.target; if (t && t.type === "range") t.style.setProperty("--p", `${((t.value - (t.min || 0)) / ((t.max || 100) - (t.min || 0))) * 100}%`); });

const isSaved = (id) => S.savedJobs.items.some((j) => j.id === id);

const isGone = (j) => { const v = S.ui.verify[j.url] || j.verified; return !!v && (v.status === "closed" || v.status === "likely-closed"); };
const payLine = (j) => (j.pay ? (j.pay.text ? `${j.pay.label}: ${j.pay.text}` : j.pay.kind === "unknown" ? "" : `Likely ${j.pay.label.toLowerCase()}, amount not listed`) : j.salary || "");

// What kind of pay it is, the figure the posting states, and where that figure came from.
function payHTML(j) {
  const p = j.pay;
  if (!p) return j.salary ? `<div class="pay"><span class="badge">Pay</span><b>${esc(j.salary)}</b></div>` : "";
  const guess = p.min == null && p.kind !== "unknown";
  const kind = guess ? `Likely ${p.label.toLowerCase()}` : p.label;
  const amount = p.text ? `<b>${esc(p.text)}</b>${p.annualText ? `<span class="muted">${esc(p.annualText)}</span>` : ""}` : `<span class="muted">${p.kind === "unknown" ? "no pay details in the posting" : "amount not listed"}</span>`;
  const src = p.min == null ? "" : p.estimated ? "job board's estimate, not the employer's" : p.from === "listing" ? "from the listing's pay field" : "found in the description";
  return `<div class="pay" title="${esc(p.note)}"><span class="badge ${p.min != null ? "good" : guess ? "" : "warn"}">${esc(kind)}</span>${amount}${src ? `<span class="faint">${esc(src)}</span>` : ""}</div>`;
}

// The seven things the fit score is made of, each with its points and the reason.
function fitHTML(j) {
  const f = j.fit || {};
  const why = (f.why || []).length ? `<div class="fit-line"><span class="fit-tag good">Why it fits</span><span>${esc(f.why.slice(0, 3).join(" · "))}</span></div>` : "";
  const con = (f.concerns || []).length ? `<div class="fit-line"><span class="fit-tag bad">Watch out</span><span>${esc(f.concerns.slice(0, 3).join(" · "))}</span></div>` : "";
  if (!f.breakdown) return `${why}${f.missingSkills?.length ? `<div class="muted">Skills they list that you haven't: ${esc(f.missingSkills.slice(0, 6).join(", "))}</div>` : ""}`;
  const rows = f.breakdown.map((b) => `<div class="fit-row ${b.tone || ""}"><span class="fit-label">${esc(b.label)}</span><span class="meter"><span style="width:${Math.round((b.points / b.max) * 100)}%"></span></span><span class="fit-pts">${b.points}<i>/${b.max}</i></span><span class="fit-note">${esc(b.note)}</span></div>`).join("");
  const adj = (f.adjustments || []).map((a) => `<div class="fit-row bad"><span class="fit-label">Adjustment</span><span></span><span class="fit-pts">${a.points}</span><span class="fit-note">${esc(a.label)}</span></div>`).join("");
  return `${why}${con}<details class="fit-details"><summary>How this ${f.score} was worked out</summary><div class="fit-grid">${rows}${adj}</div>${f.confidenceNote ? `<p class="small muted" style="margin:8px 0 0">${esc(f.confidenceNote)}</p>` : ""}${f.missingSkills?.length ? `<p class="small muted" style="margin:8px 0 0">Skills they name that aren't on your resume: ${esc(f.missingSkills.slice(0, 8).join(", "))}</p>` : ""}</details>`;
}

const liPeople = (kw) => `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(kw)}`;
// ---------- Job finder: a LinkedIn-style list on the left, the chosen job on the right ----------
function jobBits(j) {
  const v = S.ui.verify[j.url] || j.verified;
  const when = v?.checkedAt ? ` · checked ${ago(v.checkedAt)}` : "";
  const tr = trackedFor(j);
  const applied = !!tr && tr.status !== "saved";
  return {
    tr, applied,
    closed: v?.status === "closed" || v?.status === "likely-closed",
    vBadge: v ? `<span class="badge ${v.status === "open" ? "good" : v.status === "closed" || v.status === "likely-closed" ? "bad" : ""}" title="${esc(v.reason)}">${v.status === "open" ? `Open${when}` : v.status === "closed" ? "Closed" : v.status === "likely-closed" ? "Likely closed" : v.status === "checking" ? "Checking…" : "Couldn't confirm it's open"}</span>` : "",
    trBadge: tr ? `<span class="badge ${applied ? "good" : "accent"}">${applied ? `${STATUS_LABEL[tr.status]}${tr.appliedAt ? ` ${fmtDate(tr.appliedAt)}` : ""}` : "In tracker"}</span>` : "",
    // Worked out at render time from the posting date, so it disappears on its own once the post is 3 days old.
    early: !!j.postedAt && Date.now() - new Date(j.postedAt).getTime() < 3 * 86400000 && Date.now() >= new Date(j.postedAt).getTime() - 3600000,
    posted: j.postedAt ? ago(j.postedAt) : j.postedText || "date unknown",
  };
}
const jobIcon = (j) => companyIcon({ company: j.company, logo: j.logo || "", url: j.url, source: j.source });
function jobRowHTML(j, current) {
  jobIndex.set(j.id, j);
  const b = jobBits(j);
  return `<li class="jf-li" data-jrow="${esc(j.id)}">
    <button class="jf-item" data-jsel="${esc(j.id)}" aria-current="${current}">${jobIcon(j)}
      <span class="jf-text"><span class="jf-title">${esc(j.title)}</span><span class="jf-co">${esc(j.company)}</span><span class="jf-loc">${esc(j.location || (j.remote ? "Remote" : ""))}</span>
        <span class="jf-meta">${b.applied ? '<span class="good">Applied</span>' : isSaved(j.id) ? "<span>Saved</span>" : ""}${b.closed ? '<span class="bad">Closed</span>' : ""}<span>${esc(b.posted)}</span><span>${j.fit?.score ?? 0} fit</span>${b.early ? '<span class="good">Be an early applicant</span>' : ""}</span></span></button>
    <button class="jf-x" data-jx="${esc(j.id)}" aria-label="Dismiss ${esc(j.title)} at ${esc(j.company)}" title="Dismiss">✕</button></li>`;
}
function jobDetailHTML(j) {
  jobIndex.set(j.id, j);
  const b = jobBits(j);
  const typeClass = /Contract|Freelance|Temporary/.test(j.type) ? "warn" : j.type === "Full-time" ? "good" : "";
  const level = levelOf(j);
  return `<article class="job" data-job="${esc(j.id)}">
    <button class="btn small ghost jf-back" data-jback>← All jobs</button>
    <div class="jd-top">${jobIcon(j)}<b>${esc(j.company)}</b></div>
    <h2 class="jd-title"><a href="${esc(j.applyUrl || j.url)}" target="_blank" rel="noopener">${esc(j.title)}</a></h2>
    <div class="meta"><span>${esc(j.location || "")}</span><span>${esc(b.posted)}</span>${b.early ? `<span class="early" title="Applying early tends to help.">✦ Early applicant opportunity</span>` : ""}</div>
    <div class="row jd-badges"><span class="badge ${typeClass}">${esc(j.type)}</span>${regionBadge(j)}${employerBadge(j)}${level.id !== "unknown" ? `<span class="badge ${level.rank >= 3 ? "warn" : "accent"}" title="${esc(level.why)}">${esc(level.label)}</span>` : ""}${j.remote ? '<span class="badge info">Remote</span>' : ""}${j.hidden ? '<span class="badge accent" title="Found in a post or thread, not on a job board">Hidden find</span>' : ""}${platformsOf(j).map((n) => `<span class="badge platform ${n === "LinkedIn" ? "li" : ""}" title="Listed on ${esc(n)}">${esc(n)}</span>`).join("")}<span class="badge" title="Which search source found it">via ${esc(j.source)}</span>${(j.alsoOn || []).length ? `<span class="badge" title="Also listed on">also on ${esc(j.alsoOn.join(", "))}</span>` : ""}${b.vBadge}${b.trBadge}</div>
    <div class="row jd-actions">
      <a class="btn primary" href="${esc(j.applyUrl || j.url)}" target="_blank" rel="noopener">Apply ↗</a>
      <button class="btn" data-ja="save">${isSaved(j.id) ? "Saved ✓" : "Save"}</button>
      <button class="btn" data-ja="evaluate">Tailor resume</button>
      <button class="btn" data-ja="cover">Cover letter</button>
      ${b.applied ? "" : `<button class="btn" data-ja="applied">I applied</button>`}
    </div>
    <div class="row jd-more"><button class="link" data-ja="company">Company check</button><button class="link" data-ja="network">Referrals</button>${b.tr ? "" : `<button class="link" data-ja="track">Track</button>`}<button class="link" data-ja="verify">Check it's still open</button></div>
    ${(j.flags || []).map((f) => `<div class="flag ${f.level}">${esc(f.text)}</div>`).join("")}
    <section><h3>Pay</h3>${payHTML(j) || '<p class="small muted">No pay details in the posting.</p>'}</section>
    <section><h3>Your fit</h3><div class="jd-fit">${scoreRing(j.fit?.score ?? 0, true)}<span class="small muted">fit${j.fit?.confidence === "low" ? " (rough)" : ""}</span></div><div class="small">${fitHTML(j)}</div></section>
    ${j.company ? `<section><h3>People at ${esc(j.company)}</h3><div class="row"><a class="btn small ghost" href="${esc(liPeople(j.company))}" target="_blank" rel="noopener">Everyone</a><a class="btn small ghost" href="${esc(liPeople(`${j.company} recruiter`))}" target="_blank" rel="noopener">Recruiters</a><a class="btn small ghost" href="${esc(liPeople(`${j.company} hiring manager ${j.title}`))}" target="_blank" rel="noopener">Hiring manager</a></div></section>` : ""}
    <section><h3>About the job</h3><div class="desc">${esc(j.description || "The posting has no description here. Open it with Apply.")}</div>
      ${(j.applyOptions || []).length ? `<div class="small muted" style="margin-top:10px">Apply on: ${j.applyOptions.slice(0, 6).map((o) => `<a href="${esc(o.url)}" target="_blank" rel="noopener">${esc(o.publisher || "link")}${o.direct ? " ★" : ""}</a>`).join(" · ")}</div>` : ""}</section>
  </article>`;
}
const jfLists = {};
const dismissed = () => new Set(ls.get("dismissedJobs", []));
/** The two panes for one list of jobs. `key` remembers which job is open in that tab. */
function jobSplitHTML(key, all, empty) {
  const gone = key === "saved" ? new Set() : dismissed();
  const jobs = all.filter((j) => !gone.has(j.id)).slice(0, 100);
  jfLists[key] = jobs;
  const hidden = all.filter((j) => gone.has(j.id)).length;
  const restore = hidden ? `<button class="link small" data-jundo>Show ${hidden} dismissed</button>` : "";
  if (!jobs.length) return `<div class="card empty">${hidden ? `You dismissed all of these. ${restore}` : empty}</div>`;
  const sel = (S.ui.jobSel ||= {});
  const current = jobs.find((j) => j.id === sel[key]) || jobs[0];
  sel[key] = current.id;
  return `<div class="jf" data-list="${key}"><div class="jf-left"><ul class="jf-list">${jobs.map((j) => jobRowHTML(j, j === current)).join("")}</ul>${restore}</div><div class="jf-detail">${jobDetailHTML(current)}</div></div>`;
}

const trackedFor = (j) => S.tracker.items.find((x) => (j.id && x.jobId === j.id) || (x.url && x.url === (j.applyUrl || j.url)) || (x.company && x.role && norm2(x.company) === norm2(j.company) && norm2(x.role) === norm2(j.title)));
const norm2 = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
// "Duolingo, Inc." and "Duolingo" are the same company.
const coKey = (v) => norm2(v).replace(/\b(incorporated|inc|llc|ltd|limited|corp|corporation|co|company|gmbh|plc|group|holdings|the)\b/g, " ").replace(/\s+/g, " ").trim() || norm2(v);
const sameCompany = (a, b) => { const x = coKey(a), y = coKey(b); return !!x && !!y && (x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `)); };
const leadsAt = (company) => S.leads.items.filter((l) => l.rating !== "not" && sameCompany(l.company, company));

function trackJob(j, status = "applied", extra = {}) {
  let t = trackedFor(j);
  if (!t) {
    t = { id: uid(), jobId: j.id, company: j.company, role: j.title, url: j.applyUrl || j.url, location: j.location, type: j.type, salary: typeof payLine === "function" ? payLine(j) : j.salary, description: j.description, status, savedAt: today(), appliedAt: status === "applied" ? today() : "", followUpAt: status === "applied" ? dayAfter(today(), followUpDays()) : "", contacts: "", notes: "", resumeId: "", coverId: "", source: j.source || "", platform: AGGREGATORS.has(j.source) ? platformName(j.via) : "", logo: j.logo || "", history: [{ status, at: new Date().toISOString() }], ...extra };
    S.tracker.items.unshift(t);
  }
  if (j.logo && !t.logo?.startsWith("data:")) t.logo = j.logo;
  // Marking applied moves a saved entry forward; it never moves an interview back.
  if (status === "applied" && t.status === "saved") {
    Object.assign(t, { status: "applied", appliedAt: t.appliedAt || today(), followUpAt: t.followUpAt || addDays(followUpDays()), ...extra });
    (t.history ||= []).push({ status: "applied", at: new Date().toISOString() });
  }
  save("tracker");
  S.net = null; // companies changed, so the network view recomputes
  return t;
}

async function verifyJobs(js) {
  for (const j of js) S.ui.verify[j.url] = { status: "checking", reason: "" };
  redrawJobBadges(js);
  try {
    const r = await api("POST", "/api/jobs/verify", { items: js.map((j) => ({ url: j.url, applyUrl: j.applyUrl })) });
    for (const j of js) { const v = r.results[j.url]; if (v) { S.ui.verify[j.url] = v; j.verified = v; } else delete S.ui.verify[j.url]; }
  } catch (e) {
    for (const j of js) S.ui.verify[j.url] = { status: "unknown", reason: e.message };
  }
  redrawJobBadges(js);
}

// Results kept from an earlier visit go stale: re-open the postings and drop any that have closed since.
const RECHECK_AFTER = 6 * 3600000;
async function freshenResults(r, storeKey) {
  const due = r.jobs.slice(0, 60).filter((j) => /^https?:/.test(j.url || "") && (!j.verified?.checkedAt || Date.now() - new Date(j.verified.checkedAt).getTime() > RECHECK_AFTER));
  if (!due.length) return 0;
  const res = await api("POST", "/api/jobs/verify", { items: due.map((j) => ({ url: j.url, applyUrl: j.applyUrl })) });
  for (const j of due) { const v = res.results[j.url]; if (v) { j.verified = v; S.ui.verify[j.url] = v; } }
  const before = r.jobs.length;
  r.jobs = r.jobs.filter((j) => !isGone(j));
  if (S.ui[storeKey]) { S.ui[storeKey] = { ...S.ui[storeKey], jobs: r.jobs.slice(0, 120).map((j) => ({ ...j, description: (j.description || "").slice(0, 1500) })) }; ls.set(storeKey, S.ui[storeKey]); }
  return before - r.jobs.length;
}
function freshenOnce(r, storeKey, slot) {
  if (!r || !r.restored || r.freshened) return;
  r.freshened = "checking";
  freshenResults(r, storeKey).then((n) => { r.freshened = "done"; r.closedRemoved = n; }, () => { r.freshened = "failed"; }).finally(() => { refreshSlot(slot); if (["", "#/", "#/dashboard"].includes(location.hash)) rerender(); });
}
// Saved jobs are kept even when they close, but they are re-checked once a day so the badge is honest.
async function recheckSaved() {
  if (S.ui.savedChecked) return; S.ui.savedChecked = true;
  const due = S.savedJobs.items.filter((j) => /^https?:/.test(j.url || "") && (!j.verified?.checkedAt || Date.now() - new Date(j.verified.checkedAt).getTime() > 24 * 3600000)).slice(0, 60);
  if (!due.length) return;
  try {
    const res = await api("POST", "/api/jobs/verify", { items: due.map((j) => ({ url: j.url, applyUrl: j.applyUrl })) });
    for (const j of due) { const v = res.results[j.url]; if (v) { j.verified = v; S.ui.verify[j.url] = v; } }
    save("savedJobs"); redrawJobBadges(due);
  } catch { /* offline: keep the old badges */ }
}
function redrawJobBadges(js) {
  for (const j of js) {
    for (const row of document.querySelectorAll(`[data-jrow="${CSS.escape(j.id)}"]`)) row.outerHTML = jobRowHTML(j, $(".jf-item", row).getAttribute("aria-current") === "true");
    const el = document.querySelector(`[data-job="${CSS.escape(j.id)}"]`);
    if (el) el.outerHTML = jobDetailHTML(j);
  }
}

function redrawSplit(split) {
  const id = split.dataset.list;
  const list = jfLists[id];
  const gone = dismissed();
  const open = S.ui.jobSel?.[id];
  if (gone.has(open)) {
    const at = list.findIndex((j) => j.id === open);
    S.ui.jobSel[id] = (list.slice(at + 1).find((j) => !gone.has(j.id)) || list.find((j) => !gone.has(j.id)))?.id;
  }
  const top = $(".jf-list", split).scrollTop;
  jfRedraw[id]?.();
  const next = document.querySelector(`.jf[data-list="${id}"] .jf-list`);
  if (next) next.scrollTop = top;
}
const jfRedraw = {};

function bindJobActions(root) {
  root.addEventListener("click", (e) => {
    const split = e.target.closest(".jf");
    const pick = e.target.closest("[data-jsel]");
    if (pick && split) {
      const j = jobIndex.get(pick.dataset.jsel);
      (S.ui.jobSel ||= {})[split.dataset.list] = j.id;
      $$("[data-jsel]", split).forEach((x) => x.setAttribute("aria-current", String(x === pick)));
      $(".jf-detail", split).innerHTML = jobDetailHTML(j);
      $(".jf-detail", split).scrollTop = 0;
      split.classList.add("open");
      if (matchMedia("(max-width: 900px)").matches) split.scrollIntoView();
      return;
    }
    if (e.target.closest("[data-jback]")) return split.classList.remove("open");
    const x = e.target.closest("[data-jx]");
    if (x) {
      if (split.dataset.list === "saved") S.savedJobs.items = S.savedJobs.items.filter((i) => i.id !== x.dataset.jx);
      else ls.set("dismissedJobs", [...dismissed().add(x.dataset.jx)].slice(-1000));
      if (split.dataset.list === "saved") save("savedJobs");
      return split.dataset.list === "saved" ? rerender() : redrawSplit(split);
    }
    if (e.target.closest("[data-jundo]")) {
      const gone = dismissed();
      for (const j of jobIndex.values()) gone.delete(j.id);
      ls.set("dismissedJobs", [...gone]);
      return rerender();
    }
    const b = e.target.closest("[data-ja]");
    if (!b) return;
    const card = b.closest("[data-job]");
    const j = jobIndex.get(card.dataset.job) || S.savedJobs.items.find((x) => x.id === card.dataset.job);
    if (!j) return;
    const a = b.dataset.ja;
    if (a === "save") {
      if (isSaved(j.id)) S.savedJobs.items = S.savedJobs.items.filter((x) => x.id !== j.id);
      else S.savedJobs.items.unshift({ ...j, savedAt: new Date().toISOString() });
      save("savedJobs");
      redrawJobBadges([j]);
      if (S.ui.jobsTab === "saved") rerender();
    }
    if (a === "verify") verifyJobs([j]);
    if (a === "evaluate") { setWorkingJob(j); openResumes("tailor"); }
    if (a === "cover") { setWorkingJob(j); go("cover"); }
    if (a === "network") { setWorkingJob(j); S.ui.netTab = "referral"; S.net = null; go("networking"); }
    if (a === "company") go("companies", `c=${encodeURIComponent(j.company)}&role=${encodeURIComponent(j.title)}`);
    if (a === "track") { trackJob(j); toast("Added to tracker"); renderNav(); redrawJobBadges([j]); }
    if (a === "applied") { trackJob(j, "applied", { resumeId: activeResume()?.id || "" }); toast("Marked as applied. Follow-up set for a week from now."); renderNav(); redrawJobBadges([j]); }
  });
}

// Which sites a posting is listed on (LinkedIn, Indeed...). Aggregators say so in "via" and their apply options;
// for direct boards (Greenhouse, Lever...) "via" is just the company's board name, so the source itself is the platform.
const PLATFORM_NAMES = [[/linkedin/i, "LinkedIn"], [/indeed/i, "Indeed"], [/glassdoor/i, "Glassdoor"], [/ziprecruiter/i, "ZipRecruiter"], [/monster/i, "Monster"], [/dice/i, "Dice"], [/simplyhired/i, "SimplyHired"], [/wellfound|angel/i, "Wellfound"], [/builtin/i, "Built In"], [/behance/i, "Behance"], [/\bjooble\b/i, "Jooble"]];
const platformName = (raw) => { const t = String(raw || "").replace(/^jobs? (via|on)\s+/i, "").replace(/^(www\.)/i, "").trim(); if (!t) return ""; for (const [re, n] of PLATFORM_NAMES) if (re.test(t)) return n; return t.replace(/\.(com|io|co|org|net)$/i, "").replace(/^./, (c) => c.toUpperCase()); };
const AGGREGATORS = new Set(["JSearch", "Jooble", "Findwork"]);
const platformsOf = (j) => {
  const out = new Set();
  if (AGGREGATORS.has(j.source)) { const v = platformName(j.via); if (v) out.add(v); } else out.add(platformName(j.source));
  for (const o of j.applyOptions || []) { const v = platformName(o.publisher); if (v) out.add(v); }
  for (const v of j.alsoVia || []) { const n = platformName(v); if (n) out.add(n); }
  for (const x of j.alsoOn || []) if (!AGGREGATORS.has(x)) out.add(platformName(x));
  if (!out.size) out.add(platformName(j.source));
  return [...out].filter(Boolean);
};
const jfDefaults = () => ({ type: "", remote: "", region: "", employer: "", source: "", platform: "", minFit: 0, within: 0, text: "", sort: "fit", maxLevel: maxLevelFromText(activeFocus().seniority), hideIntern: false, showUnknown: true });

const regionOk = (j, want) => !want || (want === "us" ? ["us", "mixed"].includes(j.region?.id) : want === "abroad" ? ["abroad", "mixed", "global"].includes(j.region?.id) : j.region?.id === want);

function filteredJobs(all, { ignoreLevel = false } = {}) {
  const f = S.ui.jf ||= jfDefaults();
  let js = all.filter((j) => (!f.type || j.type === f.type) && (!f.remote || (f.remote === "remote" ? j.remote : !j.remote)) && (!f.source || j.source === f.source) && (!f.platform || platformsOf(j).includes(f.platform)) && regionOk(j, f.region) && (!f.employer || (f.employer === "agencies" ? ["agency", "staffing"].includes(j.employerKind) : j.employerKind === f.employer)) && (j.fit?.score ?? 0) >= f.minFit && (!f.within || !j.postedAt || Date.now() - new Date(j.postedAt).getTime() <= f.within * 86400000) && (ignoreLevel || passesLevel(j, f)));
  if (f.text) { const t = f.text.toLowerCase(); js = js.filter((j) => `${j.title} ${j.company} ${j.location} ${j.description}`.toLowerCase().includes(t)); }
  if (f.sort === "new") js = [...js].sort((a, b) => new Date(b.postedAt || 0) - new Date(a.postedAt || 0));
  return js;
}

// ================= Hidden opportunities =================
// Posts and threads that never reach a job board: Hacker News "who is hiring" and
// freelancer threads, Mastodon hashtags, plus an optional Claude web hunt.
// ---- Agency & studio finder: companies to approach directly, of the lead type you pick.
const LEAD_TYPES = [
  { id: "motion", label: "Motion & animation studios", desc: "studios making animation, motion design and explainers for clients" },
  { id: "ad", label: "Ad & creative agencies", desc: "agencies producing campaigns, social and brand video for clients" },
  { id: "brand", label: "Branding & design studios", desc: "identity, brand and digital design studios that use motion" },
  { id: "production", label: "Video production companies", desc: "commercial, corporate and content production houses" },
  { id: "game", label: "Game & interactive studios", desc: "game developers and interactive or XR studios needing animators and UI motion" },
  { id: "inhouse", label: "In-house creative teams", desc: "brands, startups and product companies with their own creative or motion team" },
  { id: "freelance", label: "Studios that hire freelancers", desc: "studios that publicly post freelance calls or keep a freelancer roster" },
  { id: "staffing", label: "Creative staffing & recruiters", desc: "recruiting firms placing creative contractors with clients" },
];
function studiosHTML() {
  const f = S.ui.studioForm ||= { types: ["motion"], region: "", keywords: "", size: "", remote: true };
  const web = S.status.ai?.webSearch && S.status.aiReady;
  return `<form class="card" id="studioForm">
    <div class="notice info" style="margin-bottom:12px"><div class="grow"><b>Find places to approach directly.</b> Pick the kind of lead you want and the AI searches the web for real companies of that type, with what they do and the best way in. ${web ? "" : `<b>This needs an AI key and web search</b>: set them up in <a href="#/settings">Settings</a>.`}</div></div>
    <div class="field"><label>Type of lead <span class="hint">pick one or more</span></label>
      <div class="checks wide">${LEAD_TYPES.map((t) => `<label class="check" title="${esc(t.desc)}"><input type="checkbox" name="types" value="${t.id}" ${f.types.includes(t.id) ? "checked" : ""}><span>${esc(t.label)}</span></label>`).join("")}</div></div>
    <div class="grid cols-3" style="margin-top:12px">
      <div class="field"><label>Where <span class="hint">city, state or country; blank for anywhere</span></label><input type="text" name="region" value="${esc(f.region)}" placeholder="e.g. Los Angeles, UK"></div>
      <div class="field"><label>Keywords <span class="hint">optional</span></label><input type="text" name="keywords" value="${esc(f.keywords)}" placeholder="e.g. Rive, explainer, 3D, music video"></div>
      <div class="field"><label>Company size</label><select name="size">${[["", "Any size"], ["boutique (under 20 people)", "Boutique (under 20)"], ["mid-size (20 to 200 people)", "Mid-size (20 to 200)"], ["large (200+ people)", "Large (200+)"]].map(([v, l]) => `<option value="${esc(v)}" ${f.size === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    </div>
    <label class="check" style="margin:6px 0 4px"><input type="checkbox" name="remote" ${f.remote ? "checked" : ""}>Open to remote or freelance work</label>
    ${webPickerHTML()}
    <div class="row" style="margin-top:12px"><button class="btn primary" type="submit"><span class="ai-dot"></span>Find leads</button></div>
  </form>
  <div style="margin-top:14px">${slotHTML("studios")}</div>`;
}
slots.studios = {
  empty: () => `<div class="card empty">Pick a lead type and press Find leads.</div>`,
  render: (r) => {
    const list = r.data?.studios || [];
    if (!list.length) return `<div class="card empty">Nothing solid came back for that. Try a wider area, fewer keywords, or another lead type.</div>`;
    const site = (w) => (/^https?:/i.test(w) ? w : `https://${w}`);
    return `<div class="card"><div class="row small" style="margin-bottom:10px"><b>${list.length} lead${list.length > 1 ? "s" : ""}</b><span class="muted">Found on the open web. Check each before reaching out.</span></div>
      <ul class="list studio-list">${list.map((x, i) => `<li class="studio" data-st="${i}"><div class="grow"><div class="row" style="gap:8px"><b>${esc(x.name)}</b>${x.kind ? `<span class="badge accent">${esc(x.kind)}</span>` : ""}${x.size ? `<span class="badge">${esc(x.size)}</span>` : ""}${x.location ? `<span class="small muted">${esc(x.location)}</span>` : ""}</div>
        <p class="small" style="margin:4px 0">${esc(x.whatTheyDo)}</p>
        <p class="small muted" style="margin:2px 0"><b>Why they fit:</b> ${esc(x.whyFit)}</p>
        <p class="small muted" style="margin:2px 0"><b>Way in:</b> ${esc(x.howToReach)}</p>
        <div class="row" style="gap:8px;margin-top:8px">${x.website ? `<a class="btn small" href="${esc(site(x.website))}" target="_blank" rel="noopener">Website ↗</a>` : ""}${x.url && x.url !== x.website ? `<a class="btn small ghost" href="${esc(x.url)}" target="_blank" rel="noopener">Source ↗</a>` : ""}<button class="btn small" data-sact="lead">Add as lead</button><button class="btn small" data-sact="target">Add to target companies</button><button class="btn small" data-sact="contact">Find a contact</button></div></div></li>`).join("")}</ul></div>`;
  },
};
function bindStudios(main) {
  const form = $("#studioForm");
  const read = () => {
    const fd = new FormData(form);
    return { types: fd.getAll("types"), region: (fd.get("region") || "").trim(), keywords: (fd.get("keywords") || "").trim(), size: fd.get("size") || "", remote: !!fd.get("remote") };
  };
  form.addEventListener("change", () => { S.ui.studioForm = read(); });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = (S.ui.studioForm = read());
    if (!f.types.length) return toast("Pick at least one type of lead.", "bad");
    runAI("studios", "findStudios", { types: LEAD_TYPES.filter((t) => f.types.includes(t.id)).map(({ label, desc }) => ({ label, desc })), region: f.region, keywords: f.keywords, size: f.size, remote: f.remote, role: activeFocus().roles?.[0] || "" }, { label: "Searching the web for studios and agencies…", expect: 90 });
  });
  main.addEventListener("click", (e) => {
    const b = e.target.closest("[data-sact]");
    if (!b) return;
    const x = S.results.studios?.data?.studios?.[+b.closest("[data-st]").dataset.st];
    if (!x) return;
    if (b.dataset.sact === "lead") editLead(null, { name: "", title: "", company: x.name, url: x.website || x.url || "", source: "studio search", relationship: "Cold (no link yet)", notes: `${x.whatTheyDo}\nWay in: ${x.howToReach}` });
    if (b.dataset.sact === "target") {
      const items = (S.targets.items ||= []);
      if (items.some((t) => t.name.toLowerCase() === x.name.toLowerCase())) return toast("Already in your target companies");
      items.unshift({ id: uid(), name: x.name, role: activeFocus().roles?.[0] || "", url: x.website || "", linkedin: "", notes: `${x.kind || ""}${x.location ? ` · ${x.location}` : ""}\n${x.whatTheyDo}`.trim(), addedAt: new Date().toISOString(), analysis: null });
      commitTargets(); toast("Added to Target companies");
    }
    if (b.dataset.sact === "contact") findContactDialog({ company: x.name, title: "hiring or creative lead", description: x.whatTheyDo, url: x.website || "" }, (line) => { navigator.clipboard?.writeText(line); toast("Copied. Paste it where you keep contacts."); });
  });
}
const HID_SOURCES = [["hn", "Hacker News", "“Who is hiring?” and “Seeking freelancer?” threads"], ["mastodon", "Mastodon", "public #hiring and field hashtags"]];
const hidDefaults = () => { const f = activeFocus(); return { queries: [...(f.roles || []).slice(0, 4), ...(f.keywords || []).slice(0, 4)].join(", "), maxAgeDays: 30, sources: ["hn", "mastodon"], minFit: 0, text: "" }; };

function hiddenHTML() {
  const h = S.ui.hid ||= hidDefaults(); const web = S.status.ai?.webSearch && S.status.aiReady;
  if (!S.results.hidden && S.ui.lastHidden) S.results.hidden = { ...S.ui.lastHidden, status: {}, restored: true };
  return `<form class="card" id="hiddenForm">
    <div class="notice info" style="margin-bottom:12px"><div class="grow"><b>The openings job boards never show you.</b> This reads public posts where people ask for help: Reddit hiring threads, Hacker News “who is hiring” and freelancer threads, and Mastodon hashtags. Matches are ranked against your active focus. Treat posts as leads to reach out to, not formal applications.</div></div>
    <div class="grid cols-3">
      <div class="field" style="grid-column:span 2"><label>Looking for <span class="hint">comma-separated; from your active focus</span></label><input type="text" name="queries" value="${esc(h.queries)}"></div>
      <div class="field"><label>Posted within</label><select name="maxAgeDays">${[7, 14, 30, 60].map((d) => `<option value="${d}" ${+h.maxAgeDays === d ? "selected" : ""}>${d} days</option>`).join("")}</select></div>
    </div>
    <div class="row" style="margin-bottom:6px">${HID_SOURCES.map(([id, n, note]) => `<label class="check" title="${esc(note)}"><input type="checkbox" name="sources" value="${id}" ${h.sources.includes(id) ? "checked" : ""}>${n}</label>`).join("")}
      <label class="check" title="${web ? `${S.status.ai?.provider === "claude" ? "Claude" : "Your AI"} searches the open web for obscure postings: forums, social posts, studio pages, newsletters. Takes 1-2 minutes and uses AI credits.` : "Needs an AI key, and for non-Claude AIs a working web search (Settings)."}" style="${web ? "" : "opacity:.55"}"><input type="checkbox" name="sources" value="ai" ${h.sources.includes("ai") && web ? "checked" : ""} ${web ? "" : "disabled"}>✨ AI web hunt <span class="hint">${web ? (S.status.ai?.provider === "claude" ? "(Claude)" : "(AI + web search)") : "(needs setup)"}</span></label></div>
    ${h.sources.includes("ai") ? webPickerHTML() : ""}
    <div class="row" style="margin-top:12px"><button class="btn primary" type="submit">Hunt for hidden opportunities</button><button class="btn ghost" type="button" id="hidReset">Reset to focus</button></div>
  </form>
  <div style="margin-top:14px">${slotHTML("hidden")}</div>`;
}

async function runHidden() {
  const h = S.ui.hid, key = "hidden"; if (S.pending[key]) return;
  const ctrl = new AbortController(); const ai = h.sources.includes("ai");
  S.pending[key] = { label: ai ? `Reading Hacker News and Mastodon, and ${aiName()} is searching the open web…` : "Reading Hacker News and Mastodon…", expect: ai ? 90 : 20, t0: Date.now(), ctrl };
  delete S.errors[key]; refreshSlot(key); updateNavBusy();
  try {
    const r = await api("POST", "/api/hidden/search", { queries: csv(h.queries), maxAgeDays: Number(h.maxAgeDays), sources: h.sources, webProviders: ai ? webPick() : undefined }, { signal: ctrl.signal });
    S.results.hidden = r; S.ui.lastHidden = { at: r.at, jobs: r.jobs.slice(0, 100).map((j) => ({ ...j, description: j.description.slice(0, 1500) })) }; ls.set("lastHidden", S.ui.lastHidden);
  } catch (e) { if (e.name !== "AbortError") S.errors[key] = e; } finally { delete S.pending[key]; refreshSlot(key); updateNavBusy(); }
}

function bindHidden(main) {
  const h = S.ui.hid, form = $("#hiddenForm", main);
  form.addEventListener("change", () => { const fd = new FormData(form); Object.assign(h, { queries: fd.get("queries"), maxAgeDays: fd.get("maxAgeDays"), sources: fd.getAll("sources") }); });
  form.addEventListener("input", (e) => { if (e.target.name === "queries") h.queries = e.target.value; });
  form.addEventListener("submit", (e) => { e.preventDefault(); form.dispatchEvent(new Event("change")); if (!h.sources.length) return toast("Pick at least one source.", "bad"); runHidden(); });
  $("#hidReset").addEventListener("click", () => { S.ui.hid = hidDefaults(); rerender(); });
}

slots.hidden = {
  empty: () => `<div class="card empty">Hunt to see openings from posts and threads. Hacker News and Mastodon work without any keys.</div>`,
  render: (r) => {
    const h = S.ui.hid ||= hidDefaults(); const st = Object.entries(r.status || {}); const names = { hn: "Hacker News", mastodon: "Mastodon", ai: "AI web hunt" };
    return `<div class="card"><div class="row small" style="margin-bottom:8px"><b>${r.jobs.length} hidden opportunities</b><span class="muted">${r.restored ? `from your last hunt (${ago(r.at)}). Hunt again for fresh posts.` : `found just now`}</span><span class="grow"></span><button class="btn small ghost" id="hidClear">Clear</button></div>
      ${st.length ? `<div class="chips" style="margin-bottom:10px">${st.map(([id, s]) => `<span class="chip ${s.ok ? "" : "bad"}" title="${esc(s.error || "")}">${esc(names[id] || id)}: ${s.ok ? s.count : "failed"}</span>`).join("")}</div>` : ""}
      ${st.some(([, s]) => s.error) ? `<p class="small muted">${st.filter(([, s]) => s.error).map(([id, s]) => `${esc(names[id] || id)}: ${esc(s.error)}`).join(" · ")}</p>` : ""}
      <div class="grid cols-3"><div class="field"><label>Minimum fit: <span id="hMinV">${h.minFit}</span></label><input type="range" min="0" max="90" step="5" value="${h.minFit}" id="hMin" style="--p:${(h.minFit / 90) * 100}%"></div><div class="field" style="grid-column:span 2"><label>Filter text</label><input type="search" id="hText" value="${esc(h.text)}" placeholder="e.g. explainer, $, remote"></div></div>
      <div class="small muted" id="hCount"></div></div><div id="hList" style="margin-top:12px"></div>`;
  },
  bind: (el, r) => {
    const h = S.ui.hid ||= hidDefaults();
    const draw = () => { const t = (h.text || "").toLowerCase(); const js = r.jobs.filter((j) => (j.fit?.score ?? 0) >= h.minFit && (!t || `${j.title} ${j.company} ${j.description}`.toLowerCase().includes(t))); $("#hCount", el).textContent = `Showing ${Math.min(js.length, 100)} of ${js.length}`; $("#hList", el).innerHTML = jobSplitHTML("hidden", js, `Nothing matches. Try a lower minimum fit, a wider "posted within", or different words.`); }; jfRedraw.hidden = draw;
    $("#hMin", el).addEventListener("input", (e) => { h.minFit = Number(e.target.value); $("#hMinV", el).textContent = e.target.value; draw(); });
    $("#hText", el).addEventListener("input", (e) => { h.text = e.target.value; draw(); });
    $("#hidClear", el).addEventListener("click", () => { delete S.results.hidden; S.ui.lastHidden = null; ls.set("lastHidden", null); refreshSlot("hidden"); });
    draw();
  },
};

// Which sources this search uses. Only sources that are ready (no key needed, or a key is saved) are listed.
function searchSourcesHTML(f) {
  const ready = (S.status.sources || []).filter((x) => x.active && x.enabled !== false);
  const u = S.status.usage?.jsearch;
  const note = (x) => x.id === "web" ? "uses AI credit" : x.id === "jsearch" ? (u?.known ? `${u.remaining} of ${u.limit} requests left` : "uses your RapidAPI requests") : "";
  return `<div class="field" style="margin-top:6px"><label>Search with <span class="hint">only sources that are ready to use are listed. Tick as many as you like</span></label>
    <div class="checks wide">${ready.map((x) => `<label class="check" title="${esc(x.note)}"><input type="checkbox" name="sources" value="${x.id}" ${f.sources.includes(x.id) ? "checked" : ""}><span>${esc(x.name)}${note(x) ? ` <span class="hint">(${esc(note(x))})</span>` : ""}</span></label>`).join("")}</div>
    <div class="row" style="margin-top:16px;gap:8px"><span class="small muted">Quick pick:</span><button type="button" class="btn small" data-srcset="all">All boards</button><button type="button" class="btn small" data-srcset="free">Free, no key</button><button type="button" class="btn small" data-srcset="keyed">Only my keyed ones</button></div>
    ${f.sources.includes("web") ? webPickerHTML() : ""}
  </div>`;
}

view("jobs", "Jobs", (main, params) => {
  if (params.get("tab")) S.ui.jobsTab = params.get("tab");
  const f = S.ui.searchForm ||= searchDefaults();
  if (!S.results.jobs && S.ui.lastSearch) S.results.jobs = { ...S.ui.lastSearch, status: {}, dropped: {}, restored: true };
  const tab = S.ui.jobsTab;
  main.innerHTML = `${pageHead("Jobs", "Currently open postings from many boards. Expired and old postings are dropped, the best matches are opened to confirm they are still live, and each job shows how it pays, what it pays, a seven-part fit score and red flags.")}
  <div class="tabs" role="tablist"><button role="tab" aria-selected="${tab !== "saved" && tab !== "hidden" && tab !== "studios"}" data-jt="results">Search</button><button role="tab" aria-selected="${tab === "studios"}" data-jt="studios">Agencies &amp; studios</button><button role="tab" aria-selected="${tab === "hidden"}" data-jt="hidden">Hidden opportunities</button><button role="tab" aria-selected="${tab === "saved"}" data-jt="saved">Saved (${S.savedJobs.items.length})</button></div>
  ${tab === "studios" ? studiosHTML() : tab === "hidden" ? hiddenHTML() : tab === "saved" ? `<div id="savedList">${jobSplitHTML("saved", S.savedJobs.items, "No saved jobs yet.")}</div>` : `
  <form class="card" id="searchForm">
    <div class="jf-search">
      <input type="text" name="queries" value="${esc(f.queries)}" aria-label="Search for (comma-separated)" placeholder="Job titles, comma-separated">
      <input type="text" name="location" value="${esc(f.location)}" aria-label="Location" placeholder="Location (optional)">
      <button class="btn primary" type="submit">Search</button>
    </div>
    <details id="searchOpts" ${S.ui.searchOpen ? "open" : ""}><summary class="small">Search options</summary>
      <div class="row" style="margin:12px 0 8px">
        <label class="check"><input type="checkbox" name="remoteOnly" ${f.remoteOnly ? "checked" : ""}>Remote only</label>
        <label class="check" title="Also searches “freelance …” and “contract …” versions of your searches, and keeps agency, studio and staffing-firm postings. Use the Posted by filter on the results to narrow to agencies."><input type="checkbox" name="gigs" ${f.gigs ? "checked" : ""}>Include agencies &amp; short-term gigs</label>
        <label class="check posted-within">Posted within <select name="maxAgeDays" class="select-sm">${[3, 7, 14, 30, 60].map((d) => `<option value="${d}" ${+f.maxAgeDays === d ? "selected" : ""}>${d} days</option>`).join("")}</select></label>
      </div>
      ${searchSourcesHTML(f)}
      <label>Job types <span class="hint">none checked = all</span></label><div class="checks">${JOB_TYPES.filter((t) => t !== "Unspecified").map((t) => `<label class="check"><input type="checkbox" name="types" value="${t}" ${f.types.includes(t) ? "checked" : ""}>${t}</label>`).join("")}</div>
      <div class="row" style="margin-top:12px"><button class="btn ghost small" type="button" id="resetSearch">Reset to focus</button></div>
    </details>
  </form>
  ${agencyPanelHTML(f)}
  <div style="margin-top:14px">${slotHTML("jobs")}</div>`}`;

  $$("[data-jt]", main).forEach((b) => b.addEventListener("click", () => { S.ui.jobsTab = b.dataset.jt; history.replaceState(null, "", "#/jobs"); rerender(); }));
  bindJobActions(main);
  if (tab === "saved") recheckSaved();
  if (tab === "hidden") { bindHidden(main); return; }
  if (tab === "studios") { bindStudios(main); return; }
  const form = $("#searchForm");
  if (!form) return;
  form.addEventListener("change", () => {
    const fd = new FormData(form);
    Object.assign(f, { queries: fd.get("queries"), location: fd.get("location"), remoteOnly: !!fd.get("remoteOnly"), gigs: !!fd.get("gigs"), maxAgeDays: fd.get("maxAgeDays"), types: fd.getAll("types"), sources: fd.getAll("sources") });
  });
  form.addEventListener("change", (e) => { if (e.target.name === "sources" && e.target.value === "web") rerender(); });
  $$("[data-srcset]", form).forEach((b) => b.addEventListener("click", () => {
    const mode = b.dataset.srcset;
    const ready = (S.status.sources || []).filter((x) => x.active && x.enabled !== false && x.id !== "web");
    f.sources = [...ready.filter((x) => mode === "all" || (mode === "free" ? !x.keyed : x.keyed)).map((x) => x.id), ...(f.sources.includes("web") ? ["web"] : [])];
    rerender();
  }));
  form.addEventListener("input", (e) => { if (e.target.name === "queries" || e.target.name === "location") f[e.target.name] = e.target.value; });
  form.addEventListener("submit", (e) => { e.preventDefault(); form.dispatchEvent(new Event("change")); if (!f.sources.length) return toast("Pick at least one source.", "bad"); runSearch(); });
  $("#resetSearch").addEventListener("click", () => { S.ui.searchForm = searchDefaults(); rerender(); });
  $("#searchOpts").addEventListener("toggle", (e) => { S.ui.searchOpen = e.target.open; });
});

slots.jobs = {
  empty: () => `<div class="card empty">Search to see open jobs. Free sources work without any keys.</div>`,
  render: (r) => {
    const fl = S.ui.jf ||= jfDefaults();
    const srcs = [...new Set(r.jobs.map((j) => j.source))];
    const st = Object.entries(r.status || {});
    const platTally = {}; for (const j of r.jobs) for (const n of platformsOf(j)) platTally[n] = (platTally[n] || 0) + 1;
    const platCounts = Object.entries(platTally).sort((a, b) => b[1] - a[1]);
    return `<details class="card jf-filters" ${S.ui.jfOpen ? "open" : ""}><summary><b>Filters</b><span class="muted small">${r.jobs.length} open jobs</span></summary>
      <div class="row small" style="margin:12px 0 8px"><b>${r.jobs.length} open jobs</b><span class="muted">${r.restored ? `from your last search (${ago(r.at)}). Search again for fresh results.` : `searched ${r.total ?? "?"} postings · dropped ${r.dropped?.stale || 0} old, ${r.dropped?.expired || 0} expired, ${r.dropped?.closed || 0} closed, ${r.dropped?.offTopic || 0} off-topic`}</span></div>
      ${r.restored ? (r.freshened === "checking" ? `<p class="small muted"><span class="spinner" style="display:inline-block;width:12px;height:12px;border-width:2px;vertical-align:-2px;margin-right:6px"></span>Opening these postings again to make sure they are still live…</p>` : r.freshened === "done" ? `<p class="small muted">Re-checked just now${r.closedRemoved ? `: removed ${r.closedRemoved} posting${r.closedRemoved > 1 ? "s" : ""} that closed since your last search` : ": the top matches are all still open"}.</p>` : "") : r.verified ? `<p class="small muted">The top ${r.verified} matches were opened just now to confirm they are still accepting applications${r.dropped?.closed ? `; ${r.dropped.closed} that had closed were removed` : ""}.</p>` : ""}
      ${st.length ? `<div class="chips" style="margin-bottom:10px">${st.map(([id, s]) => `<span class="chip ${s.ok ? "" : "bad"}" title="${esc(s.error || "")}">${esc((S.status.sources.find((x) => x.id === id) || {}).name || id)}: ${s.ok ? s.count : `failed${s.error ? ` (${esc(String(s.error).slice(0, 90))})` : ""}`}</span>`).join("")}</div>` : ""}
      ${st.some(([, s]) => !s.ok) ? `<p class="small muted">Failed sources are usually temporary (site down or rate limit). Hover a red chip for the reason.</p>` : ""}
      <div class="grid cols-4" id="jobFilters">
        <div class="field"><label>Type</label><select data-f="type"><option value="">All types</option>${JOB_TYPES.map((t) => `<option ${fl.type === t ? "selected" : ""}>${t}</option>`).join("")}</select></div>
        <div class="field"><label>Remote</label><select data-f="remote"><option value="">Any</option><option value="remote" ${fl.remote === "remote" ? "selected" : ""}>Remote</option><option value="onsite" ${fl.remote === "onsite" ? "selected" : ""}>On-site / hybrid</option></select></div>
        <div class="field"><label>Where <span class="hint">affects rates</span></label><select data-f="region">${[["", "Anywhere"], ["us", "US only"], ["abroad", "Abroad (incl. remote anywhere)"], ["global", "Remote, open to anywhere"], ["unknown", "Location unclear"]].map(([v, l]) => `<option value="${v}" ${fl.region === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <div class="field"><label>Posted by</label><select data-f="employer">${[["", "Anyone"], ["agencies", "Agencies, studios & staffing"], ["agency", "Creative agencies / studios"], ["staffing", "Staffing & recruiters"], ["direct", "Direct employers"]].map(([v, l]) => `<option value="${v}" ${fl.employer === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <div class="field"><label>Platform <span class="hint">where it's listed</span></label><select data-f="platform"><option value="">All platforms</option>${platCounts.map(([n, c]) => `<option value="${esc(n)}" ${fl.platform === n ? "selected" : ""}>${esc(n)} (${c})</option>`).join("")}</select></div>
        <div class="field"><label>Source</label><select data-f="source"><option value="">All sources</option>${srcs.map((s) => `<option ${fl.source === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></div>
        <div class="field"><label>Sort</label><select data-f="sort"><option value="fit">Best fit</option><option value="new" ${fl.sort === "new" ? "selected" : ""}>Newest</option></select></div>
        <div class="field"><label>Highest level to show</label><select data-f="maxLevel"><option value="any">Any level</option>${LEVELS.filter((l) => l.rank >= 1 && l.rank <= 5).map((l) => `<option value="${l.id}" ${fl.maxLevel === l.id ? "selected" : ""}>${{ entry: "Entry / junior only", mid: "Up to mid-level (hide senior+)", senior: "Up to senior (hide lead+)", lead: "Up to lead (hide directors+)", director: "Up to director (hide VP+)" }[l.id]}</option>`).join("")}</select></div>
        <div class="field"><label>Posted within</label><select data-f="within"><option value="0">Any</option>${[1, 3, 7, 14, 30].map((d) => `<option value="${d}" ${+fl.within === d ? "selected" : ""}>${d} day${d > 1 ? "s" : ""}</option>`).join("")}</select></div>
        <div class="field"><label>Minimum fit: <span id="minFitV">${fl.minFit}</span></label><input type="range" min="0" max="90" step="5" value="${fl.minFit}" data-f="minFit" style="--p:${(fl.minFit / 90) * 100}%"></div>
        <div class="field"><label>Level options</label><div><label class="check" style="margin:0 0 4px"><input type="checkbox" data-f="hideIntern" ${fl.hideIntern ? "checked" : ""}>Hide internships</label><label class="check" style="margin:0" title="Many postings never state a level. Untick to hide them."><input type="checkbox" data-f="showUnknown" ${fl.showUnknown ? "checked" : ""}>Include jobs that don't say</label></div></div>
        <div class="field" style="grid-column:span 2"><label>Filter text</label><input type="search" data-f="text" value="${esc(fl.text)}" placeholder="${esc(fh("filter"))}"></div>
      </div>
    </details>
    <div class="row" style="margin:10px 0"><span class="small muted" id="shownCount"></span><span class="grow"></span><button class="btn small" id="verifyAll">Re-check all shown</button></div>
    <div id="jobList"></div>`;
  },
  bind: (el, r) => {
    freshenOnce(r, "lastSearch", "jobs");
    $(".jf-filters", el).addEventListener("toggle", (e) => { S.ui.jfOpen = e.target.open; });
    const draw = () => {
      const js = filteredJobs(r.jobs);
      const hiddenByLevel = filteredJobs(r.jobs, { ignoreLevel: true }).length - js.length;
      $("#shownCount", el).textContent = `Showing ${Math.min(js.length, 100)} of ${js.length}${hiddenByLevel > 0 ? ` · ${hiddenByLevel} hidden by seniority` : ""}`;
      $("#jobList", el).innerHTML = jobSplitHTML("results", js, "No jobs match these filters.");
    };
    jfRedraw.results = draw;
    const fl = S.ui.jf;
    $("#jobFilters", el).addEventListener("input", (e) => {
      const k = e.target.dataset.f;
      if (!k) return;
      fl[k] = e.target.type === "checkbox" ? e.target.checked : ["minFit", "within"].includes(k) ? Number(e.target.value) : e.target.value;
      if (k === "minFit") $("#minFitV", el).textContent = e.target.value;
      draw();
    });
    $("#verifyAll", el).addEventListener("click", () => {
      const js = filteredJobs(r.jobs).slice(0, 60);
      if (js.length > 20 && !confirm(`Check ${js.length} postings? It takes about ${Math.ceil(js.length / 6) * 3} seconds.`)) return;
      verifyJobs(js);
    });
    draw();
  },
};

// ================= Companies =================
view("companies", "Companies", (main, params) => {
  if (params.get("c")) { S.ui.company = params.get("c"); S.ui.companyRole = params.get("role") || ""; }
  const cached = Object.values(S.companies || {}).sort((a, b) => new Date(b.fetchedAt) - new Date(a.fetchedAt));
  main.innerHTML = `${pageHead("Company check", `Before you apply: ratings from Glassdoor, Indeed and others (with links), how they treat contractors, pay, interview process, recent layoffs or news, and red flags. ${AiName()} searches the web; results are cached for 14 days.`)}
  ${S.status.ai?.webSearch === false ? `<div class="notice info" style="margin-bottom:14px"><div class="grow">Company check needs web search. Pick a search provider (and add its key if it needs one) in Settings. Earlier results still show below.</div><a class="btn small" href="#/settings">Settings</a></div>` : ""}
  <div class="card co-form"><div class="grid cols-3">
    <div class="field"><label>Company</label><input type="text" id="coName" value="${esc(S.ui.company || "")}" placeholder="e.g. Buck, Duolingo"></div>
    <div class="field"><label>Role <span class="hint">optional</span></label><input type="text" id="coRole" value="${esc(S.ui.companyRole || "")}"></div>
    <div class="field" style="grid-column:1 / -1"><label>Company website <span class="hint">optional: I read its About / Values pages myself, as well as or instead of searching</span></label><div class="row" style="flex-wrap:nowrap"><input type="text" id="coUrl" value="${esc(S.ui.companyUrl || "")}" placeholder="acme.com"><label class="check" style="margin:0;white-space:nowrap"><input type="checkbox" id="coSiteOnly" ${S.ui.companySiteOnly ? "checked" : ""}>Only these pages</label></div>
      <input type="text" id="coLi" style="margin-top:14px" value="${esc(S.ui.companyLinkedin || "")}" placeholder="linkedin.com/company/acme (optional, for companies without a site)"></div>
    <div style="grid-column:1 / -1">${webPickerHTML()}</div>
    <div class="field" style="align-self:end"><div class="row" style="gap:22px"><button class="btn primary" id="coRun"><span class="ai-dot"></span>Research</button><label class="check" style="margin:0"><input type="checkbox" id="coFresh">Ignore cache</label></div></div>
  </div></div>
  <div style="margin-top:14px">${slotHTML("company")}</div>
  ${cached.length ? `<div class="card" style="margin-top:14px"><h2>Researched before</h2><div class="chips">${cached.map((c) => `<button class="chip" data-co="${esc(c.data?.company || "")}">${esc(c.data?.company || "?")} <span class="faint">${ago(c.fetchedAt)}</span></button>`).join("")}</div></div>` : ""}`;
  const run = (refresh) => {
    const company = $("#coName").value.trim();
    if (!company) return toast("Enter a company name.", "bad");
    S.ui.company = company;
    S.ui.companyRole = $("#coRole").value.trim();
    S.ui.companyUrl = $("#coUrl").value.trim(); S.ui.companyLinkedin = $("#coLi").value.trim(); S.ui.companySiteOnly = $("#coSiteOnly").checked;
    runAI("company", "companyResearch", { company, role: S.ui.companyRole, refresh, companyUrl: S.ui.companyUrl, linkedinUrl: S.ui.companyLinkedin, siteOnly: !!(S.ui.companySiteOnly && (S.ui.companyUrl || S.ui.companyLinkedin)) }, {
      label: `Researching ${company} across review sites and news…`, expect: 90,
      onDone: async () => { S.companies = (await api("GET", "/api/state/companies").catch(() => S.companies)) || {}; },
    });
  };
  $("#coRun").addEventListener("click", () => run($("#coFresh").checked));
  main.addEventListener("click", (e) => {
    const c = e.target.closest("[data-co]");
    if (!c) return;
    const hit = Object.values(S.companies).find((x) => x.data?.company === c.dataset.co);
    if (hit) { S.results.company = { ...hit, cached: true }; delete S.errors.company; $("#coName").value = c.dataset.co; refreshSlot("company"); }
  });
  if (params.get("c") && !S.results.company?.data?.company?.toLowerCase().includes(params.get("c").toLowerCase())) {
    const hit = Object.entries(S.companies).find(([k]) => k === params.get("c").toLowerCase().replace(/[^a-z0-9+#./ ]+/g, " ").replace(/\s+/g, " ").trim());
    if (hit) S.results.company = { ...hit[1], cached: true };
  }
});

slots.company = {
  render: (r) => {
    const d = r.data || {};
    if (d.raw) return `<div class="card"><p class="small muted">${AiName()}'s notes (couldn't be structured):</p><div class="out-block" contenteditable="true">${esc(d.raw)}</div>${sourcesHTML(r.sources)}</div>`;
    return `${siteNoticeHTML(r)}<div class="card"><div class="card-head"><h2>${esc(d.company)}</h2><span class="muted small">${esc([d.industry, d.size, d.headquarters].filter(Boolean).join(" · "))}</span><span class="spacer"></span><span class="badge">${r.cached ? `cached ${ago(r.fetchedAt)}` : "fresh"}</span></div>
      <p contenteditable="true">${esc(d.oneLiner)}</p>
      ${d.ratings?.length ? `<div class="table-wrap"><table><thead><tr><th>Source</th><th>Rating</th><th>Reviews</th></tr></thead><tbody>${d.ratings.map((x) => `<tr><td>${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.source)}</a>` : esc(x.source)}</td><td><b>${esc(x.rating)}</b></td><td>${esc(x.reviews)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted small">No ratings found.</p>`}
      <div class="grid cols-2" style="margin-top:12px"><div><h4>Pros</h4>${editableList(d.pros)}</div><div><h4>Cons</h4>${editableList(d.cons)}</div></div>
      ${d.redFlags?.length ? `<h4 style="margin-top:12px">Red flags</h4>${d.redFlags.map((x) => `<div class="flag warn">${esc(x)}</div>`).join("")}` : ""}
      <div class="grid cols-2" style="margin-top:12px">
        <div><h4>Contractors & freelancers</h4><p contenteditable="true">${esc(d.contractorExperience)}</p></div>
        <div><h4>Pay</h4><p contenteditable="true">${esc(d.payInsights)}</p></div>
        <div><h4>Interview process</h4><p contenteditable="true">${esc(d.interviewProcess)}</p></div>
        <div><h4>Creative culture</h4><p contenteditable="true">${esc(d.creativeCulture)}</p></div>
      </div>
      ${d.recentNews?.length ? `<h4>Recent news</h4>${editableList(d.recentNews)}` : ""}
      <hr><h4>Verdict</h4><p contenteditable="true"><b>${esc(d.verdict)}</b></p>
      ${sourcesHTML(r.sources)}</div>`;
  },
};
function sourcesHTML(src) {
  return src?.length ? `<details style="margin-top:10px"><summary class="small" style="cursor:pointer">${src.length} sources</summary><ul class="plain small">${src.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title || s.url)}</a></li>`).join("")}</ul></details>` : "";
}

// ================= Target companies =================
const commitTargets = () => api("PUT", "/api/state/target-companies", S.targets).catch((e) => toast(e.message, "bad"));
const VERDICT_CLASS = { strong: "good", good: "good", possible: "info", stretch: "warn", "long shot": "bad", unclear: "" };

function targetFitHTML(t) {
  const a = t.analysis;
  if (!a) return "";
  const d = a.data || {};
  const li = (q) => `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q)}`;
  const c = a.contacts || { leads: [], connections: [] };
  return `<div class="fit-out" style="margin-top:12px">
    <div class="row" style="gap:10px;flex-wrap:wrap"><span class="badge ${VERDICT_CLASS[d.verdict] || ""}" style="font-size:.9rem">${esc(d.verdict || "unclear")}</span>${d.score != null ? `<b>${Math.round(d.score)}/100</b>` : `<span class="muted small">no score: not enough evidence</span>`}<span class="muted small">confidence: ${esc(d.confidence || "low")} · ${ago(a.fetchedAt)}</span></div>
    <p>${esc(d.summary)}</p>
    ${d.whatTheyHireFor && !/^not found$/i.test(d.whatTheyHireFor) ? `<h4>What they hire for</h4><p class="small">${esc(d.whatTheyHireFor)}</p>` : ""}
    <div class="grid cols-2">
      <div><h4>Where you're strong</h4>${(d.strengths || []).length ? `<ul class="plain small">${d.strengths.map((s) => `<li><b>${esc(s.point)}</b><div class="muted">${esc(s.evidence)}</div></li>`).join("")}</ul>` : `<p class="small muted">Nothing clearly shown in the data supplied.</p>`}</div>
      <div><h4>Gaps</h4>${(d.gaps || []).length ? `<ul class="plain small">${d.gaps.map((g) => `<li>${sevBadge(g.severity)} <b>${esc(g.gap)}</b><div class="muted">${esc(g.howToClose)}</div></li>`).join("")}</ul>` : `<p class="small muted">No clear gaps found.</p>`}</div>
    </div>
    ${(d.bestEntryPoints || []).length ? `<h4>Best ways in</h4><ul class="plain small">${d.bestEntryPoints.map((e) => `<li><b>${esc(e.role)}</b>: ${esc(e.why)}</li>`).join("")}</ul>` : ""}
    <h4>Who could help</h4>
    ${c.leads.length || c.connections.length ? `<p class="small"><b>You already know:</b> ${[...c.leads.map((l) => `${esc(l.name)}${l.title ? ` (${esc(l.title)})` : ""}`), ...c.connections.map((x) => `${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a>` : esc(x.name)}${x.position ? ` (${esc(x.position)})` : ""}`)].join(", ")}. <a href="#/networking">Open Networking</a></p>` : `<p class="small muted">Nobody in your leads or imported connections works here yet.</p>`}
    ${(d.peopleToReach || []).length ? `<ul class="plain small">${d.peopleToReach.map((p) => `<li><b>${esc(p.whoToLookFor)}</b>: ${esc(p.why)} <a href="${esc(li(p.howToFind))}" target="_blank" rel="noopener">Search on LinkedIn ↗</a>${p.firstMessageIdea ? `<div class="muted">Opener idea: ${esc(p.firstMessageIdea)}</div>` : ""}</li>`).join("")}</ul>` : ""}
    ${(d.nextSteps || []).length ? `<h4>Next steps</h4><ol class="small">${d.nextSteps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` : ""}
    <details style="margin-top:8px"><summary class="small" style="cursor:pointer">What this was based on</summary>
      <p class="small"><b>Used:</b> ${esc((d.dataUsed || []).join("; ") || "nothing beyond your profile")}</p>
      ${(d.dataMissing || []).length ? `<p class="small"><b>Missing (would sharpen it):</b> ${esc(d.dataMissing.join("; "))}</p>` : ""}
      ${a.noWeb ? `<p class="small muted">Web search wasn't available, so nothing was looked up online.</p>` : ""}
      ${sourcesHTML(a.sources)}</details>
  </div>`;
}

view("targets", "Target companies", (main) => {
  const items = S.targets.items ||= [];
  const f = S.ui.tgDraft ||= { name: "", role: "", url: "", linkedin: "", notes: "" };
  const mySite = S.ui.tfMySite !== false;
  main.innerHTML = `${pageHead("Target companies", "Keep a list of places you want to work. For any of them, get an honest read on how well you fit, what's missing, and who to reach out to. It uses your resume, profile, and optionally your own site, plus whatever the app already knows about the company and your network.")}
  <div class="card"><h2>Add a company</h2><form id="tgForm"><div class="grid cols-3">
    <div class="field"><label>Company</label><input type="text" name="name" value="${esc(f.name)}" placeholder="e.g. Buck, Duolingo" required></div>
    <div class="field"><label>Role or area <span class="hint">optional</span></label><input type="text" name="role" value="${esc(f.role)}" placeholder="e.g. Motion designer"></div>
    <div class="field"><label>Company website <span class="hint">optional</span></label><input type="text" name="url" value="${esc(f.url)}" placeholder="acme.com"></div>
    <div class="field"><label>Company LinkedIn page <span class="hint">optional</span></label><input type="text" name="linkedin" value="${esc(f.linkedin)}" placeholder="linkedin.com/company/acme"></div>
    <div class="field" style="grid-column:span 2"><label>Why them? <span class="hint">optional, your words</span></label><input type="text" name="notes" value="${esc(f.notes)}" placeholder="What draws you to them"></div>
  </div><div class="row"><button class="btn primary" type="submit">Add to my list</button></div></form></div>
  <div class="card solo" style="margin-top:14px"><label class="check" style="margin:0"><input type="checkbox" id="tgMySite" ${mySite ? "checked" : ""}>Also read my own site or portfolio when checking fit <span class="hint">uses the first non-LinkedIn link in your Profile</span></label>${webPickerHTML()}</div>
  <div class="stack" style="margin-top:14px">${items.length ? items.map((t) => `<div class="card" data-tg="${esc(t.id)}">
      <div class="card-head"><h2>${esc(t.name)}${t.role ? ` <span class="muted small">· ${esc(t.role)}</span>` : ""}</h2>
        <div class="row" style="gap:6px"><button class="btn small primary" data-tgfit="${esc(t.id)}"><span class="ai-dot"></span>${t.analysis ? "Re-check my fit" : "Check my fit"}</button><a class="btn small ghost" href="#/companies?c=${encodeURIComponent(t.name)}&role=${encodeURIComponent(t.role || "")}">Company check</a><button class="btn small ghost danger" data-tgdel="${esc(t.id)}">Remove</button></div></div>
      ${t.notes ? `<p class="small muted" style="margin:0">${esc(t.notes)}</p>` : ""}
      <div data-slot="tf:${esc(t.id)}"></div>${S.pending[`tf:${t.id}`] ? "" : targetFitHTML(t)}
    </div>`).join("") : `<div class="card empty">No companies yet. Add the ones you'd love to work for.</div>`}</div>`;
  fillSlots(main);
  $("#tgForm").addEventListener("input", (e) => { f[e.target.name] = e.target.value; });
  $("#tgForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = f.name.trim();
    if (!name) return;
    if (items.some((t) => t.name.toLowerCase() === name.toLowerCase() && (t.role || "").toLowerCase() === f.role.trim().toLowerCase())) return toast("That company is already on your list.", "bad");
    items.unshift({ id: uid(), name, role: f.role.trim(), url: f.url.trim(), linkedin: f.linkedin.trim(), notes: f.notes.trim(), addedAt: new Date().toISOString(), analysis: null });
    S.ui.tgDraft = null;
    commitTargets();
    rerender();
  });
  $("#tgMySite").addEventListener("change", (e) => { S.ui.tfMySite = e.target.checked; });
  main.addEventListener("click", (e) => {
    const del = e.target.closest("[data-tgdel]");
    if (del) { const t = items.find((x) => x.id === del.dataset.tgdel); if (t && confirm(`Remove ${t.name} from your list?`)) { S.targets.items = items.filter((x) => x !== t); commitTargets(); rerender(); } return; }
    const b = e.target.closest("[data-tgfit]");
    if (!b) return;
    const t = items.find((x) => x.id === b.dataset.tgfit);
    if (!t) return;
    runAI(`tf:${t.id}`, "targetFit", { company: t.name, role: t.role, notes: t.notes, companyUrl: t.url, linkedinUrl: t.linkedin, checkMySite: S.ui.tfMySite !== false }, {
      label: `Checking your fit for ${t.name}…`, expect: 90,
      onDone: async (r) => { t.analysis = r; await commitTargets(); rerender(); },
    });
  });
});

// ================= Networking =================
const CHANNELS = [["LinkedIn connection note", 300], ["LinkedIn message", 1900], ["Email", 0], ["Instagram / X DM", 600], ["Slack / Discord DM", 600]];
const channelLimit = (ch) => (CHANNELS.find(([c]) => c === ch) || [0, 0])[1] || (/connection/i.test(ch) ? 300 : 0);

function searchLink(q) {
  const w = (q.where || "").toLowerCase();
  if (w.includes("google")) return `https://www.google.com/search?q=${encodeURIComponent(q.query)}`;
  if (w.includes("linkedin")) return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q.query)}`;
  return "";
}

// ----- Leads: data helpers -----
const RELATIONSHIPS = ["Friend / close contact", "Former colleague", "Classmate / alumni", "Met in person", "LinkedIn connection", "Community member", "Mutual connection", "Cold (no link yet)"];
const LEAD_STATUSES = ["new", "researching", "reached out", "replied", "talking", "referred", "dormant", "dead"];
const LEAD_STATUS_LABEL = { new: "New", researching: "Researching", "reached out": "Reached out", replied: "Replied", talking: "In conversation", referred: "Referred / intro'd", dormant: "Gone quiet", dead: "Dead end" };
const LEAD_STATUS_CLASS = { new: "", researching: "", "reached out": "info", replied: "accent", talking: "accent", referred: "good", dormant: "warn", dead: "bad" };
const ROLE_TYPES = ["auto", "hiring manager", "team member", "recruiter", "peer in field", "leader", "other"];
const CONTACT_TYPES = [["sent", "I sent a message", "reached out"], ["reply", "They replied", "replied"], ["chat", "We talked (call, coffee, video)", "talking"], ["intro", "They introduced me to someone", "referred"], ["referral", "They referred me", "referred"], ["note", "Just a note", ""]];
const RATING_LABEL = { good: "Good lead", maybe: "Maybe", not: "Not a fit" };

const leadQ = (l) => S.net?.quality?.[l.id] || { score: 0, tier: "—", reasons: [], jobs: [], nextStep: "", roleType: "other" };
const isLeadDue = (l) => !!l.nextActionAt && l.nextActionAt <= today() && l.rating !== "not" && !["dead", "dormant"].includes(l.status);
const leadKey = (p) => `${String(p.name || "").trim().toLowerCase()}|${String(p.company || "").trim().toLowerCase()}`;
const cleanUrl = (u) => String(u || "").toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/, "");
const findLead = (p) => S.leads.items.find((l) => (p.url && l.url && cleanUrl(l.url) === cleanUrl(p.url)) || leadKey(l) === leadKey(p));

async function refreshNet() {
  const j = S.ui.job || {};
  S.net = await api("POST", "/api/network/overview", { job: { id: j.id, title: j.title, company: j.company }, search: S.ui.connSearch || "" });
  return S.net;
}

// Save leads right away, recompute quality and the company map, redraw.
async function commitLeads({ redraw = true } = {}) {
  try {
    await save("leads", true);
    await refreshNet();
  } catch (e) {
    toast(`Couldn't save: ${e.message}`, "bad");
  }
  if (redraw) rerender();
  else renderNav();
}

function addLead(p) {
  const existing = findLead(p);
  if (existing) return existing;
  const lead = {
    id: uid(), name: "", title: "", company: "", url: "", email: "", relationship: "LinkedIn connection", roleType: "auto", status: "new", rating: "",
    howKnow: "", notes: "", tags: [], source: "manual", nextAction: "", nextActionAt: "", lastContactAt: "", interactions: [], plan: null, createdAt: new Date().toISOString(), ...p,
  };
  S.leads.items.unshift(lead);
  return lead;
}

function logInteraction(lead, { type, note = "", at = today() }) {
  const def = CONTACT_TYPES.find(([t]) => t === type);
  (lead.interactions ||= []).unshift({ at, type: def ? def[1] : type, note });
  if (type !== "note") lead.lastContactAt = at;
  if (def?.[2]) {
    // Status only moves forward from logging; you can still set it by hand.
    const order = LEAD_STATUSES.indexOf(def[2]), cur = LEAD_STATUSES.indexOf(lead.status);
    if (order > cur || ["dormant", "dead"].includes(lead.status)) lead.status = def[2];
  }
  if (type === "sent") { lead.nextActionAt = addDays(7); lead.nextAction = "Follow up if no reply"; }
  if (type === "reply") { lead.nextActionAt = addDays(1); lead.nextAction = "Reply and suggest a short chat"; }
  if (type === "chat" || type === "referral" || type === "intro") { lead.nextActionAt = addDays(1); lead.nextAction = "Send a thank-you"; }
}

function logContactDialog(lead, preset = "sent", note = "") {
  dialog(`<form method="dialog"><div class="dlg-body"><h2>Log contact with ${esc(lead.name)}</h2>
    <div class="field"><label>What happened</label><select name="type">${CONTACT_TYPES.map(([v, l]) => `<option value="${v}" ${v === preset ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div class="field"><label>When</label><input type="date" name="at" value="${today()}"></div>
    <div class="field"><label>Note <span class="hint">what was said, what they suggested</span></label><textarea name="note">${esc(note)}</textarea></div>
    <p class="small muted">Logging updates the lead's status and sets the next reminder (a follow-up 7 days after you send a message).</p>
  </div><div class="dlg-foot"><span class="grow"></span><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" value="save">Log it</button></div></form>`, {
    onOpen: (dlg) => {
      const f = $("form", dlg);
      f.addEventListener("submit", () => {
        logInteraction(lead, { type: f.type.value, note: f.note.value.trim(), at: f.at.value || today() });
        commitLeads();
        toast("Logged");
      });
    },
  });
}

function editLead(lead = null, preset = {}) {
  const isNew = !lead;
  const l = lead ? clone(lead) : { id: uid(), name: "", title: "", company: "", url: "", email: "", relationship: "Cold (no link yet)", roleType: "auto", status: "new", rating: "", howKnow: "", notes: "", tags: [], source: "manual", nextAction: "", nextActionAt: "", lastContactAt: "", interactions: [], plan: null, createdAt: new Date().toISOString(), ...preset };
  const q = lead ? leadQ(lead) : null;
  dialog(`<form method="dialog"><div class="dlg-body"><h2>${isNew ? "Add a lead" : esc(l.name)}</h2>
    <div class="grid cols-2">
      <div class="field"><label>Name</label><input type="text" name="name" value="${esc(l.name)}" required></div>
      <div class="field"><label>Title</label><input type="text" name="title" value="${esc(l.title)}" placeholder="Motion Lead"></div>
      <div class="field"><label>Company</label><input type="text" name="company" value="${esc(l.company)}" list="leadCompanies"><datalist id="leadCompanies">${[...new Set([...S.tracker.items.map((t) => t.company), ...S.savedJobs.items.map((j) => j.company)].filter(Boolean))].map((c) => `<option value="${esc(c)}">`).join("")}</datalist></div>
      <div class="field"><label>Relationship</label><select name="relationship">${RELATIONSHIPS.map((r) => `<option ${l.relationship === r ? "selected" : ""}>${r}</option>`).join("")}</select></div>
      <div class="field"><label>Their role in hiring <span class="hint">auto reads it from the title${q ? `: ${esc(q.roleType)}` : ""}</span></label><select name="roleType">${ROLE_TYPES.map((r) => `<option ${l.roleType === r ? "selected" : ""}>${r}</option>`).join("")}</select></div>
      <div class="field"><label>Status</label><select name="status">${LEAD_STATUSES.map((s) => `<option value="${s}" ${l.status === s ? "selected" : ""}>${LEAD_STATUS_LABEL[s]}</option>`).join("")}</select></div>
      <div class="field"><label>Profile link</label><input type="url" name="url" value="${esc(l.url)}" placeholder="https://www.linkedin.com/in/…"></div>
      <div class="field"><label>Email</label><input type="email" name="email" value="${esc(l.email)}"></div>
      <div class="field"><label>Your rating</label><select name="rating"><option value="">Not rated</option>${Object.entries(RATING_LABEL).map(([v, t]) => `<option value="${v}" ${l.rating === v ? "selected" : ""}>${t}</option>`).join("")}</select></div>
      <div class="field"><label>Tags <span class="hint">comma separated</span></label><input type="text" name="tags" value="${esc((l.tags || []).join(", "))}" placeholder="SCAD, met at Blend"></div>
    </div>
    <div class="field"><label>How you know them <span class="hint">shared school, project, event, mutual friend</span></label><input type="text" name="howKnow" value="${esc(l.howKnow)}"></div>
    <div class="field"><label>Notes <span class="hint">their work, what you talked about, why this lead is or isn't good</span></label><textarea name="notes">${esc(l.notes)}</textarea></div>
    <div class="grid cols-2"><div class="field"><label>Next action</label><input type="text" name="nextAction" value="${esc(l.nextAction)}" placeholder="Send first note"></div>
      <div class="field"><label>Do it by</label><div class="row" style="flex-wrap:nowrap"><input type="date" name="nextActionAt" value="${esc(l.nextActionAt)}"><button type="button" class="btn small" data-plus="3">+3d</button><button type="button" class="btn small" data-plus="${followUpDays()}" title="Set from the date applied">+${followUpDays()}d</button></div></div></div>
    ${l.interactions?.length ? `<h4>Contact history</h4><ul class="plain small">${l.interactions.map((i) => `<li><b>${fmtDate(i.at)}</b> · ${esc(i.type)}${i.note ? `: ${esc(i.note)}` : ""}</li>`).join("")}</ul>` : ""}
  </div><div class="dlg-foot">${isNew ? "" : `<button type="button" class="btn ghost danger" data-delete>Delete</button>`}<span class="grow"></span><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" value="save">Save</button></div></form>`, {
    onOpen: (dlg) => {
      const f = $("form", dlg);
      $$("[data-plus]", dlg).forEach((b) => b.addEventListener("click", () => (f.nextActionAt.value = addDays(Number(b.dataset.plus)))));
      $("[data-delete]", dlg)?.addEventListener("click", () => {
        if (!confirm(`Delete ${l.name} from your leads?`)) return;
        S.leads.items = S.leads.items.filter((x) => x.id !== l.id);
        dlg.close();
        commitLeads();
      });
      f.addEventListener("submit", () => {
        const fd = Object.fromEntries(new FormData(f));
        Object.assign(l, fd, { tags: csv(fd.tags) });
        const i = S.leads.items.findIndex((x) => x.id === l.id);
        if (i >= 0) S.leads.items[i] = l;
        else {
          const dupe = findLead(l);
          if (dupe) { toast(`${dupe.name} is already a lead.`, "bad"); return; }
          S.leads.items.unshift(l);
        }
        commitLeads();
      });
    },
  });
}

function draftForLead(lead) {
  const q = leadQ(lead);
  const job = q.jobs?.[0];
  const warm = ["Friend / close contact", "Former colleague", "Classmate / alumni", "Met in person"].includes(lead.relationship);
  S.ui.outreach = {
    channel: lead.email && !lead.url ? "Email" : lead.relationship === "Cold (no link yet)" || lead.relationship === "Mutual connection" ? "LinkedIn connection note" : "LinkedIn message",
    stage: lead.status === "reached out" ? "follow-up (no reply)" : lead.status === "talking" ? "ask for a referral (after rapport)" : lead.status === "referred" ? "thank-you after a chat" : "first contact",
    recipient: [lead.name, [lead.title, lead.company].filter(Boolean).join(" at ")].filter(Boolean).join(", "),
    context: [lead.relationship && `Relationship: ${lead.relationship}`, lead.howKnow, lead.notes, lead.interactions?.length ? `History: ${lead.interactions.slice(0, 4).map((i) => `${i.at} ${i.type}${i.note ? ` (${i.note})` : ""}`).join("; ")}` : ""].filter(Boolean).join("\n"),
    goal: lead.plan?.bestAsk || (warm ? "their honest read on the team and whether it's worth applying" : "a 15-minute chat about their team"),
    company: lead.company || "", jobTitle: job?.title || "",
  };
  S.ui.outreachLeadId = lead.id;
  delete S.results.outreach;
  S.ui.netTab = "outreach";
  rerender();
}

function runLeadPlan(lead) {
  S.ui.planFor = lead.id;
  runAI("leadplan", "leadPlan", { leadId: lead.id, job: jobForAI() }, {
    label: `Assessing ${lead.name} and planning the approach…`, expect: 45,
    onDone: async (r) => {
      const l = S.leads.items.find((x) => x.id === r.leadId);
      if (!l) return;
      l.plan = { ...r.data, at: new Date().toISOString() };
      S.ui.openPlan = l.id;
      delete S.results.leadplan;
      await commitLeads({ redraw: currentRoute().id === "networking" });
    },
  });
}

function leadPlanHTML(l) {
  const p = l.plan;
  if (!p) return "";
  const lim = channelLimit(p.openingMessage?.channel || "");
  return `<details class="full plan" ${S.ui.openPlan === l.id ? "open" : ""}><summary><b>Approach plan</b> <span class="small muted">· AI quality read ${Math.round(p.quality?.score ?? 0)}/100 (${esc(p.quality?.tier || "")}) · ${ago(p.at)}</span></summary>
    <p class="small">${esc(p.quality?.reasoning || "")}</p>
    <div class="grid cols-2"><div><h4>How they relate to your targets</h4><p class="small">${esc(p.companyRelation)}</p></div><div><h4>Best thing to ask for</h4><p class="small">${esc(p.bestAsk)}</p></div></div>
    <h4>Steps</h4><ol class="steps small">${(p.approach || []).map((s) => `<li><b>${esc(s.when)}:</b> ${esc(s.step)}${s.detail ? `<div class="muted">${esc(s.detail)}</div>` : ""}</li>`).join("")}</ol>
    <div class="field"><label>Opening message · <span class="hint">${esc(p.openingMessage?.channel || "")} · edit before sending</span></label>${counted(`id="lpMsg-${l.id}" data-plan-msg="${l.id}"`, p.openingMessage?.text || "", lim)}
      <div class="row end"><button class="btn small" data-copy-from="#lpMsg-${l.id}">Copy</button><button class="btn small" data-la="sent">I sent this</button></div></div>
    <div class="field"><label>Follow-up if there's no reply</label>${counted(`id="lpFu-${l.id}" data-plan-fu="${l.id}" style="min-height:70px"`, p.followUp || "")}<div class="row end"><button class="btn small" data-copy-from="#lpFu-${l.id}">Copy</button></div></div>
    <div class="grid cols-3"><div><h4>Talking points</h4>${list(p.talkingPoints)}</div><div><h4>Risks</h4>${list(p.risks)}</div><div><h4>Don't</h4>${list(p.doNot)}</div></div>
  </details>`;
}

function leadCardHTML(l) {
  const q = leadQ(l);
  const due = isLeadDue(l);
  const rate = (v, label) => `<button type="button" class="rate ${v}" data-la="rate:${v}" aria-pressed="${l.rating === v}" title="${RATING_LABEL[v]}">${label}</button>`;
  return `<article class="card job lead ${l.rating === "not" ? "dim" : ""}" data-lead="${esc(l.id)}">
    <div><h3>${esc(l.name)}${l.url ? ` <a class="small" href="${esc(l.url)}" target="_blank" rel="noopener" aria-label="Open profile">↗</a>` : ""}</h3>
      <div class="meta"><span>${esc([l.title, l.company].filter(Boolean).join(" · ") || "No title or company yet")}</span></div>
      <div class="row" style="margin-top:6px;gap:6px"><span class="badge ${LEAD_STATUS_CLASS[l.status] || ""}">${esc(LEAD_STATUS_LABEL[l.status] || l.status)}</span><span class="badge">${esc(l.relationship || "Relationship not set")}</span>${q.roleType && q.roleType !== "other" ? `<span class="badge info">${esc(q.roleType)}</span>` : ""}${(q.jobs || []).map((j) => `<span class="badge ${["applied", "interviewing", "offer"].includes(j.status) ? "good" : "accent"}" title="A job you're pursuing at their company">${esc(j.title)} · ${esc(j.status)}</span>`).join("")}${(l.tags || []).map((t) => `<span class="badge">${esc(t)}</span>`).join("")}</div>
    </div>
    <div class="side">${scoreRing(q.score, true)}<span class="small muted">${esc(q.tier)} quality</span></div>
    <div class="full small"><span class="muted">Why: ${esc((q.reasons || []).join(" · ") || "add a title, company and relationship to score this lead")}</span>${l.notes ? `<div class="notes">${esc(l.notes)}</div>` : ""}</div>
    <div class="full next ${due ? "due" : ""}"><b>${due ? "Due" : "Next"}:</b> ${l.nextAction ? `${esc(l.nextAction)}${l.nextActionAt ? ` <span class="muted">· by ${fmtDate(l.nextActionAt)}</span>` : ""}` : esc(q.nextStep || "")}${l.nextAction && q.nextStep ? `<div class="small muted">Suggested: ${esc(q.nextStep)}</div>` : ""}</div>
    <div class="full row" style="gap:6px">
      <div class="rates" role="group" aria-label="Rate this lead">${rate("good", "Good")}${rate("maybe", "Maybe")}${rate("not", "Not a fit")}</div>
      <select class="mini" data-lstatus aria-label="Status">${LEAD_STATUSES.map((s) => `<option value="${s}" ${l.status === s ? "selected" : ""}>${LEAD_STATUS_LABEL[s]}</option>`).join("")}</select>
      <span class="grow"></span>
      <button class="btn small" data-la="log">Log contact</button>
      <button class="btn small" data-la="draft">Draft message</button>
      <button class="btn small" data-la="plan"><span class="ai-dot"></span>${l.plan ? "Redo plan" : "Assess & plan"}</button>
      <button class="btn small ghost" data-la="edit">Edit</button>
    </div>
    ${leadPlanHTML(l)}
  </article>`;
}

function filteredLeads() {
  const f = S.ui.lf ||= { status: "", rating: "", text: "", sort: "quality", company: "" };
  let ls = S.leads.items.filter((l) => (!f.status || (f.status === "active" ? !["dead", "dormant"].includes(l.status) : l.status === f.status)) && (!f.rating || (f.rating === "unrated" ? !l.rating : f.rating === "hide-not" ? l.rating !== "not" : l.rating === f.rating)) && (!f.company || leadQ(l).companyKey === f.company));
  if (f.text) { const t = f.text.toLowerCase(); ls = ls.filter((l) => `${l.name} ${l.title} ${l.company} ${l.notes} ${(l.tags || []).join(" ")}`.toLowerCase().includes(t)); }
  const by = { quality: (a, b) => leadQ(b).score - leadQ(a).score, due: (a, b) => (a.nextActionAt || "9999").localeCompare(b.nextActionAt || "9999"), recent: (a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""), name: (a, b) => a.name.localeCompare(b.name), company: (a, b) => (a.company || "~").localeCompare(b.company || "~") };
  return [...ls].sort(by[f.sort] || by.quality);
}

function leadsTabHTML() {
  const st = S.net.stats, f = S.ui.lf ||= { status: "", rating: "", text: "", sort: "quality", company: "" };
  const shown = filteredLeads();
  const coName = f.company ? S.net.companies.find((c) => c.key === f.company)?.name : "";
  return `<div class="grid cols-4 lead-stats">
      <div class="card"><div class="stat">${st.leads}</div><div class="stat-label">Leads</div></div>
      <div class="card"><div class="stat">${st.high}</div><div class="stat-label">High quality</div></div>
      <div class="card"><div class="stat" style="color:${st.due ? "var(--bad)" : "inherit"}">${st.due}</div><div class="stat-label">Actions due</div></div>
      <div class="card"><div class="stat">${st.talking}</div><div class="stat-label">In conversation · ${st.waiting} awaiting reply</div></div>
    </div>
    <div class="card toolbar lead-bar" style="margin-top:14px"><div class="row">
      <input type="search" id="lfText" placeholder="Search leads…" value="${esc(f.text)}" style="max-width:260px">
      <select id="lfStatus" class="mini" aria-label="Status"><option value="">Any status</option><option value="active" ${f.status === "active" ? "selected" : ""}>Active (not dead or quiet)</option>${LEAD_STATUSES.map((s) => `<option value="${s}" ${f.status === s ? "selected" : ""}>${LEAD_STATUS_LABEL[s]}</option>`).join("")}</select>
      <select id="lfRating" class="mini" aria-label="Rating"><option value="">Any rating</option>${[["good", "Good leads"], ["maybe", "Maybe"], ["not", "Not a fit"], ["unrated", "Not rated yet"], ["hide-not", "Hide “not a fit”"]].map(([v, l]) => `<option value="${v}" ${f.rating === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <select id="lfSort" class="mini" aria-label="Sort">${[["quality", "Best quality first"], ["due", "Next action date"], ["recent", "Recently added"], ["company", "Company"], ["name", "Name"]].map(([v, l]) => `<option value="${v}" ${f.sort === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      ${coName ? `<span class="chip">At ${esc(coName)}<button id="lfCoClear" aria-label="Clear company filter">✕</button></span>` : ""}
      <span class="grow"></span><span class="tool-btns"><button class="btn" id="leadCsv">Export CSV</button><button class="btn primary" id="leadAdd">+ Add lead</button></span>
    </div></div>
    <div style="margin-top:14px">${slotHTML("leadplan")}</div>
    ${!S.leads.items.length ? `<div class="card empty">No leads yet. Add people you know by hand, or import your LinkedIn connections and Career Copilot will pick out the ones at companies you're pursuing.<div class="row" style="justify-content:center;margin-top:12px"><button class="btn primary" data-nt="connections">Find leads in my LinkedIn connections</button></div></div>`
      : shown.length ? `<div class="stack" id="leadList">${shown.map(leadCardHTML).join("")}</div>` : `<div class="card empty">No leads match these filters.</div>`}
    <p class="small muted" style="margin-top:12px">Quality (0–100) adds up four things: how warm the relationship is, whether they're at a company you're pursuing, how much say they have in hiring, and whether the conversation is moving. Your rating adjusts it; “Not a fit” caps it. “Assess & plan” gets a second opinion from the AI.</p>`;
}

function bindLeadsTab(main) {
  const f = S.ui.lf;
  const redrawList = () => { const box = $("#leadList", main); const shown = filteredLeads(); if (box) { box.innerHTML = shown.map(leadCardHTML).join("") || `<div class="card empty">No leads match these filters.</div>`; initCounters(box); } else rerender(); };
  $("#lfText", main)?.addEventListener("input", debounce((e) => { f.text = e.target.value; redrawList(); }, 200));
  for (const [id, k] of [["lfStatus", "status"], ["lfRating", "rating"], ["lfSort", "sort"]]) $(`#${id}`, main)?.addEventListener("change", (e) => { f[k] = e.target.value; rerender(); });
  $("#lfCoClear", main)?.addEventListener("click", () => { f.company = ""; rerender(); });
  $("#leadAdd", main).addEventListener("click", () => editLead());
  $("#leadCsv", main).addEventListener("click", () => {
    const cols = ["name", "title", "company", "relationship", "status", "rating", "quality", "url", "email", "howKnow", "nextAction", "nextActionAt", "lastContactAt", "notes"];
    const qv = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    download(`leads-${today()}.csv`, [cols.join(","), ...S.leads.items.map((l) => cols.map((c) => qv(c === "quality" ? leadQ(l).score : l[c])).join(","))].join("\n"), "text/csv");
  });
  main.addEventListener("click", (e) => {
    const b = e.target.closest("[data-la]");
    if (!b) return;
    const lead = S.leads.items.find((x) => x.id === b.closest("[data-lead]")?.dataset.lead);
    if (!lead) return;
    const a = b.dataset.la;
    if (a.startsWith("rate:")) {
      const v = a.slice(5);
      lead.rating = lead.rating === v ? "" : v;
      commitLeads();
    }
    if (a === "edit") editLead(lead);
    if (a === "log") logContactDialog(lead);
    if (a === "sent") logContactDialog(lead, "sent", "Sent the opening message from the plan");
    if (a === "draft") draftForLead(lead);
    if (a === "plan") { runLeadPlan(lead); window.scrollTo({ top: 0, behavior: "smooth" }); }
  });
  main.addEventListener("change", (e) => {
    const sel = e.target.closest("[data-lstatus]");
    if (!sel) return;
    const lead = S.leads.items.find((x) => x.id === sel.closest("[data-lead]")?.dataset.lead);
    if (!lead) return;
    lead.status = sel.value;
    commitLeads();
  });
  // Edits to a plan's messages are kept with the lead.
  main.addEventListener("input", debounce((e) => {
    const id = e.target.dataset?.planMsg || e.target.dataset?.planFu;
    const lead = id && S.leads.items.find((x) => x.id === id);
    if (!lead?.plan) return;
    if (e.target.dataset.planMsg) lead.plan.openingMessage.text = e.target.value;
    else lead.plan.followUp = e.target.value;
    save("leads");
  }, 300));
  main.addEventListener("toggle", (e) => { if (e.target.matches?.("details.plan")) S.ui.openPlan = e.target.open ? e.target.closest("[data-lead]").dataset.lead : null; }, true);
}
slots.leadplan = { render: () => "" };

// ----- LinkedIn connections -----
function leadFromConnection(c) {
  const ai = S.net?.ai?.byId?.[c.id];
  return addLead({
    name: c.name, title: c.position, company: c.company, url: c.url, email: c.email, relationship: "LinkedIn connection", source: "linkedin",
    howKnow: c.connectedOn ? `Connected on LinkedIn since ${fmtDate(c.connectedOn)}` : "LinkedIn connection",
    notes: ai ? [ai.why, ai.angle && `Angle: ${ai.angle}`].filter(Boolean).join(" ") : "",
  });
}

const AI_TIER_CLASS = { A: "good", B: "accent", C: "", skip: "bad" };
function connectionRowHTML(c) {
  const ai = S.net.ai?.byId?.[c.id];
  return `<li class="conn ${c.dismissed ? "dim" : ""}" data-conn="${esc(c.id)}"><div class="row" style="flex-wrap:nowrap;align-items:flex-start">${scoreRing(c.score, true)}
    <div class="grow"><b>${esc(c.name)}</b>${c.url ? ` <a class="small" href="${esc(c.url)}" target="_blank" rel="noopener" aria-label="Open LinkedIn profile">↗</a>` : ""}
      <div class="small">${esc([c.position, c.company].filter(Boolean).join(" · ") || "No title or company in the export")}</div>
      <div class="row" style="gap:6px;margin-top:4px">${c.tags.map((t) => `<span class="badge ${t === "target company" ? "good" : "info"}">${esc(t)}</span>`).join("")}${ai ? `<span class="badge ${AI_TIER_CLASS[ai.tier] || ""}" title="AI ranking">AI: ${ai.tier === "skip" ? "skip" : `tier ${esc(ai.tier)}`}</span>` : ""}</div>
      ${c.reasons.length ? `<div class="small muted" style="margin-top:4px">${esc(c.reasons.join(" · "))}</div>` : ""}
      ${ai ? `<div class="small" style="margin-top:4px">${esc(ai.why)}${ai.angle ? ` <span class="muted">Angle: ${esc(ai.angle)}</span>` : ""}</div>` : ""}</div>
    <div class="row" style="gap:6px;flex-wrap:nowrap">${c.isLead ? `<span class="badge good">Lead ✓</span>` : `<button class="btn small primary" data-ca="add">Add as lead</button>`}${c.isLead ? "" : `<button class="btn small ghost" data-ca="${c.dismissed ? "restore" : "dismiss"}">${c.dismissed ? "Restore" : "Not relevant"}</button>`}</div>
  </div></li>`;
}

function filteredConnections() {
  const tag = S.ui.connTag || "";
  let cs = S.net.suggestions.filter((c) => !tag || (tag === "new" ? !c.isLead : c.tags.includes(tag)));
  if (S.net.ai?.byId) {
    const rank = { A: 0, B: 1, C: 2, skip: 4 };
    cs = [...cs].sort((a, b) => (rank[S.net.ai.byId[a.id]?.tier] ?? 3) - (rank[S.net.ai.byId[b.id]?.tier] ?? 3) || b.score - a.score);
  }
  return cs;
}

const LINKEDIN_STEPS = `<ol class="steps small"><li>On LinkedIn: <b>Me → Settings & Privacy → Data privacy → Get a copy of your data</b>.</li><li>Choose <b>“Want something in particular?”</b>, tick <b>Connections</b>, and press <b>Request archive</b>.</li><li>LinkedIn emails a download link, usually within 10 minutes. Unzip it and pick <b>Connections.csv</b> below.</li></ol>`;

function connectionsTabHTML() {
  const n = S.net.connectionCounts;
  const importer = `<div class="field"><label>Connections.csv</label><input type="file" id="connFile" accept=".csv,text/csv"></div>
    <details><summary class="small" style="cursor:pointer">Or paste the file's contents</summary><textarea id="connPaste" class="tall" style="margin-top:6px" placeholder="First Name,Last Name,URL,Email Address,Company,Position,Connected On"></textarea><div class="row" style="margin-top:6px"><button class="btn small" id="connPasteGo">Import pasted text</button></div></details>`;
  const targets = `<div class="card"><h2>Companies you want into</h2><p class="small muted">Companies from your tracker, saved jobs and the job you're working on are included automatically (${S.net.companies.filter((c) => c.level !== "none").length} so far). Add others here, one per line or comma separated.</p>
    <textarea id="netTargets" style="min-height:90px" placeholder="Buck, Duolingo, Hornet">${esc((S.leads.targets || []).join(", "))}</textarea></div>`;
  if (!S.net.importedAt) {
    return `<div class="split"><div class="stack"><div class="card"><h2>Find leads you already have</h2>
      <p>Most people have a way into a company and don't know it. Import your LinkedIn connections and Career Copilot matches them against the companies you're applying to, your field, and your past employers.</p>
      ${LINKEDIN_STEPS}${importer}
      <p class="small muted" style="margin-top:10px">This uses LinkedIn's own export. Career Copilot never logs in to LinkedIn or scrapes it (that breaks LinkedIn's terms and gets accounts restricted). The file stays on this computer.</p></div></div>
      <div class="stack">${targets}<div class="card"><h2>What gets flagged</h2><ul class="plain small"><li><b>Target company:</b> they work where you've applied, saved a job, or listed a target.</li><li><b>Same field:</b> their title matches your focus (${esc((activeFocus().roles || []).slice(0, 3).join(", "))}), so they can vouch or know who's hiring.</li><li><b>Hiring manager:</b> a lead, manager or director in your field.</li><li><b>Recruiter:</b> talent and recruiting roles, weighted higher at target companies.</li><li><b>Past employer:</b> they now work somewhere you used to.</li></ul></div></div></div>`;
  }
  const cs = filteredConnections();
  const strongNew = S.net.suggestions.filter((c) => c.tier === "strong" && !c.isLead && !c.dismissed);
  const tagBtn = (v, l, count) => `<label><input type="radio" name="connTag" value="${v}" ${(S.ui.connTag || "") === v ? "checked" : ""}>${l}${count != null ? ` (${count})` : ""}</label>`;
  return `<div class="notice info" style="margin-bottom:14px"><div class="grow"><b>${n.total.toLocaleString()} connections</b> imported ${ago(S.net.importedAt)}. <b>${n.atTargets}</b> at companies you're pursuing · <b>${n.sameField}</b> in your field · <b>${n.recruiters}</b> recruiters${n.dismissed ? ` · ${n.dismissed} marked not relevant` : ""}.</div><button class="btn small" id="connReimport">Re-import</button><button class="btn small ghost danger" id="connClear">Remove</button></div>
    <div id="connImporter" hidden class="card" style="margin-bottom:14px"><h2>Import a newer export</h2>${LINKEDIN_STEPS}${importer}</div>
    <div class="split"><div class="stack">${targets}
      <div class="card"><h2>AI second opinion</h2><p class="small muted">Re-ranks your top matches with judgment about who can actually help, and suggests what to open with. Only first name, title and company are sent to ${esc(S.status.ai?.label || "the AI")}; no surnames, emails or profile links.</p>
        <button class="btn" id="connRank"><span class="ai-dot"></span>${S.net.ai ? "Re-rank with AI" : "Rank my top matches with AI"}</button>
        <div style="margin-top:10px">${slotHTML("rankconn")}</div>
        ${S.net.ai?.summary ? `<p class="small" style="margin-top:10px">${esc(S.net.ai.summary)} <span class="muted">(${ago(S.net.ai.at)})</span></p>` : ""}</div></div>
    <div class="card"><div class="card-head"><h2>Relevant connections</h2><span class="spacer"></span>${strongNew.length ? `<button class="btn small" id="connAddStrong">Add ${strongNew.length} strong match${strongNew.length > 1 ? "es" : ""} as leads</button>` : ""}</div>
      <div class="row" style="margin-bottom:10px"><input type="search" id="connSearch" placeholder="Search all ${n.total.toLocaleString()} by name, company or title…" value="${esc(S.ui.connSearch || "")}" style="max-width:320px">
        <div class="seg" role="radiogroup" aria-label="Filter">${tagBtn("", "All")}${tagBtn("target company", "Target companies", n.atTargets)}${tagBtn("same field", "My field", n.sameField)}${tagBtn("recruiter", "Recruiters", n.recruiters)}${tagBtn("new", "Not added yet")}</div></div>
      ${cs.length ? `<ul class="list" id="connList">${cs.map(connectionRowHTML).join("")}</ul>` : `<p class="muted">${S.ui.connSearch ? "Nobody matches that search." : "No relevant connections found yet. Track or save some jobs, or add target companies on the left, and matches will appear."}</p>`}
      ${!S.ui.connSearch && S.net.suggestions.length >= 150 ? `<p class="small muted" style="margin-top:8px">Showing the top 150. Search to find anyone else.</p>` : ""}</div></div>`;
}

async function importConnections(text) {
  try {
    const r = await api("POST", "/api/network/import", { csv: text });
    S.ui.connSearch = "";
    await refreshNet();
    toast(`Imported ${r.count.toLocaleString()} connections`);
    rerender();
  } catch (e) { toast(e.message, "bad"); }
}

function bindConnectionsTab(main) {
  $("#connFile", main)?.addEventListener("change", async (e) => { const f = e.target.files[0]; if (f) importConnections(await f.text()); });
  $("#connPasteGo", main)?.addEventListener("click", () => { const t = $("#connPaste", main).value.trim(); if (t) importConnections(t); else toast("Paste the CSV text first.", "bad"); });
  $("#connReimport", main)?.addEventListener("click", () => { const b = $("#connImporter", main); b.hidden = !b.hidden; });
  $("#connClear", main)?.addEventListener("click", async () => {
    if (!confirm("Remove the imported connections from this computer? Your leads stay.")) return;
    await api("PUT", "/api/state/connections", { importedAt: null, items: [], ai: null });
    await refreshNet();
    rerender();
  });
  $("#netTargets", main)?.addEventListener("change", (e) => { S.leads.targets = csv(e.target.value); commitLeads(); });
  $("#connSearch", main)?.addEventListener("input", debounce(async (e) => {
    S.ui.connSearch = e.target.value.trim();
    await refreshNet().catch((err) => toast(err.message, "bad"));
    rerender();
    const el = $("#connSearch");
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }, 350));
  main.addEventListener("change", (e) => { if (e.target.name === "connTag") { S.ui.connTag = e.target.value; rerender(); } });
  $("#connRank", main)?.addEventListener("click", () => runAI("rankconn", "rankConnections", { job: jobForAI() }, { label: "Weighing who in your network can actually help…", expect: 45, onDone: async () => { await refreshNet(); if (currentRoute().id === "networking") rerender(); } }));
  $("#connAddStrong", main)?.addEventListener("click", () => {
    const add = S.net.suggestions.filter((c) => c.tier === "strong" && !c.isLead && !c.dismissed);
    add.forEach(leadFromConnection);
    toast(`Added ${add.length} lead${add.length > 1 ? "s" : ""}`);
    commitLeads();
  });
  main.addEventListener("click", (e) => {
    const b = e.target.closest("[data-ca]");
    if (!b) return;
    const c = S.net.suggestions.find((x) => x.id === b.closest("[data-conn]").dataset.conn);
    if (!c) return;
    if (b.dataset.ca === "add") { leadFromConnection(c); toast(`${c.name} added to leads`); }
    if (b.dataset.ca === "dismiss") S.leads.dismissed = [...new Set([...(S.leads.dismissed || []), c.id])];
    if (b.dataset.ca === "restore") S.leads.dismissed = (S.leads.dismissed || []).filter((x) => x !== c.id);
    commitLeads();
  });
}
slots.rankconn = { render: (r) => `<div class="notice good small"><div class="grow">Ranked ${r.data.count} connections. They're sorted by AI tier in the list.</div></div>` };

// ----- Company map -----
const LEVEL_LABEL = { active: ["Applied", "good"], saved: ["Job saved", "accent"], target: ["Target", "info"], none: ["Not tracked", ""] };
const COVERAGE_CLASS = { "in conversation": "good", "have leads": "accent", "connections not used yet": "warn", "no contacts": "bad" };

function companiesTabHTML() {
  const cos = S.net.companies;
  if (!cos.length) return `<div class="card empty">Nothing to map yet. Track or save a job, add target companies, or add a lead, and each company shows up here with who you know there.</div>`;
  const noContact = cos.filter((c) => c.level !== "none" && c.coverage === "no contacts").length;
  return `<p class="muted" style="margin-top:0">Every company you're pursuing, next to who you know there. ${noContact ? `<b>${noContact}</b> ${noContact === 1 ? "has" : "have"} no contact yet.` : "You have a contact or a connection at each one."}</p>
    <div class="grid cols-2">${cos.map((c) => {
    const [ll, lc] = LEVEL_LABEL[c.level] || LEVEL_LABEL.none;
    const job = c.jobs[0];
    const find = `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${c.name} ${(activeFocus().roles || [])[0] || ""}`.trim())}`;
    return `<div class="card co" data-co="${esc(c.key)}"><div class="card-head"><h3>${esc(c.name)}</h3><span class="badge ${lc}">${ll}</span><span class="badge ${COVERAGE_CLASS[c.coverage] || ""}">${esc(c.coverage)}</span></div>
      ${c.jobs.length ? `<div class="small"><b>Jobs:</b> ${c.jobs.map((j) => `${esc(j.title || "role")} <span class="muted">(${esc(j.status)}${j.appliedAt ? ` ${fmtDate(j.appliedAt)}` : ""})</span>`).join(" · ")}</div>` : ""}
      ${c.leads.length ? `<div class="small" style="margin-top:6px"><b>Leads:</b> ${c.leads.map((l) => `${esc(l.name)} <span class="muted">(${esc(LEAD_STATUS_LABEL[l.status] || l.status)}, ${l.score})</span>`).join(" · ")} <a href="#" data-coa="leads">view</a></div>` : ""}
      ${c.connectionCount ? `<div class="small" style="margin-top:6px"><b>Connections not used yet (${c.connectionCount}):</b> ${c.connections.map((p) => `${esc(p.name)}${p.position ? ` <span class="muted">(${esc(p.position)})</span>` : ""}`).join(" · ")}${c.connectionCount > c.connections.length ? " …" : ""} <a href="#" data-coa="conns">see all</a></div>` : ""}
      <div class="next" style="margin-top:10px"><b>Next move:</b> ${esc(c.nextMove)}</div>
      <div class="row" style="gap:6px;margin-top:10px">${job ? `<button class="btn small" data-coa="referral"><span class="ai-dot"></span>Referral plan</button>` : ""}<a class="btn small" href="${esc(find)}" target="_blank" rel="noopener">Find people ↗</a><a class="btn small" href="#/companies?c=${encodeURIComponent(c.name)}">Company check</a><button class="btn small ghost" data-coa="add">+ Lead here</button></div></div>`;
  }).join("")}</div>`;
}

function bindCompaniesTab(main) {
  main.addEventListener("click", (e) => {
    const b = e.target.closest("[data-coa]");
    if (!b) return;
    e.preventDefault();
    const c = S.net.companies.find((x) => x.key === b.closest("[data-co]").dataset.co);
    if (!c) return;
    const a = b.dataset.coa;
    if (a === "add") editLead(null, { company: c.name });
    if (a === "leads") { (S.ui.lf ||= { status: "", rating: "", text: "", sort: "quality", company: "" }).company = c.key; S.ui.netTab = "leads"; rerender(); }
    if (a === "conns") { S.ui.connSearch = c.name; S.ui.connTag = ""; S.ui.netTab = "connections"; refreshNet().then(rerender); }
    if (a === "referral") {
      const j = c.jobs[0];
      const src = j.source === "tracker" ? S.tracker.items.find((t) => t.id === j.id) : S.savedJobs.items.find((x) => x.id === j.id);
      if (src) setWorkingJob(j.source === "tracker" ? { id: src.jobId, title: src.role, company: src.company, location: src.location, type: src.type, salary: src.salary, url: src.url, description: src.description } : src);
      else if (S.ui.job.company !== c.name) setWorkingJob({ title: j.title, company: c.name });
      S.ui.netTab = "referral";
      rerender();
    }
  });
}

// ----- Overall plan -----
slots.netplan = {
  empty: () => `<div class="card empty">No plan yet. It works best once you have a few leads and at least one tracked job.</div>`,
  render: (r) => {
    const d = r.data;
    return `<div class="card" id="netPlanSheet">${d.at ? `<p class="small muted" style="margin-top:0">Built ${ago(d.at)}. Rebuild it after you add leads or apply somewhere new.</p>` : ""}<p contenteditable="true">${esc(d.summary)}</p>
      <h4>This week</h4><ul class="list">${(d.thisWeek || []).map((a) => `<li><div class="row"><b class="grow" contenteditable="true">${esc(a.action)}</b><span class="badge">${esc(a.when)}</span></div><div class="small">${esc([a.who, a.company].filter(Boolean).join(" · "))}</div><div class="small muted">${esc(a.why)}</div></li>`).join("")}</ul>
      ${d.byCompany?.length ? `<h4 style="margin-top:12px">Path in, by company</h4><ul class="list">${d.byCompany.map((c) => `<li><b>${esc(c.company)}</b><div class="small" contenteditable="true">${esc(c.pathIn)}</div><div class="small"><b>Start with:</b> ${esc(c.firstContact)} · <b>Ask:</b> ${esc(c.ask)}</div><div class="small muted">If that goes quiet: ${esc(c.backup)}</div></li>`).join("")}</ul>` : ""}
      ${d.gaps?.length ? `<h4 style="margin-top:12px">No way in yet</h4><ul class="list">${d.gaps.map((g) => `<li><b>${esc(g.company)}</b>: ${esc(g.problem)}<div class="small muted">${esc(g.howToFindPeople)}</div></li>`).join("")}</ul>` : ""}
      ${d.leadsToDrop?.length ? `<h4 style="margin-top:12px">Leads to stop chasing</h4><ul class="plain small">${d.leadsToDrop.map((l) => `<li><b>${esc(l.who)}</b>: ${esc(l.why)}</li>`).join("")}</ul>` : ""}
      <div class="grid cols-2" style="margin-top:12px"><div><h4>Weekly rhythm</h4><p class="small" contenteditable="true">${esc(d.cadence)}</p></div><div><h4>Watch for</h4>${editableList(d.watchFor)}</div></div>
      <div class="row end"><button class="btn small" id="netPlanCopy">Copy</button><button class="btn small" id="netPlanPrint">Print</button></div></div>`;
  },
  bind: (el) => {
    $("#netPlanCopy", el).addEventListener("click", () => copyText($("#netPlanSheet", el).innerText));
    $("#netPlanPrint", el).addEventListener("click", () => printHTML(`<div class="letter">${esc($("#netPlanSheet", el).innerText)}</div>`));
  },
};

const NET_TABS = [["leads", "Leads"], ["connections", "LinkedIn connections"], ["companies", "Company map"], ["strategy", "My plan"], ["referral", "Get a referral"], ["outreach", "Outreach messages"]];

view("networking", "Networking", (main) => {
  const tab = NET_TABS.some(([t]) => t === S.ui.netTab) ? S.ui.netTab : "leads";
  const o = S.ui.outreach ||= { channel: "LinkedIn connection note", stage: "first contact", recipient: "", context: "", goal: "", company: "", jobTitle: "" };
  const head = `${pageHead("Networking & leads", "Track who you know, see how they connect to the companies you're pursuing, and plan the approach. Nothing is ever sent for you.")}
  <div class="tabs" role="tablist">${NET_TABS.map(([t, l]) => `<button role="tab" aria-selected="${tab === t}" data-nt="${t}">${l}${t === "leads" && S.net?.stats.due ? ` <span class="badge warn">${S.net.stats.due}</span>` : ""}</button>`).join("")}</div>`;
  const needsNet = ["leads", "connections", "companies"].includes(tab);
  if (needsNet && !S.net) {
    main.innerHTML = `${head}<div class="loading"><div class="spinner"></div>Loading your network…</div>`;
    refreshNet().then(() => { if (currentRoute().id === "networking") rerender(); }, (e) => { main.innerHTML = head + errorHTML(e); });
    return;
  }
  const outLead = S.ui.outreachLeadId && S.leads.items.find((l) => l.id === S.ui.outreachLeadId);
  const body = {
    leads: () => leadsTabHTML(),
    connections: () => connectionsTabHTML(),
    companies: () => companiesTabHTML(),
    strategy: () => `<div class="split"><div class="card"><h2>Plan across all your leads</h2><p class="small muted">Looks at every lead, the jobs you've tracked and where you have no contact yet, then lays out what to do this week, the path into each company, and which leads to stop chasing.</p>
      <p class="small">${S.leads.items.length} lead${S.leads.items.length === 1 ? "" : "s"} · ${S.tracker.items.length} tracked job${S.tracker.items.length === 1 ? "" : "s"}</p>
      <button class="btn primary" id="netPlanRun"><span class="ai-dot"></span>${S.leads.plan ? "Rebuild my plan" : "Build my networking plan"}</button></div><div>${slotHTML("netplan")}</div></div>`,
    referral: () => referralTabHTML(),
    outreach: () => `<div class="split"><div class="card"><h2>Message</h2>
      ${outLead ? `<div class="notice info small" style="margin-bottom:10px"><div class="grow">Writing to your lead <b>${esc(outLead.name)}</b>. Their details are filled in below.</div><button class="btn small ghost" id="oClearLead">Clear</button></div>` : ""}
      <div class="grid cols-2"><div class="field"><label>Channel</label><select id="oChannel">${CHANNELS.map(([c]) => `<option ${o.channel === c ? "selected" : ""}>${c}</option>`).join("")}</select></div>
      <div class="field"><label>Stage</label><select id="oStage">${["first contact", "follow-up (no reply)", "ask for a referral (after rapport)", "thank-you after a chat", "thank-you after interview", "check in with a recruiter"].map((s) => `<option ${o.stage === s ? "selected" : ""}>${s}</option>`).join("")}</select></div></div>
      <div class="field"><label>Who</label><input type="text" id="oRecipient" value="${esc(o.recipient)}" placeholder="${esc(fh("recipient"))}"></div>
      <div class="field"><label>What you know about them <span class="hint">their work, a post, shared background</span></label><textarea id="oContext">${esc(o.context)}</textarea></div>
      <div class="field"><label>Your goal</label><input type="text" id="oGoal" value="${esc(o.goal)}" placeholder="a 15-minute chat about the team"></div>
      <div class="grid cols-2"><div class="field"><label>Company</label><input type="text" id="oCompany" value="${esc(o.company || S.ui.job.company)}"></div><div class="field"><label>Related job</label><input type="text" id="oJob" value="${esc(o.jobTitle || S.ui.job.title)}"></div></div>
      <button class="btn primary" id="oRun"><span class="ai-dot"></span>Draft 3 versions</button></div>
    <div>${slotHTML("outreach")}</div></div>`,
  }[tab]();
  main.innerHTML = head + body;
  main.addEventListener("click", (e) => { const b = e.target.closest("[data-nt]"); if (b) { e.preventDefault(); S.ui.netTab = b.dataset.nt; rerender(); } });
  if (tab === "leads") bindLeadsTab(main);
  if (tab === "connections") bindConnectionsTab(main);
  if (tab === "companies") bindCompaniesTab(main);
  if (tab === "strategy") {
    if (!S.results.netplan && S.leads.plan) S.results.netplan = { data: S.leads.plan };
    $("#netPlanRun").addEventListener("click", () => runAI("netplan", "networkPlan", { job: jobForAI() }, {
      label: "Working out your best paths in…", expect: 60,
      onDone: (r) => { r.data.at = new Date().toISOString(); S.leads.plan = r.data; save("leads"); },
    }));
  }
  if (tab === "referral") bindReferralTab(main);
  if (tab === "outreach") {
    const map = { oChannel: "channel", oStage: "stage", oRecipient: "recipient", oContext: "context", oGoal: "goal", oCompany: "company", oJob: "jobTitle" };
    main.addEventListener("input", (e) => { if (map[e.target.id]) o[map[e.target.id]] = e.target.value; });
    main.addEventListener("change", (e) => { if (map[e.target.id]) o[map[e.target.id]] = e.target.value; });
    $("#oClearLead")?.addEventListener("click", () => { S.ui.outreachLeadId = null; rerender(); });
    $("#oRun").addEventListener("click", () => runAI("outreach", "outreach", { options: { ...o } }, { label: "Drafting messages in your voice…", expect: 30, onDone: () => (S.ui.outreachChannel = o.channel) }));
  }
});

// ----- Get a referral: find people, pick them, draft every message at once -----
const refKey = { conn: (c) => `c:${c.id}`, lead: (l) => `l:${l.id}`, web: (i) => `w:${i}` };
const refSel = () => (S.ui.refSel ||= new Set());

function referralRowHTML(key, { name, title, line, tags = [], reasons = "", url = "", isLead = false, score = null, extra = "" }) {
  const checked = refSel().has(key);
  return `<li class="ref-row"><label class="ref-check"><input type="checkbox" data-sel="${esc(key)}" ${checked ? "checked" : ""} aria-label="Select ${esc(name)}"></label>
    ${score != null ? scoreRing(score, true) : ""}
    <div class="grow"><b>${esc(name)}</b>${url ? ` <a class="small" href="${esc(url)}" target="_blank" rel="noopener" aria-label="Open page">↗</a>` : ""}${isLead ? ` <span class="badge good">Lead ✓</span>` : ""}
      <div class="small">${esc(line || title || "")}</div>
      ${tags.length ? `<div class="row" style="gap:6px;margin-top:4px">${tags.map((t) => `<span class="badge ${t === "target company" ? "good" : "info"}">${esc(t)}</span>`).join("")}</div>` : ""}
      ${reasons ? `<div class="small muted" style="margin-top:4px">${esc(reasons)}</div>` : ""}${extra}</div></li>`;
}

function referralResultsHTML() {
  const f = S.ui.refFind;
  if (!f) return `<div class="card empty">Pick a job and press <b>Find people who can refer me</b>. You'll see your own connections at the company first, then (with ${aiName()}) people in your field who work there.</div>`;
  const connRows = f.atCompany.map((c) => referralRowHTML(refKey.conn(c), { name: c.name, title: c.position, line: [c.position, c.company].filter(Boolean).join(" · "), tags: c.tags, reasons: c.reasons.join(" · "), url: c.url, isLead: c.isLead, score: c.score }));
  const leadRows = f.leads.map((l) => referralRowHTML(refKey.lead(l), { name: l.name, line: [l.title, l.company].filter(Boolean).join(" · "), tags: [l.relationship].filter(Boolean), reasons: `${LEAD_STATUS_LABEL[l.status] || l.status} · ${(l.quality?.reasons || []).slice(0, 2).join(" · ")}`, url: l.url, isLead: true, score: l.quality?.score ?? 0 }));
  const elseRows = f.elsewhere.map((c) => referralRowHTML(refKey.conn(c), { name: c.name, line: [c.position, c.company].filter(Boolean).join(" · "), tags: c.tags, reasons: "Works in your field. May know someone at " + f.company + ".", url: c.url, isLead: c.isLead, score: c.score }));
  return `<div class="card"><div class="card-head"><h2>Your connections at ${esc(f.company)}</h2><span class="spacer"></span><button class="btn small" id="refPickBest">Select the best 5</button></div>
      ${!S.net?.importedAt && !f.atCompany.length ? `<p class="small muted">You haven't imported your LinkedIn connections yet, so this can't check them. <a href="#" data-nt="connections">Import them</a> (one file, takes a minute).</p>` : ""}
      ${connRows.length ? `<ul class="list">${connRows.join("")}</ul>` : `<p class="muted small" style="margin:0">${S.net?.importedAt ? `None of your imported connections list ${esc(f.company)} as their company.` : "Nothing yet."}</p>`}</div>
    ${leadRows.length ? `<div class="card" style="margin-top:14px"><h2>Leads you already have here</h2><ul class="list">${leadRows.join("")}</ul></div>` : ""}
    <div style="margin-top:14px">${slotHTML("referrers")}</div>
    ${elseRows.length ? `<div class="card" style="margin-top:14px"><h2>People in your field who may know someone there</h2><p class="small muted" style="margin-top:0">Not at ${esc(f.company)}, but in your line of work. A message asking whether they know anyone there is a low-pressure start.</p><ul class="list">${elseRows.join("")}</ul></div>` : ""}
    <div class="card" style="margin-top:14px"><h2>Look for more yourself</h2><p class="small muted" style="margin-top:0">These open LinkedIn or Google with the search already filled in.</p><div class="row">${f.links.map((l) => `<a class="btn small" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)} ↗</a>`).join("")}</div></div>`;
}

function referralTabHTML() {
  const web = S.status.ai?.webSearch && S.status.aiReady;
  return `<div class="split"><div class="stack"><div class="card"><h2>1. Which job?</h2>${jobPickerHTML("net", { compact: true })}
      ${web ? webPickerHTML() : ""}
      ${web ? `<label class="check"><input type="checkbox" id="refWeb" ${S.ui.refWeb === false ? "" : "checked"}>Also search the web for people in my field who work there <span class="hint">(AI, uses ${aiName()}'s web search)</span></label>` : `<p class="small muted">Web search for people is off with ${esc(S.status.ai?.label || "this AI")}${S.status.aiReady ? "" : " (no AI connected yet)"}. Your connections, leads and search links still work.</p>`}
      <div class="row" style="margin-top:8px"><button class="btn primary" id="refFind">Find people who can refer me</button></div>
      <p class="small muted" style="margin-bottom:0">Step 2: tick the people you want. Step 3: draft all their messages at once. You copy and send each one yourself; nothing is sent for you.</p></div>
      <div class="card"><h2>Or get the full plan</h2><p class="small muted" style="margin-top:0">A written plan for this job: who to target, searches, communities, a timeline.</p>
        <div class="field"><label>Other people or links you have <span class="hint">schools, past employers, communities</span></label><textarea id="netConn" placeholder="SCAD 2019; worked with Jen at Northwind; member of Motion Design Slack">${esc(S.ui.netConn || "")}</textarea></div>
        <button class="btn" id="planRun"><span class="ai-dot"></span>Build my referral plan</button></div></div>
    <div id="refResults">${referralResultsHTML()}</div></div>
    <div class="card ref-bar" id="refBar" ${S.ui.refFind || S.results.referrers ? "" : "hidden"}><span id="refCount"></span><span class="grow"></span><button class="btn small" id="refAddLeads">Add as leads</button><button class="btn primary" id="refDraft"><span class="ai-dot"></span>Draft messages for selected</button></div>
    <div style="margin-top:14px">${slotHTML("refmsgs")}</div>
    <div style="margin-top:14px">${slotHTML("referral")}</div>`;
}

function refSelected() {
  const f = S.ui.refFind || { atCompany: [], leads: [], elsewhere: [] };
  const web = S.results.referrers?.data?.people || [];
  const out = [];
  for (const key of refSel()) {
    const [kind, id] = [key.slice(0, 1), key.slice(2)];
    if (kind === "c") { const c = [...f.atCompany, ...f.elsewhere].find((x) => x.id === id); if (c) out.push({ key, type: "conn", c }); }
    if (kind === "l") { const l = S.leads.items.find((x) => x.id === id); if (l) out.push({ key, type: "lead", l }); }
    if (kind === "w") { const w = web[Number(id)]; if (w) out.push({ key, type: "web", w }); }
  }
  return out;
}

// Make sure each ticked person is a lead (so history and reminders work), and return the lead ids.
function refEnsureLeads(selected) {
  const company = S.ui.refFind?.company || S.ui.job.company || "";
  return selected.map((x) => {
    if (x.type === "lead") return x.l;
    if (x.type === "conn") return leadFromConnection(x.c);
    const w = x.w;
    return addLead({ name: w.name, title: w.title, company: w.company || company, url: w.url, relationship: "Cold (no link yet)", source: "referral finder", howKnow: "Found on a public page", notes: [w.whyRelevant, w.url && `Found at: ${w.url}`].filter(Boolean).join("\n") });
  });
}

function updateRefBar() {
  const n = refSel().size;
  const el = $("#refCount");
  if (el) el.textContent = n ? `${n} selected` : "Tick the people you want to contact";
  for (const id of ["refDraft", "refAddLeads"]) { const b = $(`#${id}`); if (b) b.disabled = !n; }
}

function bindReferralTab(main) {
  bindJobPicker(main);
  $("#netConn")?.addEventListener("input", (e) => (S.ui.netConn = e.target.value));
  $("#planRun").addEventListener("click", () => {
    if (!hasJob() && !S.ui.job.company) return toast("Add the job (or at least the company) first.", "bad");
    runAI("referral", "referralPlan", { job: jobForAI(), options: { connections: S.ui.netConn } }, { label: "Planning who to reach and how…", expect: 60 });
  });
  $("#refWeb")?.addEventListener("change", (e) => (S.ui.refWeb = e.target.checked));
  $("#refFind").addEventListener("click", async () => {
    const j = S.ui.job;
    if (!j.company) return toast("Add the company first.", "bad");
    try {
      S.ui.refFind = await api("POST", "/api/network/referral-candidates", { job: { id: j.id, title: j.title, company: j.company } });
    } catch (e) { return toast(e.message, "bad"); }
    S.ui.refSel = new Set();
    delete S.results.referrers; delete S.errors.referrers;
    if ($("#refWeb")?.checked !== false && S.status.ai?.webSearch && S.status.aiReady) {
      runAI("referrers", "findReferrers", { job: jobForAI() }, { label: `Searching the web for people in your field at ${j.company}…`, expect: 75, onDone: () => { if (currentRoute().id === "networking") updateRefBar(); } });
    }
    rerender();
  });
  main.addEventListener("change", (e) => {
    const k = e.target.dataset?.sel;
    if (k == null) return;
    e.target.checked ? refSel().add(k) : refSel().delete(k);
    updateRefBar();
  });
  main.addEventListener("click", (e) => {
    if (e.target.id === "refPickBest") {
      refSel().clear();
      for (const c of (S.ui.refFind?.atCompany || []).slice(0, 5)) refSel().add(refKey.conn(c));
      $$("[data-sel]", main).forEach((el) => (el.checked = refSel().has(el.dataset.sel)));
      updateRefBar();
    }
  });
  $("#refAddLeads").addEventListener("click", async () => {
    const sel = refSelected();
    if (!sel.length) return;
    const before = S.leads.items.length;
    refEnsureLeads(sel);
    await commitLeads({ redraw: false });
    toast(`${S.leads.items.length - before || sel.length} added to your leads`);
    rerender();
  });
  $("#refDraft").addEventListener("click", async () => {
    let sel = refSelected();
    if (!sel.length) return;
    if (sel.length > 10) { toast("Drafting the first 10. Do the rest in a second round.", ""); sel = sel.slice(0, 10); }
    if (!S.status.aiReady) { runAI("refmsgs", "referralMessages", {}); return; }
    const leads = refEnsureLeads(sel);
    await commitLeads({ redraw: false });
    S.ui.refLeadIds = leads.map((l) => l.id);
    S.ui.refSent = new Set();
    runAI("refmsgs", "referralMessages", { job: jobForAI(), leadIds: S.ui.refLeadIds }, { label: `Writing ${leads.length} message${leads.length > 1 ? "s" : ""}, each different and in your voice…`, expect: 60 });
    setTimeout(() => $("[data-slot='refmsgs']")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  });
  updateRefBar();
}

slots.referrers = {
  render: (r) => {
    const d = r.data;
    const rows = (d.people || []).map((w, i) => referralRowHTML(refKey.web(i), { name: w.name, line: [w.title, w.company].filter(Boolean).join(" · "), tags: [w.role, w.source].filter(Boolean), reasons: w.whyRelevant, url: w.url }));
    return `<div class="card"><h2>People in your field at ${esc(S.ui.refFind?.company || S.ui.job.company)} <span class="badge accent">web search</span></h2>
      <p class="small muted" style="margin-top:0">Found on public pages. Open the link to confirm they still work there before you write. Each is shown with the page where they were found.</p>
      ${rows.length ? `<ul class="list">${rows.join("")}</ul>` : `<p class="muted small">No one turned up on public pages.${d.notes ? ` ${esc(d.notes)}` : ""} Try the search buttons below.</p>`}
      ${d.dropped ? `<p class="small muted">${d.dropped} suggestion${d.dropped > 1 ? "s were" : " was"} left out because the AI couldn't point to a real page for ${d.dropped > 1 ? "them" : "them"}.</p>` : ""}
      ${rows.length && d.notes ? `<p class="small muted">${esc(d.notes)}</p>` : ""}${sourcesHTML(r.sources)}</div>`;
  },
  bind: () => updateRefBar(),
};

slots.refmsgs = {
  render: (r) => {
    const msgs = r.data.messages || [];
    const ASK = { "rapport first": "badge", "ask for advice": "badge info", "ask for referral": "badge accent" };
    return `<div class="card"><div class="card-head"><h2>Your messages (${msgs.length})</h2><span class="spacer"></span><span class="small muted">Edit, copy, send it yourself, then press “I sent this”.</span></div>
      <ul class="list">${msgs.map((m, i) => {
        const l = S.leads.items.find((x) => x.id === m.id);
        if (!l) return "";
        const sent = S.ui.refSent?.has(m.id);
        return `<li data-rm="${esc(m.id)}"><div class="row"><b>${esc(l.name)}</b><span class="small muted grow">${esc([l.title, l.company].filter(Boolean).join(" · "))}</span><span class="${ASK[m.askLevel] || "badge"}">${esc(m.askLevel)}</span><span class="badge">${esc(m.channel)}</span></div>
          <div class="small muted" style="margin:4px 0">${esc(m.why)}</div>
          ${counted(`id="rm${i}" data-rmi="${i}"`, m.text, channelLimit(m.channel))}
          <div class="row end"><span class="small muted grow" data-rmtells="${i}">${m.aiTells?.length ? `Sounds generic: ${esc(m.aiTells.join(", "))}` : ""}</span>${l.url ? `<a class="btn small" href="${esc(l.url)}" target="_blank" rel="noopener">Open profile ↗</a>` : ""}<button class="btn small" data-copy-from="#rm${i}">Copy</button>${sent ? `<span class="badge good">Sent ✓ · follow-up ${fmtDate(l.nextActionAt)}</span>` : `<button class="btn small primary" data-rmsent="${i}">I sent this</button>`}</div></li>`;
      }).join("")}</ul></div>`;
  },
  bind: (el, r) => {
    el.addEventListener("input", (e) => {
      const i = e.target.dataset?.rmi;
      if (i == null) return;
      r.data.messages[+i].text = e.target.value;
      const t = tellsIn(e.target.value);
      const tell = $(`[data-rmtells="${i}"]`, el);
      if (tell) tell.textContent = t.length ? `Sounds generic: ${t.join(", ")}` : "";
    });
    el.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-rmsent]");
      if (!b) return;
      const m = r.data.messages[+b.dataset.rmsent];
      const lead = S.leads.items.find((x) => x.id === m.id);
      if (!lead) return;
      logInteraction(lead, { type: "sent", note: `${m.channel}: ${String(m.text).slice(0, 160)}` });
      (S.ui.refSent ||= new Set()).add(m.id);
      await commitLeads({ redraw: false });
      refreshSlot("refmsgs");
      toast(`Logged. Follow-up with ${lead.name.split(" ")[0]} set for ${fmtDate(lead.nextActionAt)}.`);
    });
  },
};

slots.referral = {
  render: (r) => {
    const d = r.data;
    return `<div class="card"><p contenteditable="true">${esc(d.overview)}</p>
      <h4>Who to reach</h4><ul class="list">${d.targets.map((t, i) => `<li><div class="row"><b class="grow" contenteditable="true">${esc(t.who)}</b><button class="btn small ghost" data-ref-lead="${i}">+ Add as lead</button></div><div class="small" contenteditable="true">${esc(t.why)}</div><div class="small muted" contenteditable="true">${esc(t.howToFind)}</div></li>`).join("")}</ul>
      <h4 style="margin-top:12px">Searches to run</h4><ul class="list">${d.searchQueries.map((q) => { const href = searchLink(q); return `<li><div class="row"><span class="badge">${esc(q.where)}</span><code class="mono grow" style="word-break:break-all">${esc(q.query)}</code><button class="btn small ghost" data-copy="${esc(q.query)}">Copy</button>${href ? `<a class="btn small" href="${esc(href)}" target="_blank" rel="noopener">Open</a>` : ""}</div><div class="small muted">${esc(q.purpose)}</div></li>`; }).join("")}</ul>
      <div class="grid cols-2" style="margin-top:12px"><div><h4>Communities</h4><ul class="plain">${d.communities.map((c) => `<li><b>${esc(c.name)}</b>: <span contenteditable="true">${esc(c.how)}</span></li>`).join("")}</ul></div><div><h4>Give first</h4>${editableList(d.giveFirst)}</div></div>
      <h4 style="margin-top:12px">Messages <span class="hint">edit before sending</span></h4>
      ${d.messages.map((m, i) => `<div class="field"><label>${esc(m.channel)} · <span class="hint">${esc(m.purpose)}</span></label>${counted(`id="refMsg${i}"`, m.text, channelLimit(m.channel))}<div class="row end"><button class="btn small" data-copy-from="#refMsg${i}">Copy</button></div></div>`).join("")}
      <div class="grid cols-2"><div><h4>Timeline</h4><ul class="list small">${d.timeline.map((t) => `<li><b>${esc(t.when)}</b>: <span contenteditable="true">${esc(t.action)}</span></li>`).join("")}</ul></div><div><h4>Avoid</h4>${editableList(d.avoid)}</div></div>
      <div class="row end"><button class="btn small" id="refSave">Save plan</button></div></div>`;
  },
  bind: (el, r) => {
    el.addEventListener("input", (e) => { const m = e.target.id?.match(/^refMsg(\d+)$/); if (m) r.data.messages[+m[1]].text = e.target.value; });
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-ref-lead]");
      if (!b) return;
      const t = r.data.targets[+b.dataset.refLead];
      // The plan describes a kind of person ("the motion lead"); you fill in who it actually is.
      editLead(null, { company: S.ui.job.company || "", title: t.who, notes: [t.why, t.howToFind && `How to find: ${t.howToFind}`].filter(Boolean).join("\n"), source: "referral plan" });
    });
    $("#refSave", el).addEventListener("click", () => saveOrUpdateDoc("referral", `Referral plan: ${S.ui.job.company || S.ui.job.title}`, r.data));
  },
};

slots.outreach = {
  render: (r) => {
    const lim = channelLimit(S.ui.outreachChannel || "");
    const lead = S.ui.outreachLeadId && S.leads.items.find((l) => l.id === S.ui.outreachLeadId);
    return `<div class="card">${r.data.variants.map((v, i) => `<div class="field"><label>${esc(v.label)}</label>${counted(`id="outV${i}"`, v.text, lim)}
      <div class="row end"><span class="small muted grow" data-tells="${i}"></span><button class="btn small" data-copy-from="#outV${i}">Copy</button>${lead ? `<button class="btn small" data-sent="${i}">I sent this to ${esc(lead.name.split(" ")[0])}</button>` : ""}</div></div>`).join("")}
      ${r.data.tips?.length ? `<h4>Tips</h4>${list(r.data.tips)}` : ""}</div>`;
  },
  bind: (el, r) => {
    const tells = (i) => { const t = tellsIn($(`#outV${i}`, el).value); $(`[data-tells="${i}"]`, el).textContent = t.length ? `Sounds generic: ${t.join(", ")}` : ""; };
    r.data.variants.forEach((_, i) => tells(i));
    el.addEventListener("input", (e) => { const m = e.target.id?.match(/^outV(\d+)$/); if (m) { r.data.variants[+m[1]].text = e.target.value; tells(+m[1]); } });
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-sent]");
      const lead = b && S.leads.items.find((l) => l.id === S.ui.outreachLeadId);
      if (lead) logContactDialog(lead, "sent", `${S.ui.outreachChannel || "Message"}: ${$(`#outV${b.dataset.sent}`, el).value.slice(0, 200)}`);
    });
  },
};

// ================= Cover letters =================
view("cover", "Cover Letters", (main) => {
  const o = S.ui.coverOpts ||= { tone: "warm and direct", length: "standard (250-350 words)", format: "letter", hook: "", recipient: "", notes: "" };
  const saved = S.documents.items.filter((d) => d.type === "cover");
  main.innerHTML = `${pageHead("Cover letters", "Specific, human letters built from your profile and real experience. Edit everything; generic phrases get highlighted.")}
  <div class="split"><div class="stack">
    <div class="card"><h2>Job</h2>${jobPickerHTML("cl", { compact: true })}${resumePickerHTML()}</div>
    <div class="card"><h2>Style</h2>
      <div class="grid cols-2 tight">
        <div class="field"><label>Format</label><select data-co="format">${[["letter", "Classic letter"], ["email", "Email to a person"], ["portal", "Application text box"], ["dm", "Short DM"], ["pitch", "Creative pitch (unconventional)"]].map(([v, l]) => `<option value="${v}" ${o.format === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <div class="field"><label>Tone</label><select data-co="tone">${["warm and direct", "confident and concise", "enthusiastic but grounded", "formal", "playful (for studios with personality)"].map((t) => `<option ${o.tone === t ? "selected" : ""}>${t}</option>`).join("")}</select></div>
        <div class="field"><label>Length</label><select data-co="length">${["short (150-200 words)", "standard (250-350 words)", "long (400-450 words)"].map((t) => `<option ${o.length === t ? "selected" : ""}>${t}</option>`).join("")}</select></div>
        <div class="field"><label>To <span class="hint">optional</span></label><input type="text" data-co="recipient" value="${esc(o.recipient)}" placeholder="Sam Lee, Creative Director"></div>
      </div>
      <div class="field"><label>Why this job?<span class="hint block">Your hook: a project of theirs, a connection, a reason</span></label><textarea data-co="hook" style="min-height:70px">${esc(o.hook)}</textarea></div>
      ${S.profile.interests?.length ? `<label>Weave in my interests <span class="hint">only where they honestly connect</span></label><div class="checks" style="margin-bottom:12px">${S.profile.interests.map((i) => `<label class="check"><input type="checkbox" data-ci="${esc(i.id)}" ${(o.interestIds || []).includes(i.id) ? "checked" : ""}>${esc(i.title)}</label>`).join("")}</div>` : `<p class="small muted"><a href="#/interests">Add interests</a> to weave your own story into letters.</p>`}
      <div class="field"><label>Anything else <span class="hint">optional</span></label><input type="text" data-co="notes" value="${esc(o.notes)}" placeholder="Mention I can start in January"></div>
      <div class="field"><label>Company website <span class="hint">optional: I read its About / Values pages myself</span></label><input type="text" data-co="companyUrl" value="${esc(o.companyUrl || "")}" placeholder="acme.com or acme.com/about"></div>
      <div class="field"><label>Company LinkedIn page <span class="hint">optional: for companies without a website</span></label><input type="text" data-co="linkedinUrl" value="${esc(o.linkedinUrl || "")}" placeholder="linkedin.com/company/acme"><div class="hint">LinkedIn only shows a short public summary to apps that aren't signed in, and sometimes blocks them entirely. If it can't be read you'll be told, and the letter falls back to web research.</div></div>
      <div class="field" style="margin-top:-6px"><div class="hint">Use this when searching can't find the company, or to make sure the letter reflects what they say about themselves. It's used together with the web research, and on its own if the search fails.</div></div>
      <label class="check" style="margin-bottom:12px"><input type="checkbox" data-co-siteonly ${o.siteOnly ? "checked" : ""}>Use only the website / LinkedIn page above (skip web search)</label>
      ${webPickerHTML()}
      <label class="check" style="margin-bottom:12px"><input type="checkbox" data-co-research ${o.research === false ? "" : "checked"}>Research the company's values and recent work first, and use it</label><p class="small muted" style="margin:-8px 0 12px 26px">A quick web search using the company name above. Results are saved for 14 days, and you can untick anything you don't want used.</p>
      <div class="row"><button class="btn primary" id="clRun"><span class="ai-dot"></span>Write cover letter</button><button class="btn" id="clResearch">Research only</button></div></div>
    ${slotHTML("brief")}
    ${saved.length ? `<div class="card"><h2>Saved letters</h2><ul class="list">${saved.map((d) => `<li class="row"><button class="btn ghost small grow" style="justify-content:flex-start" data-load="${esc(d.id)}">${esc(d.title)}</button><span class="small muted">${fmtDate(d.createdAt)}</span><button class="btn small ghost danger" data-del="${esc(d.id)}" aria-label="Delete">✕</button></li>`).join("")}</ul></div>` : ""}
  </div><div>${slotHTML("cover")}</div></div>`;
  bindJobPicker(main);
  bindResumePicker(main);
  main.addEventListener("input", (e) => { if (e.target.dataset.co) o[e.target.dataset.co] = e.target.value; });
  main.addEventListener("change", (e) => {
    if (e.target.dataset.co) o[e.target.dataset.co] = e.target.value;
    if (e.target.matches("[data-co-research]")) o.research = e.target.checked;
    if (e.target.matches("[data-co-siteonly]")) o.siteOnly = e.target.checked;
    if (e.target.dataset.ci) { const set = new Set(o.interestIds || []); e.target.checked ? set.add(e.target.dataset.ci) : set.delete(e.target.dataset.ci); o.interestIds = [...set]; }
  });
  // Returns the research to use for this letter (cached per company), or null if skipped or unavailable.
  const getBrief = async (force = false) => {
    const company = (S.ui.job.company || "").trim();
    if (!company) { toast("Add the company name first so I know who to research.", "bad"); return null; }
    const have = S.results.brief;
    const url = [o.companyUrl, o.linkedinUrl].map((x) => (x || "").trim()).filter(Boolean).join(" ");
    if (!force && have?.data && (have.siteUrl || "") === url && String(have.data.company || "").toLowerCase().includes(company.toLowerCase().slice(0, 12))) return have.data;
    S.ui.briefOff = [];
    await runAI("brief", "companyBrief", { company, role: S.ui.job.title, refresh: force, companyUrl: (o.companyUrl || "").trim(), linkedinUrl: (o.linkedinUrl || "").trim(), siteOnly: !!(o.siteOnly && url) }, { label: url && o.siteOnly ? `Reading ${url}…` : `Researching ${company}'s values and recent work…`, expect: 60 });
    return S.results.brief?.data?.hooks ? S.results.brief.data : null;
  };
  const withHooks = (b) => (b ? { ...b, hooks: (b.hooks || []).filter((_, i) => !(S.ui.briefOff || []).includes(i)) } : null);
  $("#clResearch").addEventListener("click", () => getBrief(true));
  $("#clRun").addEventListener("click", async () => {
    if (!hasJob()) return toast("Paste the job description first.", "bad");
    S.ui.coverDocId = null;
    let brief = null;
    if ((o.research !== false || (o.companyUrl || "").trim() || (o.linkedinUrl || "").trim()) && (S.ui.job.company || "").trim()) {
      brief = await getBrief(false);
      if (!brief) toast("Couldn't research the company, so the letter is written without it.", "bad");
    }
    runAI("cover", "coverLetter", { resume: resumeForAI(pickedResume()), job: jobForAI(), options: { ...o, company: withHooks(brief) } }, { label: "Writing your letter…", expect: 60 });
  });
  main.addEventListener("click", (e) => {
    const l = e.target.closest("[data-load]");
    const d = e.target.closest("[data-del]");
    if (l) { const doc = S.documents.items.find((x) => x.id === l.dataset.load); S.results.cover = { data: clone(doc.data) }; S.ui.coverDocId = doc.id; delete S.errors.cover; refreshSlot("cover"); }
    if (d && confirm("Delete this letter?")) { S.documents.items = S.documents.items.filter((x) => x.id !== d.dataset.del); save("documents"); rerender(); }
  });
});

function letterText(d, withHeader = false) {
  const p = S.profile;
  const head = withHeader ? [p.name, [p.location, ...(p.links || [])].filter(Boolean).join(" | "), "", new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }), ""].filter((x) => x != null) : [];
  return [...head, d.greeting, "", d.body, "", d.signoff].join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const REVISE_CHIPS = {
  "More personal": "Make it feel more personal: a concrete moment or detail only I would write, and cut anything any applicant could have said.",
  "Less formal": "Make it less formal and more like how I actually talk.",
  "Warmer": "Make the tone warmer and more human.",
  "More confident": "Make it more confident; cut hedging and apologetic phrasing.",
  "Stronger opening": "Rewrite the opening so it starts with something specific, not 'I'm applying' or a compliment.",
  "More proof": "Replace claims with concrete proof from my resume: what I made, for whom, and what happened.",
  "Shorter": "Cut it by about a quarter without losing the best parts.",
  "Sound less like AI": "Remove anything that reads as AI-written or stock; vary the rhythm; use plainer words.",
};
function revisePanel(d) {
  const rv = S.ui.rev ||= { note: "", facts: "", chips: [], answers: {} };
  return `<hr><h4>Ask for a revision</h4>
    <p class="small muted">Say what's wrong, and give it true details to make the letter yours. Everything you didn't criticize stays as it is.</p>
    <div class="chips" id="revChips" role="group" aria-label="Quick critiques">${Object.keys(REVISE_CHIPS).map((c) => `<button type="button" class="chip ${rv.chips.includes(c) ? "good" : ""}" data-rc="${esc(c)}" aria-pressed="${rv.chips.includes(c)}">${esc(c)}</button>`).join("")}</div>
    <div class="field" style="margin-top:10px"><label>What should change?<span class="hint block">Be blunt. "The second paragraph is bland." "I'd never say 'thrilled'." "Open with the logo reveal story."</span></label><textarea id="revNote" style="min-height:70px">${esc(rv.note)}</textarea></div>
    <div class="field"><label>Details to work in<span class="hint block">True things only: a project, a person, a moment, why this company matters to you, something that happened.</span></label><textarea id="revFacts" style="min-height:70px">${esc(rv.facts)}</textarea></div>
    <div class="row"><button class="btn primary" id="revRun"><span class="ai-dot"></span>Revise letter</button>
      ${d.history?.length ? `<button class="btn small ghost" id="revUndo">Undo last revision</button>` : ""}</div>
    ${slotHTML("revise")}
    ${d.history?.length ? `<details style="margin-top:10px"><summary class="small muted" style="cursor:pointer">Earlier versions (${d.history.length})</summary><ul class="list">${d.history.map((h, i) => `<li class="row" style="flex-wrap:nowrap"><span class="grow small"><b>${esc(h.note || "Earlier version")}</b> · ${esc(new Date(h.at).toLocaleTimeString(undefined, { timeStyle: "short" }))}<br><span class="muted">${esc(String(h.body).slice(0, 110))}…</span></span><button class="btn small ghost" data-restore="${i}">Restore</button></li>`).join("")}</ul></details>` : ""}`;
}

slots.revise = {
  render: (r) => {
    const d = r.data;
    const rv = S.ui.rev || {};
    return `<div class="notice good small" style="margin-top:10px"><div class="grow"><b>Revised.</b><ul class="plain">${(d.changes || []).map((c) => `<li>${esc(c)}</li>`).join("")}</ul></div></div>
      ${d.questionsForYou?.length ? `<h4 style="margin-top:12px">Questions that would make it more personal <span class="hint">answer any; they go into your next revision</span></h4>
        ${d.questionsForYou.map((q, i) => `<div class="field"><label class="q">${esc(q)}</label><textarea data-rq="${i}" style="min-height:52px">${esc(rv.answers?.[q] || "")}</textarea></div>`).join("")}` : ""}`;
  },
  bind: (el, r) => {
    el.addEventListener("input", (e) => {
      const i = e.target.dataset.rq;
      if (i == null) return;
      (S.ui.rev.answers ||= {})[r.data.questionsForYou[i]] = e.target.value;
    });
  },
};

slots.cover = {
  empty: () => `<div class="card empty">Your letter will appear here, fully editable.</div>`,
  render: (r) => {
    const d = r.data;
    const tells = tellsIn(d.body);
    return `<div class="card">
      ${S.ui.coverOpts?.format === "email" || d.subject ? `<div class="field"><label>Subject</label><input type="text" data-cl="subject" value="${esc(d.subject)}"></div>` : ""}
      <div class="field"><label>Greeting</label><input type="text" data-cl="greeting" value="${esc(d.greeting)}"></div>
      <div class="field"><label>Body</label>${counted('data-cl="body" class="xtall"', d.body)}</div>
      <div class="field"><label>Sign-off</label><textarea data-cl="signoff" style="min-height:56px">${esc(d.signoff)}</textarea></div>
      <div class="row"><button class="btn" id="clHuman"><span class="ai-dot"></span>Make it sound more like me</button><span class="grow"></span>
        <button class="btn small" id="clCopy">Copy</button><button class="btn small" id="clDocx">DOCX</button><button class="btn small" id="clTxt">TXT</button><button class="btn small" id="clPrint">Print / PDF</button><button class="btn small primary" id="clSave">${S.ui.coverDocId ? "Update saved" : "Save"}</button></div>
      ${slotHTML("humanize")}
      ${revisePanel(d)}
      <hr><h4>Check it</h4><p class="small muted" id="clTellsMsg">${tells.length ? `Generic or AI-sounding: <b>${esc(tells.join(", "))}</b>. Rewrite those in your own words.` : "No stock phrases found."} Bracketed bits are placeholders to fill in.</p>
      <div class="out-block" id="clPreview">${highlightTells(d.body)}</div>
      ${d.companyFacts?.length ? `<h4 style="margin-top:12px">Company facts used <span class="hint">verify these before sending</span></h4>${list(d.companyFacts)}` : ""}
      ${d.personalTouches?.length ? `<h4 style="margin-top:12px">Details from your profile <span class="hint">check these are right</span></h4>${list(d.personalTouches)}` : ""}
      ${d.placeholders?.length ? `<h4 style="margin-top:12px">Fill in</h4><div class="chips">${d.placeholders.map((p) => `<span class="chip">${esc(p)}</span>`).join("")}</div>` : ""}
    </div>`;
  },
  bind: (el, r) => {
    const d = r.data;
    el.addEventListener("input", (e) => {
      const k = e.target.dataset.cl;
      if (!k) return;
      d[k] = e.target.value;
      if (k === "body") {
        $("#clPreview", el).innerHTML = highlightTells(d.body);
        const t = tellsIn(d.body);
        $("#clTellsMsg", el).innerHTML = `${t.length ? `Generic or AI-sounding: <b>${esc(t.join(", "))}</b>. Rewrite those in your own words.` : "No stock phrases found."} Bracketed bits are placeholders to fill in.`;
      }
    });
    const name = () => fileSafe(`${S.profile.name || "Cover"}-Cover-Letter-${S.ui.job.company || ""}`);
    $("#clCopy", el).addEventListener("click", () => copyText(letterText(d)));
    $("#clTxt", el).addEventListener("click", () => download(`${name()}.txt`, letterText(d, true)));
    $("#clPrint", el).addEventListener("click", () => printHTML(`<div class="letter">${esc(letterText(d, S.ui.coverOpts?.format === "letter"))}</div>`));
    $("#clDocx", el).addEventListener("click", () => exportDocx({ kind: "cover", letter: { name: S.profile.name, contactLines: [S.profile.location, ...(S.profile.links || [])].filter(Boolean), recipient: S.ui.coverOpts?.recipient, subject: d.subject && S.ui.coverOpts?.format === "email" ? d.subject : "", greeting: d.greeting, body: d.body, signoff: d.signoff } }, `${name()}.docx`));
    $("#clSave", el).addEventListener("click", () => {
      const existing = S.documents.items.find((x) => x.id === S.ui.coverDocId);
      if (existing) { existing.data = clone(d); save("documents"); toast("Updated"); return; }
      const doc = saveDocument("cover", `${S.ui.job.title || "Cover letter"}${S.ui.job.company ? ` @ ${S.ui.job.company}` : ""}`, clone(d));
      S.ui.coverDocId = doc.id;
      const t = S.tracker.items.find((x) => x.company && x.company === S.ui.job.company && !x.coverId);
      if (t) { t.coverId = doc.id; save("tracker"); }
    });
    const rv = S.ui.rev ||= { note: "", facts: "", chips: [], answers: {} };
    const syncDoc = () => { const ex = S.documents.items.find((z) => z.id === S.ui.coverDocId); if (ex) { ex.data = clone(d); ex.editedAt = new Date().toISOString(); save("documents"); } };
    const snapshot = (note) => ({ subject: d.subject, greeting: d.greeting, body: d.body, signoff: d.signoff, note, at: new Date().toISOString() });
    const setLetter = (v) => { Object.assign(d, { subject: v.subject, greeting: v.greeting, body: v.body, signoff: v.signoff }); };
    el.addEventListener("input", (e) => { if (e.target.id === "revNote") rv.note = e.target.value; if (e.target.id === "revFacts") rv.facts = e.target.value; });
    el.addEventListener("click", (e) => {
      const c = e.target.closest("[data-rc]");
      if (c) { const k = c.dataset.rc; rv.chips = rv.chips.includes(k) ? rv.chips.filter((x) => x !== k) : [...rv.chips, k]; c.classList.toggle("good", rv.chips.includes(k)); c.setAttribute("aria-pressed", String(rv.chips.includes(k))); }
      const rs = e.target.closest("[data-restore]");
      if (rs) { const h = d.history[+rs.dataset.restore]; (d.history ||= []).push(snapshot("Before restoring")); setLetter(h); syncDoc(); refreshSlot("cover"); }
      if (e.target.closest("#revUndo")) { const h = d.history.pop(); setLetter(h); syncDoc(); delete S.results.revise; refreshSlot("cover"); }
    });
    $("#revRun", el).addEventListener("click", () => {
      const answered = Object.entries(rv.answers || {}).filter(([, a]) => a?.trim()).map(([q, a]) => `Q: ${q}\nA: ${a.trim()}`);
      const instructions = [...rv.chips.map((c) => REVISE_CHIPS[c]), rv.note.trim()].filter(Boolean).join("\n");
      const facts = [rv.facts.trim(), ...answered].filter(Boolean).join("\n\n");
      if (!instructions && !facts) return toast("Say what should change, pick a quick critique, or add a detail to work in.", "bad");
      const o = S.ui.coverOpts || {};
      const brief = S.results.brief?.data && o.research !== false ? { ...S.results.brief.data, hooks: (S.results.brief.data.hooks || []).filter((_, i) => !(S.ui.briefOff || []).includes(i)) } : null;
      const label = rv.chips.length || rv.note.trim() ? `Revision: ${[...rv.chips, rv.note.trim().slice(0, 40)].filter(Boolean).join(", ")}` : "Revision with new details";
      runAI("revise", "reviseCover", { letter: { subject: d.subject, greeting: d.greeting, body: d.body, signoff: d.signoff }, instructions, facts, resume: resumeForAI(pickedResume()), job: jobForAI(), options: { ...o, company: brief } }, {
        label: "Revising your letter…", expect: 45,
        onDone: (x) => {
          const n = x.data;
          (d.history ||= []).push(snapshot(label));
          Object.assign(d, { subject: n.subject || d.subject, greeting: n.greeting, body: n.body, signoff: n.signoff, personalTouches: n.personalTouches, companyFacts: n.companyFacts, placeholders: n.placeholders });
          rv.note = ""; rv.facts = ""; rv.chips = []; rv.answers = {};
          syncDoc();
          refreshSlot("cover");
        },
      });
    });
    $("#clHuman", el).addEventListener("click", () => runAI("humanize", "humanize", { text: d.body, purpose: `cover letter (${S.ui.coverOpts?.format || "letter"})` }, {
      label: "Rewriting in your voice…", expect: 30,
      onDone: (x) => { d.previousBody = d.body; d.body = x.data.text; const ex = S.documents.items.find((z) => z.id === S.ui.coverDocId); if (ex) { ex.data = clone(d); ex.editedAt = new Date().toISOString(); save("documents"); } refreshSlot("cover"); },
    }));
  },
};
function siteNoticeHTML(r) {
  const out = [];
  if (r.siteError) out.push(`<div class="notice warn small" style="margin-top:12px"><div class="grow">Couldn't read the company page you gave (${esc(r.siteError)}). This used web search only.</div></div>`);
  if (r.fellBackToSite) out.push(`<div class="notice info small" style="margin-top:12px"><div class="grow">Web search failed (${esc(r.fellBackToSite)}), so this is based on the company website you gave.</div></div>`);
  return out.join("");
}

slots.brief = {
  render: (r) => {
    const d = r.data;
    if (!d || d.raw) return `<div class="notice warn small" style="margin-top:12px">Couldn't read the research results. Try again, or write the letter without it.</div>`;
    const off = S.ui.briefOff || [];
    const siteNotes = siteNoticeHTML(r);
    const link = (u) => (/^https?:\/\//.test(u || "") ? ` <a href="${esc(u)}" target="_blank" rel="noopener" class="small">source</a>` : "");
    return `${siteNotes}<div class="card" style="margin-top:14px"><div class="card-head"><h2>${esc(d.company)}: what I found</h2><span class="spacer"></span>${r.cached ? `<span class="badge">saved ${esc(fmtDate(r.fetchedAt))}</span>` : ""}<button class="btn small ghost" id="briefRefresh">Refresh</button></div>
      <p>${esc(d.whatTheyDo)}</p>
      ${d.mission && !/^not found/i.test(d.mission) ? `<h4>Mission</h4><p class="small">${esc(d.mission)}</p>` : ""}
      ${d.values?.length ? `<h4>Values they state</h4><ul class="list">${d.values.map((v) => `<li><b>${esc(v.value)}</b><div class="small muted">${esc(v.evidence)}${link(v.source)}</div></li>`).join("")}</ul>` : `<p class="small muted">No stated values found.</p>`}
      ${d.recentWork?.length ? `<h4>Recent work</h4>${list(d.recentWork)}` : ""}
      ${d.tone ? `<h4>How they sound</h4><p class="small">${esc(d.tone)}</p>` : ""}
      ${d.hooks?.length ? `<h4>Things the letter can reference <span class="hint">uncheck any you don't want</span></h4><div class="stack" style="gap:6px">${d.hooks.map((h, i) => `<label class="check" style="align-items:flex-start"><input type="checkbox" data-hook="${i}" ${off.includes(i) ? "" : "checked"}><span><b>${esc(h.angle)}</b>: ${esc(h.detail)}${link(h.source)}</span></label>`).join("")}</div>` : ""}
      ${d.caution?.length ? `<h4>Be careful</h4>${list(d.caution)}` : ""}
      <p class="small muted" style="margin-top:8px">${esc(d.confidence || "")}${r.sources?.length ? ` · ${r.sources.length} page${r.sources.length === 1 ? "" : "s"} read` : ""}</p></div>`;
  },
  bind: (el) => {
    $("#briefRefresh", el)?.addEventListener("click", () => { S.ui.briefOff = []; runAI("brief", "companyBrief", { company: S.ui.job.company || S.results.brief?.data?.company, role: S.ui.job.title, refresh: true }, { label: "Researching again…", expect: 60 }); });
    el.addEventListener("change", (e) => {
      const i = e.target.dataset.hook;
      if (i == null) return;
      const off = new Set(S.ui.briefOff || []);
      e.target.checked ? off.delete(+i) : off.add(+i);
      S.ui.briefOff = [...off];
    });
  },
};
slots.humanize = {
  render: (r) => `<div class="notice good small" style="margin-top:10px"><div class="grow"><b>Rewritten in your voice.</b> ${r.data.notes?.length ? esc(r.data.notes.join(" · ")) : ""}</div>${S.results.cover?.data?.previousBody ? `<button class="btn small" id="undoHuman">Undo</button>` : ""}</div>`,
  bind: (el) => $("#undoHuman", el)?.addEventListener("click", () => { const d = S.results.cover.data; d.body = d.previousBody; delete d.previousBody; delete S.results.humanize; refreshSlot("cover"); }),
};

// ================= Interview prep =================
view("interview", "Interview Prep", (main) => {
  main.innerHTML = `${pageHead("Interview prep", "Likely questions with answer outlines from your real experience, a portfolio walkthrough, practical-test tips, questions to ask, and pay guidance.")}
  <div class="split"><div class="card"><h2>Which job?</h2>${jobPickerHTML("iv", { compact: true })}${resumePickerHTML()}
    <button class="btn primary" id="ivRun"><span class="ai-dot"></span>Prepare me</button></div>
  <div>${slotHTML("interview")}</div></div>`;
  bindJobPicker(main);
  bindResumePicker(main);
  $("#ivRun").addEventListener("click", () => {
    if (!hasJob()) return toast("Paste the job description first.", "bad");
    runAI("interview", "interviewPrep", { resume: resumeForAI(pickedResume()), job: jobForAI() }, { label: "Preparing questions and answers from your experience…", expect: 70 });
  });
});
slots.interview = {
  empty: () => `<div class="card empty">Your prep sheet will appear here. Everything is editable.</div>`,
  render: (r) => {
    const d = r.data;
    return `<div class="card" id="ivSheet">
      <h2>Likely questions</h2><ul class="list">${d.likelyQuestions.map((q) => `<li><b contenteditable="true">${esc(q.question)}</b><div class="small muted" contenteditable="true">Why they ask: ${esc(q.whyTheyAsk)}</div><div class="out-block small" style="margin-top:6px" contenteditable="true">${esc(q.answerOutline)}</div></li>`).join("")}</ul>
      <h2 style="margin-top:16px">Portfolio walkthrough</h2>${editableList(d.portfolioWalkthrough)}
      <div class="grid cols-2" style="margin-top:16px"><div><h3>Practical / design test</h3>${editableList(d.practicalTestTips)}</div><div><h3>Questions to ask them</h3>${editableList(d.questionsToAsk)}</div></div>
      <h3 style="margin-top:16px">Things to probe</h3>${editableList(d.thingsToProbe)}
      <h3 style="margin-top:16px">Rate / salary</h3><p contenteditable="true">${esc(d.rateOrSalaryGuidance)}</p>
      <div class="field"><label>My notes</label><textarea id="ivNotes">${esc(d.myNotes || "")}</textarea></div>
      <div class="row end"><button class="btn small" id="ivCopy">Copy all</button><button class="btn small" id="ivPrint">Print</button><button class="btn small primary" id="ivSave">Save</button></div></div>`;
  },
  bind: (el, r) => {
    $("#ivNotes", el).addEventListener("input", (e) => (r.data.myNotes = e.target.value));
    $("#ivCopy", el).addEventListener("click", () => copyText($("#ivSheet", el).innerText));
    $("#ivPrint", el).addEventListener("click", () => printHTML(`<div class="letter">${esc($("#ivSheet", el).innerText)}</div>`));
    $("#ivSave", el).addEventListener("click", () => saveOrUpdateDoc("interview", `Interview prep: ${S.ui.job.title} @ ${S.ui.job.company}`, { ...r.data, editedText: $("#ivSheet", el).innerText }));
  },
};

// ================= Tracker =================
function addDays(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

// Leads you have at an application's company, shown inside the application.
function peopleAtHTML(company) {
  if (!coKey(company)) return "";
  const people = leadsAt(company);
  return `<div class="field"><label>Your leads here</label>${people.length ? `<div class="chips">${people.map((l) => `<span class="chip">${esc(l.name)} · ${esc(LEAD_STATUS_LABEL[l.status] || l.status)}</span>`).join("")}</div>` : `<div class="small muted">None yet.</div>`}<div class="small" style="margin-top:4px"><a href="#/networking" data-close>Open Networking</a> to add leads or check your LinkedIn connections at this company.</div></div>`;
}

// Autofill for the application form: a screenshot of the posting, or its link. Only fills what it actually found.
const SHOT_MAX = 1600;
async function shrinkImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("That file isn't an image I can read.")); i.src = url; });
    const k = Math.min(1, SHOT_MAX / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.88);
  } finally { URL.revokeObjectURL(url); }
}

function bindAutofill(dlg, f) {
  const msg = $("#afMsg", dlg), drop = $("#shotDrop", dlg), go = $("#afGo", dlg);
  const say = (text, kind = "") => { msg.hidden = !text; msg.className = `autofill-msg small ${kind}`; msg.textContent = text; };
  const apply = (d, extra = {}) => {
    if (d.logo) f.dataset.logo = d.logo;
    const put = (name, v) => { const el = f.elements[name]; if (el && v && v !== "Unspecified") { el.value = v; return true; } return false; };
    const got = [put("company", d.company) && "company", put("role", d.role) && "role", put("type", d.type) && "type", put("salary", d.salary), put("platform", d.source) && "applied on", (["interviewing", "offer", "rejected", "ghosted"].includes(d.status) ? put("status", d.status) && "status" : false), put("appliedAt", /^\d{4}-\d{2}-\d{2}$/.test(d.appliedAt || "") && d.appliedAt <= today() ? d.appliedAt : ""), put("url", extra.url) && "link", put("description", extra.description)].filter(Boolean).length;
    const loc = [d.location, d.workplace && d.workplace !== "Unspecified" && !new RegExp(d.workplace, "i").test(d.location || "") ? d.workplace : ""].filter(Boolean).join(" · ");
    if (loc && f.elements.notes && !f.elements.notes.value.includes(loc)) f.elements.notes.value = `${loc}${d.notes ? ` · ${d.notes}` : ""}${f.elements.notes.value ? `\n${f.elements.notes.value}` : ""}`;
    f.status.dispatchEvent(new Event("change"));
    say(`Filled in ${got || "what I could"}. Check it over, then press Save.`, "ok");
  };
  const fromImage = async (file) => {
    if (!file || !/^image\//.test(file.type)) return say("That isn't an image. Paste or drop a screenshot (PNG or JPG).", "bad");
    drop.classList.add("busy"); say("Reading the screenshot…");
    try {
      const data = await shrinkImage(file);
      const r = await api("POST", "/api/ai/jobFromScreenshot", { image: data, mediaType: "image/jpeg" });
      apply(r.data);
    } catch (e) { say(e.message, "bad"); } finally { drop.classList.remove("busy"); }
  };
  drop.addEventListener("click", () => $("#shotFile", dlg).click());
  drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("#shotFile", dlg).click(); } });
  $("#shotFile", dlg).addEventListener("change", (e) => fromImage(e.target.files[0]));
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); fromImage(e.dataTransfer.files[0]); });
  const onPaste = (e) => { const file = [...(e.clipboardData?.files || [])].find((x) => /^image\//.test(x.type)); if (file) { e.preventDefault(); fromImage(file); } };
  document.addEventListener("paste", onPaste);
  dlg.addEventListener("close", () => document.removeEventListener("paste", onPaste));
  const fetchUrl = async () => {
    const url = $("#afUrl", dlg).value.trim();
    if (!url) return say("Paste the posting's link first.", "bad");
    go.disabled = true; say("Reading the posting…");
    try {
      const r = await api("POST", "/api/jobs/from-url", { url });
      apply(r.data, { url: r.url, description: r.description });
    } catch (e) { say(e.message, "bad"); } finally { go.disabled = false; }
  };
  go.addEventListener("click", fetchUrl);
  $("#afUrl", dlg).addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); fetchUrl(); } });
}

// Find real people in a job's hiring chain with Prospeo. Planning is free; searches and email reveals use Prospeo credits.
function findContactDialog(job, onAdd) {
  const d = dialog(`<div class="dlg-body"><h2>Find a contact at ${esc(job.company)}</h2>
    <p class="small muted" style="margin-top:0">Who to reach for <b>${esc(job.title || "this role")}</b>, from the closest to the job upward. Searching and revealing emails use your own Prospeo credits; nothing is spent until you press a button.</p>
    <div id="fcBody"><div class="loading"><div class="spinner"></div>Working out who to look for…</div></div></div>
    <div class="dlg-foot"><span class="grow"></span><button type="button" class="btn" data-close>Close</button></div>`);
  const body = $("#fcBody", d);
  const results = {};
  const personHTML = (p, i, tier) => `<li class="fc-person" data-p="${tier}:${i}"><div class="grow"><b>${esc(p.name || "Name hidden")}</b>${p.linkedin ? ` <a class="small" href="${esc(p.linkedin)}" target="_blank" rel="noopener">LinkedIn ↗</a>` : ""}<div class="small muted">${esc(p.title)}${p.location ? ` · ${esc(p.location)}` : ""}</div><div class="small fc-email"></div></div>
    <div class="row" style="gap:6px;flex-wrap:nowrap"><button type="button" class="btn small" data-act="email">Reveal email</button><button type="button" class="btn small" data-act="add">Add to contacts</button><button type="button" class="btn small ghost" data-act="lead">Save as lead</button></div></li>`;
  api("POST", "/api/contacts/plan", { job }).then((plan) => {
    body.innerHTML = `${plan.hasKey ? "" : `<div class="notice warn"><div class="grow">Add your Prospeo API key in <a href="#/settings">Settings</a> to search.</div></div>`}
      <div class="small muted" style="margin:6px 0 10px">${plan.via === "ai" ? "Titles chosen by AI for this role and company." : "Standard titles for this kind of role (turn on an AI key for titles tailored to the company)."}</div>
      ${plan.tiers.map((t, ti) => `<div class="fc-tier"><div class="row" style="flex-wrap:nowrap"><div class="grow"><b>${esc(t.label)}</b><div class="small muted">${esc(t.why)}</div><div class="small faint">${esc(t.titles.join(" · "))}</div></div><button type="button" class="btn small primary" data-search="${ti}" ${plan.hasKey ? "" : "disabled"}>Search</button></div><ul class="list fc-list" data-list="${ti}"></ul></div>`).join("")}`;
    body.addEventListener("click", async (e) => {
      const sb = e.target.closest("[data-search]");
      if (sb) {
        const ti = +sb.dataset.search, list = $(`[data-list="${ti}"]`, body);
        sb.disabled = true; list.innerHTML = `<li class="small muted">Searching…</li>`;
        try {
          const r = await api("POST", "/api/contacts/search", { company: job.company, titles: plan.tiers[ti].titles });
          results[ti] = r.people;
          list.innerHTML = r.people.length ? r.people.map((p, i) => personHTML(p, i, ti)).join("") : `<li class="small muted">No one found for those titles. Try another group.</li>`;
        } catch (err) { list.innerHTML = `<li class="small" style="color:var(--bad)">${esc(err.message)}</li>`; }
        sb.disabled = false; sb.textContent = "Search again";
        return;
      }
      const ab = e.target.closest("[data-act]");
      if (!ab) return;
      const li = ab.closest("[data-p]"), [ti, i] = li.dataset.p.split(":"), p = results[ti][+i];
      const line = () => [p.name, p.title, p.linkedin, p.email].filter(Boolean).join(" · ");
      if (ab.dataset.act === "add") { onAdd(line()); ab.textContent = "Added"; ab.disabled = true; }
      if (ab.dataset.act === "lead") editLead(null, { name: p.name, title: p.title, company: job.company, url: p.linkedin, email: p.email || "", source: "prospeo", relationship: "Cold (no link yet)" });
      if (ab.dataset.act === "email") {
        ab.disabled = true; ab.textContent = "Looking…";
        try {
          const r = await api("POST", "/api/contacts/email", { personId: p.id });
          p.email = r.email;
          $(".fc-email", li).innerHTML = r.email ? `<a href="mailto:${esc(r.email)}">${esc(r.email)}</a> <span class="badge good">${esc(r.status)}</span>` : `<span class="muted">No verified email found.</span>`;
          ab.hidden = true;
        } catch (err) { $(".fc-email", li).innerHTML = `<span style="color:var(--bad)">${esc(err.message)}</span>`; ab.disabled = false; ab.textContent = "Reveal email"; }
      }
    });
  }).catch((err) => { body.innerHTML = errorHTML(err); });
}

function editApplication(t = null, preset = null) {
  const isNew = !t;
  t = t ? clone(t) : { id: uid(), company: "", role: "", url: "", location: "", type: "", salary: "", status: "applied", savedAt: today(), appliedAt: today(), followUpAt: dayAfter(today(), followUpDays()), source: "", contacts: "", notes: "", resumeId: "", coverId: "", description: "", history: [] };
  if (isNew && preset) Object.assign(t, preset);
  const covers = S.documents.items.filter((d) => d.type === "cover");
  const d = dialog(`<form method="dialog"><div class="dlg-body"><h2>${isNew ? (preset ? "Add a current role" : "Add application") : esc(`${t.role} · ${t.company}`)}</h2>
    <div class="autofill" id="autofill">
      <div class="autofill-head"><b>Autofill</b><span class="hint">skip the typing: give me the posting and I'll fill in what I can</span></div>
      <div class="autofill-row">
        <div class="shot-drop" id="shotDrop" tabindex="0" role="button" aria-label="Add a screenshot of the job" title="Click, drop an image, or paste with Ctrl+V"><input type="file" accept="image/*" id="shotFile" hidden><span><b>Screenshot</b></span></div>
        <div class="url-fetch"><input type="url" id="afUrl" placeholder="…or paste the posting's link" value="${esc(t.url)}"><button type="button" class="btn" id="afGo">Fetch</button></div>
      </div>
      <div class="autofill-msg small" id="afMsg" hidden></div>
    </div>
    <div class="grid cols-2">
      <div class="field"><label>Company</label><input type="text" name="company" value="${esc(t.company)}" required></div>
      <div class="field"><label>Role</label><input type="text" name="role" value="${esc(t.role)}" required></div>
      <div class="field"><label>Status</label><select name="status">${STATUSES.map((s) => `<option value="${s}" ${t.status === s ? "selected" : ""}>${STATUS_LABEL[s]}</option>`).join("")}</select></div>
      <div class="field"><label>Type</label><select name="type"><option value="">—</option>${JOB_TYPES.map((x) => `<option ${t.type === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
      <div class="field"><label>Date applied <span class="hint">back-date it if you applied earlier</span></label><input type="date" name="appliedAt" value="${esc(t.appliedAt)}" max="${today()}"></div>
      <div class="field"><label>Follow up on</label><div class="row" style="flex-wrap:nowrap"><input type="date" name="followUpAt" value="${esc(t.followUpAt)}"><button type="button" class="btn small" data-plus="7">+7d</button></div></div>
      <div class="field" data-rolefield ${["accepted", "working", "ended"].includes(t.status) ? "" : "hidden"}><label>Start date</label><input type="date" name="startAt" value="${esc(t.startAt || "")}"></div>
      <div class="field" data-rolefield ${["working", "ended"].includes(t.status) ? "" : "hidden"}><label>End date <span class="hint">if it ended or has a set end</span></label><input type="date" name="endAt" value="${esc(t.endAt || "")}"></div>
      <div class="field"><label>Posting URL</label><input type="url" name="url" value="${esc(t.url)}"></div>
      <div class="field"><label>Applied on <span class="hint">LinkedIn, the company site, a referral…</span></label><input type="text" name="platform" list="srcList" value="${esc(t.platform || "")}" placeholder="${esc(appPlatform(t) === "Not set" ? "Worked out from the link" : appPlatform(t))}"><datalist id="srcList">${["LinkedIn", "Indeed", "Glassdoor", "ZipRecruiter", "Company website", "Greenhouse", "Lever", "Workday", "Behance", "Email", "Referral", "Recruiter"].map((x) => `<option value="${x}">`).join("")}</datalist></div>
      <div class="field"><label>Salary / rate</label><input type="text" name="salary" value="${esc(t.salary)}"></div>
      <div class="field"><label>Resume used</label><select name="resumeId"><option value="">—</option>${S.resumes.items.map((r) => `<option value="${esc(r.id)}" ${t.resumeId === r.id ? "selected" : ""}>${esc(r.name)}</option>`).join("")}</select></div>
      <div class="field"><label>Cover letter used</label><select name="coverId"><option value="">—</option>${covers.map((c) => `<option value="${esc(c.id)}" ${t.coverId === c.id ? "selected" : ""}>${esc(c.title)}</option>`).join("")}</select></div>
    </div>
    <div class="field contacts-field"><div class="label-row"><label>Contacts <span class="hint">recruiter, referrer, hiring manager</span></label><button type="button" class="btn small" id="findContact"><span class="ai-dot"></span>Find a contact</button></div><textarea name="contacts" style="min-height:60px">${esc(t.contacts)}</textarea></div>
    <div class="field"><label>Notes</label><textarea name="notes">${esc(t.notes)}</textarea></div>
    ${peopleAtHTML(t.company)}
    <details><summary class="small" style="cursor:pointer">Job description</summary><textarea name="description" class="tall" style="margin-top:6px">${esc(t.description)}</textarea></details>
    ${t.history?.length ? `<p class="small muted" style="margin-top:10px">History: ${t.history.map((h) => `${STATUS_LABEL[h.status]} ${fmtDate(h.at)}`).join(" → ")}</p>` : ""}
  </div><div class="dlg-foot">${isNew ? "" : `<button type="button" class="btn ghost danger" data-delete>Delete</button><button type="button" class="btn ghost" data-archive>${t.archived ? "Restore" : "Archive"}</button><button type="button" class="btn ghost" data-use>Use this job in tools</button>`}<span class="grow"></span><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" value="save">Save</button></div></form>`, {
    onOpen: (dlg) => {
      const f = $("form", dlg);
      bindAutofill(dlg, f);
      $("#findContact", dlg).addEventListener("click", () => {
        if (!f.company.value.trim()) return toast("Enter the company first.", "bad");
        findContactDialog({ company: f.company.value.trim(), title: f.role.value.trim(), description: f.description.value, url: f.url.value }, (line) => { f.contacts.value = `${f.contacts.value.trim() ? `${f.contacts.value.trim()}\n` : ""}${line}`; toast("Added to Contacts. Press Save to keep it."); });
      });
      $("[data-plus]", dlg).addEventListener("click", () => (f.followUpAt.value = dayAfter(f.appliedAt.value || today(), followUpDays())));
      f.status.addEventListener("change", () => {
        const sv = f.status.value;
        $$("[data-rolefield]", dlg).forEach((el, i) => { el.hidden = i === 0 ? !["accepted", "working", "ended"].includes(sv) : !["working", "ended"].includes(sv); });
        if (sv === "working" && !f.startAt.value) f.startAt.value = today();
        if (sv === "ended" && !f.endAt.value) f.endAt.value = today();
        if (sv === "saved") f.appliedAt.value = f.followUpAt.value = "";
        if (f.status.value === "applied" && !f.appliedAt.value) f.appliedAt.value = today();
        if (["applied", "interviewing"].includes(f.status.value) && !f.followUpAt.value) f.followUpAt.value = dayAfter(f.appliedAt.value || today(), followUpDays());
      });
      // Entering an earlier application date moves the reminder with it (unless you set your own).
      f.appliedAt.addEventListener("change", () => { if (f.appliedAt.value && ["applied", "interviewing"].includes(f.status.value) && (!f.followUpAt.value || f.followUpAt.value === (f.followUpAt.dataset.auto || t.followUpAt))) { f.followUpAt.value = dayAfter(f.appliedAt.value, followUpDays()); f.followUpAt.dataset.auto = f.followUpAt.value; } });
      $("[data-delete]", dlg)?.addEventListener("click", () => {
        if (!confirm("Delete this application?")) return;
        S.tracker.items = S.tracker.items.filter((x) => x.id !== t.id);
        save("tracker");
        S.net = null;
        dlg.close();
        rerender();
      });
      $("[data-archive]", dlg)?.addEventListener("click", () => { archiveApp(t.id, !t.archived); dlg.close(); });
      $("[data-use]", dlg)?.addEventListener("click", () => { setWorkingJob({ title: f.role.value, company: f.company.value, url: f.url.value, description: f.description.value, type: f.type.value, salary: f.salary.value }); dlg.close(); toast("Loaded into Resume tailoring, Cover Letters, Networking and Interview Prep"); });
      f.addEventListener("submit", () => {
        const fd = Object.fromEntries(new FormData(f));
        if (fd.status !== t.status || isNew) (t.history ||= []).push({ status: fd.status, at: new Date().toISOString() });
        const dateMoved = fd.followUpAt !== (t.followUpAt || "");
        Object.assign(t, fd);
        if (t.status === "saved") Object.assign(t, { appliedAt: "", followUpAt: "" });
        if (f.dataset.logo) t.logo = f.dataset.logo;
        if (dateMoved) delete t.followUpDone; // a new reminder date makes the reminder live again
        if (t.archived) t.archived = true;
        const i = S.tracker.items.findIndex((x) => x.id === t.id);
        if (i >= 0) S.tracker.items[i] = t;
        else S.tracker.items.unshift(t);
        save("tracker");
        S.net = null;
        rerender();
      });
    },
  });
  return d;
}

const monthOf = (t) => String(t.appliedAt || t.savedAt || (t.history?.[0]?.at || "").slice(0, 10) || "").slice(0, 7);
const monthLabel = (m) => (m ? new Date(`${m}-15T12:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" }) : "No date");
// Roles you have accepted or are working in now, kept apart from the application pipeline.
const monthsBetween = (a, b) => { const d = Math.max(0, Math.round((new Date(b) - new Date(a)) / 86400000)); return d < 45 ? `${d} day${d === 1 ? "" : "s"}` : d < 700 ? `${Math.round(d / 30.4)} months` : `${(d / 365).toFixed(1)} years`; };
function rolesHTML(list) {
  if (!list.length) return `<div class="card empty">Nothing here yet. When an offer is accepted or you start a job, set its status to <b>Accepted</b> or <b>Currently working</b> and it shows up here. You can also <a href="#" id="addRole2">add a role</a> that didn't come through the tracker.</div>`;
  const sorted = [...list].sort((a, b) => (a.status === b.status ? String(b.startAt || "").localeCompare(String(a.startAt || "")) : a.status === "working" ? -1 : 1));
  return `<div class="roles">${sorted.map((t) => {
    const working = t.status === "working";
    const when = t.startAt ? (working ? `Since ${fmtDate(t.startAt)} · ${monthsBetween(t.startAt, today())}` : t.startAt > today() ? `Starts ${fmtDate(t.startAt)}` : `Start date ${fmtDate(t.startAt)}`) : "No start date yet";
    return `<div class="role-card ${working ? "working" : "accepted"}" data-app="${esc(t.id)}" tabindex="0" role="button">
      <div class="rc-head"><div><div class="ac-role">${esc(t.role)}</div><div class="ac-co">${esc(t.company)}</div></div><span class="badge ${working ? "good" : "accent"}">${working ? "Working" : "Accepted"}</span></div>
      <div class="rc-meta small muted">${[when, t.type, t.salary, t.location].filter(Boolean).map(esc).join(" · ")}</div>
      ${t.notes ? `<div class="rc-notes small">${esc(t.notes.slice(0, 200))}${t.notes.length > 200 ? "…" : ""}</div>` : ""}
      <div class="rc-actions">${working ? "" : `<button class="btn small" data-role="start" data-id="${esc(t.id)}">Mark as started</button>`}<button class="btn small ghost" data-role="end" data-id="${esc(t.id)}">Mark as ended</button><button class="btn small ghost" data-role="edit" data-id="${esc(t.id)}">Edit</button></div></div>`;
  }).join("")}</div>`;
}
const DONE_STATUSES = ["rejected", "ghosted", "withdrawn"];

function archiveApp(id, on = true) {
  const t = S.tracker.items.find((x) => x.id === id);
  if (!t) return;
  t.archived = on;
  if (on) t.archivedAt = new Date().toISOString(); else delete t.archivedAt;
  save("tracker");
  S.net = null;
  toast(on ? "Archived. Find it under Archived." : "Restored");
  renderNav();
  rerender();
}

function deleteApp(id) {
  const t = S.tracker.items.find((x) => x.id === id);
  if (!t || !confirm(`Delete “${t.role}” at ${t.company}? This can't be undone. (Archive keeps it but hides it.)`)) return;
  S.tracker.items = S.tracker.items.filter((x) => x.id !== id);
  save("tracker");
  S.net = null;
  toast("Deleted");
  renderNav();
  rerender();
}

// Where an application was made. A platform you set wins; otherwise it's read from the link or the job source.
const APPLY_HOSTS = [[/linkedin\./, "LinkedIn"], [/indeed\./, "Indeed"], [/glassdoor\./, "Glassdoor"], [/ziprecruiter\./, "ZipRecruiter"], [/greenhouse\.io/, "Greenhouse"], [/lever\.co/, "Lever"], [/ashbyhq\.com/, "Ashby"], [/myworkdayjobs\.|workday\./, "Workday"], [/wellfound\.|angel\.co/, "Wellfound"], [/builtin/, "Built In"], [/behance\./, "Behance"], [/dribbble\./, "Dribbble"], [/upwork\./, "Upwork"], [/fiverr\./, "Fiverr"], [/workingnotworking\./, "Working Not Working"], [/smartrecruiters\./, "SmartRecruiters"], [/icims\./, "iCIMS"], [/jobvite\./, "Jobvite"], [/bamboohr\./, "BambooHR"], [/workable\./, "Workable"], [/monster\./, "Monster"], [/dice\.com/, "Dice"]];
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; } };
function appPlatform(t) {
  if (t.platform) return t.platform;
  const host = hostOf(t.url);
  const known = host && APPLY_HOSTS.find(([re]) => re.test(host));
  if (known) return known[1];
  if (t.source && !AGGREGATORS.has(t.source) && !/^(manual|autofill|web)$/i.test(t.source)) return platformName(t.source);
  return host ? "Company website" : "Not set";
}
const PLATFORM_HUES = { LinkedIn: 210, Indeed: 228, Glassdoor: 150, ZipRecruiter: 110, Greenhouse: 165, Lever: 250, Ashby: 275, Workday: 30, Wellfound: 0, Behance: 220, Dribbble: 335, Upwork: 95, "Company website": 185 };
const hueOf = (s) => [...String(s || "")].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const platformPill = (name) => `<span class="pf-pill ${name === "Not set" ? "none" : ""}" style="--hue:${PLATFORM_HUES[name] ?? hueOf(name)}">${esc(name)}</span>`;
// A company's icon: its initial, covered by its logo. The logo is copied into your data the first time it loads
// (see keepLogos), so it can't be forgotten when a site's image link expires or the job's platform changes.
const isLogo = (x) => /^(https:\/\/|data:image\/)/.test(x || "");
const companyKey = (name) => String(name || "").toLowerCase().replace(/\b(inc|llc|ltd|co|corp|gmbh)\b|[^a-z0-9]/g, "");
function ownSite(t) {
  return appPlatform({ ...t, platform: "" }) === "Company website" ? hostOf(t.url) : "";
}
function logoSources(t) {
  const same = S.tracker.items.filter((x) => x !== t && companyKey(x.company) === companyKey(t.company));
  const saved = [t, ...same].map((x) => x.logo).filter(isLogo);
  const site = [t, ...same].map(ownSite).find(Boolean);
  return [...new Set([...saved.filter((x) => x.startsWith("data:")), ...saved, site && `https://${site}/favicon.ico`].filter(Boolean))];
}
function companyIcon(t) {
  const src = logoSources(t)[0];
  return `<span class="co-icon" style="--hue:${hueOf(t.company)}">${esc(String(t.company || "?").trim().charAt(0).toUpperCase())}${src ? `<img src="${esc(src)}" alt="" referrerpolicy="no-referrer"${shownLogos.has(src) ? ' class="ok"' : ""} onerror="this.remove()">` : ""}</span>`;
}
// A logo covers the initial only once it has really loaded, so a redraw never flashes an empty white box.
// Tiny favicons are dropped: stretched to icon size they look broken.
const shownLogos = new Set();
document.addEventListener("load", (e) => {
  const img = e.target;
  if (!img.matches?.(".co-icon img")) return;
  if (img.naturalWidth && img.naturalWidth < 24) return img.remove();
  shownLogos.add(img.getAttribute("src"));
  img.classList.add("ok");
}, true);
const logoTried = new Set();
async function keepLogos() {
  let changed = false;
  for (const t of [...S.tracker.items]) {
    if (t.logo?.startsWith("data:")) continue;
    for (const url of logoSources(t)) {
      if (url.startsWith("data:")) { t.logo = url; changed = true; break; }
      if (logoTried.has(url)) continue;
      logoTried.add(url);
      try {
        const { data } = await api("POST", "/api/logo", { url });
        t.logo = data; changed = true;
        break;
      } catch { /* try the next place; the initial stays if there is none */ }
    }
  }
  if (changed) { save("tracker"); if (currentRoute().id === "tracker" && !S.ui.noteFor && !document.querySelector("dialog[open], details.kebab[open]")) rerender(); }
}
// ---------- Job tracker: a LinkedIn-style list (or a board), filtered by stage ----------
const STAGES = [
  ["all", "All", null],
  ["saved", "Pending", ["saved"]],
  ["applied", "Applied", ["applied"]],
  ["responded", "In progress", ["responded"]],
  ["interviewing", "Interview", ["interviewing"]],
  ["offer", "Offer", ["offer"]],
  ["closed", "Closed", ["rejected", "ghosted", "withdrawn", "ended"]],
  ["roles", "Current roles", ["accepted", "working"]],
  ["archived", "Archived", null],
];
const TRACKER_SORTS = [["new", "Newest first"], ["old", "Oldest first"], ["company", "Company A–Z"], ["followup", "Follow-up date"], ["status", "Stage"]];
const dateOf = (t) => t.appliedAt || t.savedAt || "";
const byTrackerSort = (key) => (a, b) => {
  if (key === "company") return String(a.company).localeCompare(String(b.company));
  if (key === "status") return STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status);
  if (key === "followup") return String((!a.followUpDone && a.followUpAt) || "9999").localeCompare(String((!b.followUpDone && b.followUpAt) || "9999"));
  return String(dateOf(key === "old" ? a : b)).localeCompare(String(dateOf(key === "old" ? b : a)));
};
/** "today", "3d ago", "2w ago", "4mo ago". */
function since(day) {
  if (!day) return "";
  const n = Math.round((Date.parse(today()) - Date.parse(day.slice(0, 10))) / 86400000);
  if (!Number.isFinite(n) || n < 0) return fmtDate(day);
  return n === 0 ? "today" : n < 14 ? `${n}d ago` : n < 61 ? `${Math.floor(n / 7)}w ago` : `${Math.floor(n / 30)}mo ago`;
}

view("tracker", "Tracker", (main) => {
  const all = S.tracker.items;
  const stage = STAGES.some(([id]) => id === S.ui.trackerTab) ? S.ui.trackerTab : "all";
  const layout = ls.get("trackerLayout", "list");
  const month = S.ui.trackerMonth || "";
  const platform = S.ui.trackerPlatform || "";
  const sort = S.ui.trackerSort || "new";
  const tq = (S.ui.trackerSearch || "").toLowerCase();
  const picked = (S.ui.trackerPicked ||= new Set());

  const inStage = (t, id) => {
    if (id === "archived") return !!t.archived;
    if (t.archived) return id === "all" && !!tq; // searching everything also finds what was tucked away
    const st = STAGES.find((x) => x[0] === id)[2];
    return !st || st.includes(t.status);
  };
  const matchesFilters = (t) => (!month || monthOf(t) === month) && (!platform || appPlatform(t) === platform)
    && (!tq || `${t.role} ${t.company} ${t.notes} ${t.contacts} ${t.location} ${appPlatform(t)}`.toLowerCase().includes(tq));
  const filtered = all.filter(matchesFilters);
  const items = filtered.filter((t) => inStage(t, stage)).sort(byTrackerSort(sort));
  for (const id of [...picked]) if (!items.some((t) => t.id === id)) picked.delete(id);

  const months = [...new Set(all.map(monthOf))].filter(Boolean).sort().reverse();
  const platforms = [...new Set(all.map(appPlatform))].sort();
  const due = all.filter(isFollowUpDue);
  const sent = all.filter((t) => !t.archived && (t.appliedAt || ["applied", "responded", "interviewing", "offer", "rejected", "ghosted", "withdrawn"].includes(t.status)));
  const heard = sent.filter((t) => ["responded", "interviewing", "offer", "accepted", "working", "ended", "rejected"].includes(t.status)).length;
  const doneCount = all.filter((t) => !t.archived && DONE_STATUSES.includes(t.status)).length;

  const menu = (t) => `<details class="kebab"><summary aria-label="More actions for ${esc(t.role)} at ${esc(t.company)}">⋯</summary><div class="kebab-pop">
    <div class="kebab-label">Move to</div>${STATUSES.filter((x) => x !== t.status).map((x) => `<button data-move="${x}" data-id="${esc(t.id)}">${STATUS_LABEL[x]}</button>`).join("")}<hr>
    <button data-tact="edit" data-id="${esc(t.id)}">Edit details</button>
    ${/^https?:/.test(t.url || "") ? `<a href="${esc(t.url)}" target="_blank" rel="noopener">Open posting ↗</a>` : ""}
    <button data-tact="tailor" data-id="${esc(t.id)}">Tailor resume</button>
    <button data-tact="archive" data-id="${esc(t.id)}">${t.archived ? "Restore" : "Archive"}</button>
    <button class="danger" data-tact="delete" data-id="${esc(t.id)}">Delete</button></div></details>`;

  const when = (t) => (t.status === "saved" ? `Added ${since(t.savedAt)}` : t.appliedAt ? `Applied ${since(t.appliedAt)}` : STATUS_LABEL[t.status]);
  const notes = (t) => (S.ui.noteFor === t.id
    ? `<textarea class="note-edit" data-note="${esc(t.id)}" aria-label="Note about ${esc(t.company)}" placeholder="Who you talked to, what you sent…">${esc(t.notes)}</textarea>`
    : t.notes ? `<button class="note-text" data-noteopen="${esc(t.id)}" title="Edit note">${esc(t.notes)}</button>`
    : `<button class="note-add" data-noteopen="${esc(t.id)}">+ Add note</button>`);
  const ask = (t) => {
    if (t.archived) return "";
    if (isFollowUpDue(t)) return `<div class="followup" title="It's been ${followUpDays()}+ days since you applied"><span>⏰ Follow up</span><button class="link" data-tact="fudone" data-id="${esc(t.id)}" aria-label="Clear this reminder for good">Clear</button></div>`;
    if (t.status === "applied" && (!t.askAfter || t.askAfter <= today())) return `<div class="heard"><span>Did you hear back?</span><button class="pill-btn" data-heard="yes" data-id="${esc(t.id)}">Yes</button><button class="pill-btn" data-heard="no" data-id="${esc(t.id)}">Not yet</button></div>`;
    if (t.status === "saved") return `<div class="heard"><span>Not applied yet</span><button class="pill-btn" data-tact="tailor" data-id="${esc(t.id)}">Tailor resume</button><button class="pill-btn" data-move="applied" data-id="${esc(t.id)}">I applied</button></div>`;
    return `<span class="badge st-chip st-${t.status}">${STATUS_LABEL[t.status]}</span>`;
  };
  const row = (t) => {
    const leads = leadsAt(t.company).length;
    return `<li class="jt-row ${t.archived ? "dim" : ""}">
      <input type="checkbox" data-pick="${esc(t.id)}" ${picked.has(t.id) ? "checked" : ""} aria-label="Select ${esc(t.role)} at ${esc(t.company)}">
      ${companyIcon(t)}
      <div class="jt-main"><button class="jt-title" data-app="${esc(t.id)}">${esc(t.role)}</button>
        <div class="jt-co">${esc([t.company, t.location].filter(Boolean).join(" · "))}</div>
        <div class="jt-meta"><span>${esc(when(t))}</span>${appPlatform(t) !== "Not set" ? platformPill(appPlatform(t)) : ""}${t.salary ? `<span>${esc(t.salary)}</span>` : ""}${leads ? `<span class="badge accent">${leads} lead${leads > 1 ? "s" : ""}</span>` : ""}${t.archived ? '<span class="badge">archived</span>' : ""}</div></div>
      <div class="jt-notes">${notes(t)}</div>
      <div class="jt-ask">${ask(t)}</div>
      ${menu(t)}</li>`;
  };

  const card = (t) => `<div class="app-card ${t.archived ? "dim" : ""}" data-app="${esc(t.id)}" tabindex="0" role="button">
    <div class="ac-top">${companyIcon(t)}<div class="ac-name"><div class="ac-role">${esc(t.role)}</div><div class="ac-co">${esc(t.company)}</div></div></div>
    <div class="ac-chips">${platformPill(appPlatform(t))}</div><div class="ac-when">${esc(when(t))}</div>
    ${isFollowUpDue(t) ? `<div class="followup"><span>⏰ Follow up</span><button class="link" data-tact="fudone" data-id="${esc(t.id)}">Clear</button></div>` : ""}</div>`;

  const emptyText = !all.length ? "No applications yet. Add one, or press “I applied” or “Save” on any job."
    : tq ? `No applications match “${esc(S.ui.trackerSearch)}”.` : stage === "archived" ? "Nothing archived. Archive an application to tuck it away without deleting it." : "Nothing in this stage.";
  let body;
  if (stage === "roles") body = rolesHTML(all.filter((t) => ROLE_STATUSES.includes(t.status) && !t.archived));
  else if (layout === "board" && stage !== "archived") {
    const lanes = STAGES.filter(([id]) => !["all", "roles", "archived"].includes(id));
    const shown = filtered.filter((t) => !t.archived).sort(byTrackerSort(sort));
    body = `<div class="kanban" style="grid-template-columns:repeat(${lanes.length}, minmax(160px, 1fr))">${lanes.map(([id, label, sts]) => {
      const g = shown.filter((t) => sts.includes(t.status));
      return `<section class="lane st-${id}${g.length ? "" : " empty"}" aria-label="${label}"><h4><span class="dot"></span><span class="lane-name">${label}</span>${g.length ? `<span class="lane-count">${g.length}</span>` : ""}</h4>${g.length ? g.map(card).join("") : `<div class="lane-empty">Nothing yet</div>`}</section>`;
    }).join("")}</div>`;
  } else body = items.length ? `<div class="card jt-card">
      <div class="jt-head"><input type="checkbox" id="pickAll" ${picked.size === items.length ? "checked" : ""} aria-label="Select all"><span class="jt-head-job">${picked.size ? `${picked.size} selected <button class="btn small" id="bulkArchive">${stage === "archived" ? "Restore" : "Archive"}</button> <button class="btn small ghost danger" id="bulkDelete">Delete</button>` : "Jobs"}</span><span>Notes</span><span></span></div>
      <ul class="jt-list">${items.map(row).join("")}</ul></div>` : `<div class="card empty">${emptyText}</div>`;

  main.innerHTML = `${pageHead("Job tracker", "", `<button class="btn" id="csvBtn">Export CSV</button><button class="btn" id="addRole">+ Add a current role</button><button class="btn primary" id="addApp">+ Add</button>`)}
  <div class="jt-stats">
    <span><b>${sent.length}</b> applied</span><span><b>${sent.filter((t) => t.appliedAt && t.appliedAt >= addDays(-7)).length}</b> in the last 7 days</span><span><b>${sent.filter((t) => t.status === "applied").length}</b> waiting</span><span><b>${sent.length ? `${Math.round((heard / sent.length) * 100)}%` : "—"}</b> heard back</span>${due.length ? `<span class="due"><b>${due.length}</b> follow-up${due.length > 1 ? "s" : ""} due</span>` : ""}
  </div>
  <div class="jt-bar">
    <div class="jt-pills" role="tablist">${STAGES.map(([id, label]) => `<button role="tab" aria-selected="${id === stage}" data-stage="${id}">${label}${id === "all" ? "" : ` · ${all.filter((t) => (id === "archived" ? t.archived : !t.archived && STAGES.find((x) => x[0] === id)[2].includes(t.status))).length}`}</button>`).join("")}</div>
  </div>
  <div class="jt-tools">
    <input type="search" id="trackerSearch" placeholder="Search applications…" value="${esc(S.ui.trackerSearch || "")}">
    <select id="trPlatform" class="mini" aria-label="Where you applied"><option value="">Any platform</option>${platforms.map((p) => `<option ${p === platform ? "selected" : ""}>${esc(p)}</option>`).join("")}</select>
    <select id="trMonth" class="mini" aria-label="Month"><option value="">All months</option>${months.map((m) => `<option value="${m}" ${m === month ? "selected" : ""}>${esc(monthLabel(m))}</option>`).join("")}</select>
    <span class="grow"></span>
    <select id="trSort" class="mini" aria-label="Sort by">${TRACKER_SORTS.map(([v, l]) => `<option value="${v}" ${v === sort ? "selected" : ""}>${l}</option>`).join("")}</select>
    ${stage === "closed" && doneCount ? `<button class="btn small" id="archiveDone">Archive all ${doneCount} closed</button>` : ""}
    <div class="seg" role="radiogroup" aria-label="Layout">${[["list", "List"], ["board", "Board"]].map(([v, l]) => `<label><input type="radio" name="trLayout" value="${v}" ${layout === v ? "checked" : ""}>${l}</label>`).join("")}</div>
  </div>
  ${body}`;

  const find = (id) => S.tracker.items.find((x) => x.id === id);
  const commit = () => { save("tracker"); S.net = null; renderNav(); rerender(); };
  const move = (x, to) => {
    x.status = to;
    (x.history ||= []).push({ status: to, at: new Date().toISOString() });
    if (to !== "saved" && !x.appliedAt) x.appliedAt = today();
    if (to === "working") x.startAt ||= today();
    commit();
  };
  const setArchived = (list, on) => { for (const x of list) { x.archived = on; x.archivedAt = on ? new Date().toISOString() : ""; } picked.clear(); commit(); };

  $("#addApp").addEventListener("click", () => editApplication());
  $("#addRole").addEventListener("click", () => editApplication(null, { status: "working", startAt: today(), appliedAt: "", followUpAt: "" }));
  $("#addRole2")?.addEventListener("click", (e) => { e.preventDefault(); $("#addRole").click(); });
  $("#trackerSearch").addEventListener("input", debounce((e) => {
    S.ui.trackerSearch = e.target.value;
    rerender();
    const el = $("#trackerSearch");
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }, 250));
  $("#trSort").addEventListener("change", (e) => { S.ui.trackerSort = e.target.value; rerender(); });
  $("#trPlatform").addEventListener("change", (e) => { S.ui.trackerPlatform = e.target.value; rerender(); });
  $("#trMonth").addEventListener("change", (e) => { S.ui.trackerMonth = e.target.value; rerender(); });
  main.addEventListener("change", (e) => {
    if (e.target.name === "trLayout") { ls.set("trackerLayout", e.target.value); rerender(); }
    if (e.target.id === "pickAll") { if (e.target.checked) items.forEach((t) => picked.add(t.id)); else picked.clear(); rerender(); }
    const id = e.target.dataset.pick;
    if (id) { if (e.target.checked) picked.add(id); else picked.delete(id); rerender(); }
  });
  main.addEventListener("input", (e) => {
    const x = e.target.dataset.note && find(e.target.dataset.note);
    if (x) { x.notes = e.target.value; save("tracker"); }
  });
  main.addEventListener("focusout", (e) => { if (e.target.matches("[data-note]")) { S.ui.noteFor = ""; setTimeout(() => { if (main.isConnected) rerender(); }, 150); } });
  $(".note-edit", main)?.focus();
  // Only one ⋯ menu open at a time.
  $$("details.kebab", main).forEach((d) => d.addEventListener("toggle", () => { if (d.open) $$("details.kebab[open]", main).forEach((o) => { if (o !== d) o.open = false; }); }));
  main.addEventListener("click", (e) => {
    $$("details.kebab[open]", main).forEach((d) => { if (!d.contains(e.target)) d.open = false; });
    const b = (sel) => e.target.closest(sel);
    let hit;
    if ((hit = b("[data-stage]"))) { S.ui.trackerTab = hit.dataset.stage; picked.clear(); return rerender(); }
    if ((hit = b("[data-move]"))) return move(find(hit.dataset.id), hit.dataset.move);
    if ((hit = b("[data-heard]"))) {
      const x = find(hit.dataset.id);
      if (hit.dataset.heard === "yes") { toast("Nice. Moved to In progress."); return move(x, "responded"); }
      x.askAfter = dayAfter(today(), 7);
      return commit();
    }
    if ((hit = b("[data-noteopen]"))) { S.ui.noteFor = hit.dataset.noteopen; return rerender(); }
    if ((hit = b("[data-tact]"))) {
      e.stopPropagation();
      const x = find(hit.dataset.id);
      if (!x) return;
      const act = hit.dataset.tact;
      if (act === "fudone") { x.followUpDone = true; return commit(); }
      if (act === "edit") return editApplication(x);
      if (act === "tailor") { setWorkingJob({ title: x.role, company: x.company, location: x.location, type: x.type, url: x.url, description: x.description }); S.ui.resumeId = x.resumeId || S.ui.resumeId; return openResumes("tailor"); }
      return act === "delete" ? deleteApp(x.id) : archiveApp(x.id, !x.archived);
    }
    if (b("#bulkArchive")) return setArchived(items.filter((t) => picked.has(t.id)), stage !== "archived");
    if (b("#bulkDelete")) {
      if (!confirm(`Delete ${picked.size} application${picked.size > 1 ? "s" : ""}? This can't be undone.`)) return;
      S.tracker.items = S.tracker.items.filter((t) => !picked.has(t.id));
      picked.clear();
      return commit();
    }
    if (b("#archiveDone")) {
      const list = all.filter((t) => !t.archived && DONE_STATUSES.includes(t.status));
      if (confirm(`Archive ${list.length} rejected / withdrawn / no-reply application${list.length > 1 ? "s" : ""}? You can restore them from Archived.`)) setArchived(list, true);
      return;
    }
    if ((hit = b("[data-role]"))) {
      e.stopPropagation();
      const x = find(hit.dataset.id);
      if (!x) return;
      if (hit.dataset.role === "edit") return editApplication(x);
      const to = hit.dataset.role === "start" ? "working" : "ended";
      if (to === "working") x.startAt = x.startAt && x.startAt <= today() ? x.startAt : today(); else x.endAt = x.endAt || today();
      toast(to === "working" ? "Marked as started" : "Marked as ended. It moved to Closed.");
      return move(x, to);
    }
    if (b("a,input,textarea,summary,.kebab")) return;
    if ((hit = b("[data-app]"))) editApplication(find(hit.dataset.app));
  });
  main.addEventListener("keydown", (e) => { const a = e.target.closest(".app-card[data-app]"); if (a && e.key === "Enter" && e.target === a) editApplication(find(a.dataset.app)); });
  $("#csvBtn").addEventListener("click", () => {
    const cols = ["company", "role", "platform", "status", "month", "type", "salary", "appliedAt", "startAt", "endAt", "followUpAt", "archived", "url", "contacts", "notes"];
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    download(`applications-${today()}.csv`, [cols.join(","), ...all.map((t) => cols.map((c) => q(c === "platform" ? appPlatform(t) : c === "month" ? monthOf(t) : c === "archived" ? (t.archived ? "yes" : "") : t[c])).join(","))].join("\n"), "text/csv");
  });
  keepLogos();
});

// ================= Settings =================
// ================= Library: everything generated, kept between sessions =================
const DOC_TYPES = {
  evaluation: { label: "Evaluation", view: "resumes", tab: "tailor", key: "evaluate" },
  tailor: { label: "Tailored resume", view: "resumes", tab: "tailor", key: "tailor" },
  cover: { label: "Cover letter", view: "cover", key: "cover" },
  interview: { label: "Interview prep", view: "interview", key: "interview" },
  referral: { label: "Networking plan", view: "networking", key: "referral" },
  outreach: { label: "Outreach", view: "networking", key: "outreach" },
  company: { label: "Company check", view: "companies", key: "company" },
  angles: { label: "Interest angles", view: "interests", key: "angles" },
  brief: { label: "Company brief", view: "cover", key: "brief" },
};
// AI task -> what it is filed as. Anything not listed here is not archived.
const ARCHIVE_TASKS = { evaluate: "evaluation", tailor: "tailor", coverLetter: "cover", interviewPrep: "interview", referralPlan: "referral", outreach: "outreach", companyResearch: "company", interestAngles: "angles", companyBrief: "brief" };
const docJobLabel = (j) => [j?.title, j?.company].filter(Boolean).join(" @ ");

function docTitle(type, job, r, body) {
  const j = docJobLabel(job);
  if (type === "evaluation") return `Evaluation: ${j || "job"}`;
  if (type === "tailor") return `Tailored: ${S.ui.tailorBase?.resumeName || "resume"} → ${job.company || job.title || "job"}`;
  if (type === "cover") return j || "Cover letter";
  if (type === "interview") return `Interview prep: ${j || "job"}`;
  if (type === "referral") return `Networking plan: ${job.company || job.title || "job"}`;
  if (type === "outreach") return `Outreach: ${body?.options?.channel || "messages"}${job.company ? ` · ${job.company}` : ""}`;
  if (type === "company") return `Company check: ${r.data?.company || body?.company || ""}`;
  if (type === "brief") return `Company brief: ${r.data?.company || body?.company || ""}`;
  return `Interest angles: ${j || "job"}`;
}

// Called after every successful AI run. Keeps a copy so nothing is lost when the app closes.
function archiveResult(task, r, body) {
  const type = ARCHIVE_TASKS[task];
  if (!type || !r?.data || r.cached) return;
  const isCompany = type === "company" || type === "brief";
  const jobFull = isCompany ? { title: body?.role || "", company: body?.company || r.data.company || "" } : clone(S.ui.job);
  const doc = {
    id: uid(), type, auto: true, createdAt: new Date().toISOString(),
    title: docTitle(type, jobFull, r, body),
    job: { title: jobFull.title || "", company: jobFull.company || "" },
    jobInput: isCompany ? null : { ...jobFull, description: String(jobFull.description || "").slice(0, 12000) },
    data: clone(r.data),
    extra: clone({ formatReport: r.formatReport, sources: r.sources, fetchedAt: r.fetchedAt, model: r.model }),
    meta: type === "tailor" ? { base: clone(S.ui.tailorBase) } : type === "outreach" ? { channel: S.ui.outreachChannel } : null,
  };
  S.documents.items.unshift(doc);
  (S.ui.docIds ||= {})[type] = doc.id;
  if (type === "cover") S.ui.coverDocId = doc.id;
  save("documents");
}

// Saves the user's edits onto the auto-archived copy instead of making a duplicate.
function saveOrUpdateDoc(type, title, data) {
  const ex = S.documents.items.find((x) => x.id === S.ui.docIds?.[type]);
  if (ex) { ex.data = data; ex.editedAt = new Date().toISOString(); save("documents"); toast("Saved your edits in the Library"); return ex; }
  const doc = saveDocument(type, title, data);
  (S.ui.docIds ||= {})[type] = doc.id;
  return doc;
}

function openDocument(doc) {
  const spec = DOC_TYPES[doc.type];
  if (!spec) return toast("Don't know how to open this one.", "bad");
  if (doc.jobInput) { Object.assign(S.ui.job, doc.jobInput); saveJob(); }
  S.results[spec.key] = { data: clone(doc.data), ...clone(doc.extra || {}) };
  delete S.errors[spec.key];
  (S.ui.docIds ||= {})[doc.type] = doc.id;
  if (doc.type === "cover") S.ui.coverDocId = doc.id;
  if (doc.type === "tailor" && doc.meta?.base) { S.ui.tailorBase = clone(doc.meta.base); S.ui.tailorChanges = computeChanges(doc.meta.base.original, doc.data.resume, doc.data.missingSkills); }
  if (doc.type === "outreach" && doc.meta?.channel) S.ui.outreachChannel = doc.meta.channel;
  if (spec.tab) openResumes(spec.tab); else go(spec.view);
}

function docDownload(doc) {
  const base = fileSafe(doc.title);
  if (doc.type === "cover" && doc.data?.body) return download(`${base}.txt`, letterText(doc.data, true));
  download(`${base}.json`, JSON.stringify({ type: doc.type, title: doc.title, createdAt: doc.createdAt, job: doc.job, data: doc.data }, null, 2), "application/json");
}

view("library", "Library", (main) => {
  const st = S.ui.lib ||= { q: "", type: "all", sel: [] };
  const items = S.documents.items;
  const kb = (o) => Math.max(1, Math.round(JSON.stringify(o).length / 1024));
  const total = Math.round(JSON.stringify(items).length / 1024);
  const counts = {};
  items.forEach((d) => (counts[d.type] = (counts[d.type] || 0) + 1));
  main.innerHTML = `${pageHead("Library", "Everything Claude generates is kept here automatically, so it's still here next time you open the app. Open anything to keep working on it, or delete what you don't need.")}
  <div class="card">
    <div class="row" style="margin-bottom:10px">
      <input type="search" id="libQ" placeholder="Search by title, company or role" value="${esc(st.q)}" aria-label="Search the library" style="max-width:320px">
      <span class="spacer"></span>
      <span class="small muted" id="libStat">${items.length} item${items.length === 1 ? "" : "s"} · ${total >= 1024 ? `${(total / 1024).toFixed(1)} MB` : `${total} KB`}</span>
    </div>
    <div class="chips" id="libTypes" style="margin-bottom:10px"><button class="chip ${st.type === "all" ? "good" : ""}" data-lt="all">All (${items.length})</button>${Object.entries(DOC_TYPES).filter(([k]) => counts[k]).map(([k, v]) => `<button class="chip ${st.type === k ? "good" : ""}" data-lt="${k}">${v.label} (${counts[k]})</button>`).join("")}</div>
    <div class="row" id="libBar" style="margin-bottom:6px"><label class="check"><input type="checkbox" id="libAll">Select all shown</label><span class="spacer"></span><button class="btn small danger" id="libDelSel" disabled>Delete selected</button></div>
    <div id="libList"></div>
  </div>`;
  const shown = () => {
    const q = st.q.trim().toLowerCase();
    return items.filter((d) => (st.type === "all" || d.type === st.type) && (!q || `${d.title} ${d.job?.company || ""} ${d.job?.title || ""} ${DOC_TYPES[d.type]?.label || ""}`.toLowerCase().includes(q)));
  };
  const drawList = () => {
    const list = shown();
    st.sel = st.sel.filter((id) => items.some((d) => d.id === id));
    $("#libList", main).innerHTML = list.length ? `<ul class="list">${list.map((d) => `<li class="row" style="flex-wrap:nowrap;align-items:center">
      <input type="checkbox" data-lsel="${esc(d.id)}" ${st.sel.includes(d.id) ? "checked" : ""} aria-label="Select ${esc(d.title)}">
      <span class="badge">${esc(DOC_TYPES[d.type]?.label || d.type)}</span>
      <button class="btn ghost small grow" style="justify-content:flex-start;text-align:left;white-space:normal" data-lopen="${esc(d.id)}">${esc(d.title)}</button>
      <span class="small muted" style="white-space:nowrap">${esc(new Date(d.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }))} · ${kb(d)} KB${d.editedAt ? " · edited" : ""}</span>
      <button class="btn small ghost" data-ldl="${esc(d.id)}" title="Download">Download</button>
      <button class="btn small ghost danger" data-ldel="${esc(d.id)}">Delete</button></li>`).join("")}</ul>`
      : `<p class="muted small">${items.length ? "Nothing matches that search." : "Nothing here yet. Evaluations, tailored resumes, cover letters, interview prep, networking plans and company checks will show up here as you make them."}</p>`;
    $("#libDelSel", main).disabled = !st.sel.length;
    $("#libDelSel", main).textContent = st.sel.length ? `Delete selected (${st.sel.length})` : "Delete selected";
    const all = $("#libAll", main);
    all.checked = list.length > 0 && list.every((d) => st.sel.includes(d.id));
    $("#libBar", main).hidden = !items.length;
  };
  const remove = (ids, what) => {
    if (!ids.length || !confirm(`Delete ${what}? This can't be undone.`)) return;
    S.documents.items = S.documents.items.filter((d) => !ids.includes(d.id));
    for (const [t, id] of Object.entries(S.ui.docIds || {})) if (ids.includes(id)) delete S.ui.docIds[t];
    if (ids.includes(S.ui.coverDocId)) S.ui.coverDocId = null;
    st.sel = st.sel.filter((id) => !ids.includes(id));
    save("documents");
    rerender();
  };
  drawList();
  main.addEventListener("input", (e) => { if (e.target.id === "libQ") { st.q = e.target.value; drawList(); } });
  main.addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.lsel) { st.sel = t.checked ? [...new Set([...st.sel, t.dataset.lsel])] : st.sel.filter((id) => id !== t.dataset.lsel); drawList(); }
    if (t.id === "libAll") { const ids = shown().map((d) => d.id); st.sel = t.checked ? [...new Set([...st.sel, ...ids])] : st.sel.filter((id) => !ids.includes(id)); drawList(); }
  });
  main.addEventListener("click", (e) => {
    const t = e.target;
    const lt = t.closest("[data-lt]");
    if (lt) { st.type = lt.dataset.lt; rerender(); return; }
    const op = t.closest("[data-lopen]");
    if (op) return openDocument(items.find((d) => d.id === op.dataset.lopen));
    const dl = t.closest("[data-ldl]");
    if (dl) return docDownload(items.find((d) => d.id === dl.dataset.ldl));
    const de = t.closest("[data-ldel]");
    if (de) { const d = items.find((x) => x.id === de.dataset.ldel); return remove([d.id], `“${d.title}”`); }
    if (t.closest("#libDelSel")) remove([...st.sel], `${st.sel.length} item${st.sel.length === 1 ? "" : "s"}`);
  });
});

// Web search providers: one row each, with its own key, an on/off box and up/down to set the order they are tried in.
function searchRowsHTML(s, keyField) {
  const all = S.status.searchProviders || [];
  const saved = Array.isArray(s.searchProviders) && s.searchProviders.length ? s.searchProviders : null;
  const first = saved || ["brave", "tavily", "serper", "rapidweb", "duckduckgo"];
  const ids = [...first.filter((id) => all.some((p) => p.id === id)), ...all.map((p) => p.id).filter((id) => !first.includes(id))];
  const health = S.status.searchHealth || {};
  return ids.map((id) => {
    const p = all.find((x) => x.id === id);
    const on = saved ? saved.includes(id) : true;
    const h = health[id];
    return `<div class="srow" data-srow="${id}"><div class="row" style="flex-wrap:nowrap">
      <label class="check" style="margin:0"><input type="checkbox" name="searchUse" value="${id}" ${on ? "checked" : ""}><b>${esc(p.label)}</b></label>
      ${h ? `<span class="badge warn" title="The app will try it again later">paused: ${esc(h.why)}</span>` : ""}
      <span class="grow"></span>
      <button type="button" class="btn sarrow" data-smove="-1" aria-label="Try earlier" title="Try earlier">${svg("M6 15l6-6 6 6")}</button><button type="button" class="btn sarrow" data-smove="1" aria-label="Try later" title="Try later">${svg("M6 9l6 6 6-6")}</button></div>
      ${p.keyed && p.keyField !== "rapidApiKey" ? keyField(p.keyField, `${p.label} key`, esc(p.note), p.help) : `<div class="hint">${esc(p.note)}${p.keyField === "rapidApiKey" ? ` <a href="${esc(p.help)}" target="_blank" rel="noopener">open the API page ↗</a>${s.rapidApiKeySet ? "" : " Add a RapidAPI key under Job search keys first."}` : ""}</div>`}</div>`;
  }).join("");
}

// Shown in Settings once a RapidAPI key is saved. The numbers come from RapidAPI's own response headers.
function usageCardHTML() {
  const u = S.status.usage?.jsearch;
  if (!u) return "";
  const bar = (k) => {
    const pct = k.known && k.limit ? Math.min(100, Math.round((k.used / k.limit) * 100)) : 0;
    const low = k.known && k.limit && k.remaining / k.limit <= 0.2;
    return `<div class="meter"><div class="meter-fill ${low ? "low" : ""}" style="width:${pct}%"></div></div>`;
  };
  const many = u.keys.length > 1;
  return `<div class="card"><h2>JSearch usage <span class="hint">your RapidAPI plan${many ? "s" : ""}</span></h2>
    ${u.known ? `${bar(u)}<p style="margin:8px 0 0"><b>${u.remaining.toLocaleString()}</b> of ${u.limit.toLocaleString()} requests left${many ? " across your keys" : ""}${u.resetAt ? ` · next reset ${new Date(u.resetAt).toLocaleDateString()}` : ""}</p>
      <p class="small muted" style="margin:4px 0 0">Reported by RapidAPI${u.at ? ` ${ago(u.at)}` : ""}, on your last search that used JSearch. It updates each time you search with it.</p>`
    : `<p style="margin-top:0">No usage numbers yet. RapidAPI reports your remaining requests with every response, so run one search with JSearch ticked and this fills in.</p>`}
    ${many ? `<details class="keylist" style="margin-top:10px"><summary>Each key</summary><ul>${u.keys.map((k, i) => `<li style="display:block"><code>${esc(k.label)}</code> ${k.primary ? '<span class="badge">main</span>' : ""} <span class="small muted">${k.known ? `${k.remaining.toLocaleString()} of ${k.limit.toLocaleString()} left` : "no numbers yet"} · ${k.monthCalls} sent this month</span>${k.known ? bar(k) : ""}</li>`).join("")}</ul></details>` : ""}
    <p class="small muted" style="margin:8px 0 0">This app has sent <b>${u.monthCalls}</b> JSearch request${u.monthCalls === 1 ? "" : "s"} this month from this computer. Each search costs 1 request. Use of the same key from anywhere else isn't in that count.</p></div>`;
}

// Settings block for a local AI server (Ollama, LM Studio, llama.cpp, Jan). One place for its guide, presets and connection test.
function localAiHTML(pv, s, keyField) {
  return `<div data-prov="${pv.id}" ${s.aiProvider === pv.id ? "" : "hidden"}>
    <p class="small muted" style="margin-top:0">Run an AI on your own computer with a free program like <b>Ollama</b> or <b>LM Studio</b>. Those programs offer a small local server, so this is still an “API”, but it runs on your machine: no account, no key, no cost per use, and your resume never leaves the computer.</p>
    <details style="margin-bottom:10px"><summary class="small" style="cursor:pointer"><b>Just installed Ollama? Do this</b></summary>
      <ol class="steps small"><li>Make sure Ollama is running (its llama icon is in your system tray). It starts a local server on its own.</li>
        <li>Download a model. Open Command Prompt or PowerShell and run <code class="mono">ollama pull llama3.1:8b</code> (about 5 GB; needs roughly 8 GB of free memory). On a weaker computer try <code class="mono">llama3.2:3b</code>, but expect weaker results.</li>
        <li>Back here: press <b>Ollama</b> below, and pick your model from the list.</li></ol></details>
    <div class="row" style="margin-bottom:8px"><span class="small muted">Quick fill:</span><button type="button" class="btn small" data-preset="http://localhost:11434/v1">Ollama</button><button type="button" class="btn small" data-preset="http://localhost:1234/v1">LM Studio</button><button type="button" class="btn small" data-preset="http://localhost:8080/v1">llama.cpp</button><button type="button" class="btn small" data-preset="http://localhost:1337/v1">Jan</button></div>
    <div class="field"><label>Server address</label><input type="text" name="localBaseUrl" value="${esc(s.localBaseUrl)}" placeholder="http://localhost:11434/v1"></div>
    <div class="field model-field"><label>Model</label><div class="row" style="flex-wrap:nowrap"><select name="localModel" style="max-width:320px"><option value="${esc(s.localModel)}">${esc(s.localModel || "No model chosen yet")}</option></select><button type="button" class="btn" id="localTest">Refresh list</button></div><div class="hint">Lists the models installed on this computer. The one you pick is used for every AI button and is saved right away.</div><div id="localStatus" class="small" style="margin-top:6px" role="status"></div></div>
    ${keyField("localApiKey", "Key <span class='hint'>only if your server asks for one</span>", "")}
    <div class="notice warn small"><div class="grow"><b>What to expect.</b> Small local models are slower and less careful than the big cloud models. For evaluation and tailoring, use a 7B+ model (for example Llama 3.1 8B or Qwen 2.5 7B, or bigger). With <b>Ollama</b>, Career Copilot makes the model follow the exact answer format and sets the context size itself. With <b>LM Studio</b> and others, raise the model's <b>context length</b> to 16k or more.</div></div>
    <div class="notice info small"><div class="grow">Local models can't browse, so <b>Company check</b>, the <b>AI web search</b> job source and the <b>AI web hunt</b> use the search provider below, then your local model reads the results. They work with no key (DuckDuckGo).</div></div>
  </div>`;
}

const svg = (d) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const BOLT = svg("M13 2L4 14h6l-1 8 9-12h-6z"), REDO = svg("M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5");
const SET_TABS = [["ai", "AI & data"], ["app", "App"], ["data", "Data & privacy"]];
const SET_SUBS = [
  ["ai", "AI", "the model that evaluates, tailors and writes for you, plus how it searches the web.", ["AI"]],
  ["sources", "Data sources", "job boards, company career pages and the people finder.", ["Job search", "Web search", "Contacts"]],
  ["scraping", "Data scraping", "reading LinkedIn through your own Apify account.", ["LinkedIn"]],
];

view("settings", "Settings", async (main, params) => {
  if (params.get("tab")) S.ui.setTab = params.get("tab");
  if (params.get("sub")) { S.ui.setTab = "ai"; S.ui.setSub = params.get("sub"); }
  main.innerHTML = `${pageHead("Settings", `<span class="one-line">Keys stay on this computer in the data folder (settings.json) and are never shown back in full.</span>`)}<div class="loading"><div class="spinner"></div>Loading…</div>`;
  let s;
  try { s = await api("GET", "/api/state/settings"); await refreshStatus().catch(() => {}); } catch (e) { main.innerHTML = errorHTML(e); return; }
  // Fields whose keys are managed (several of them, with usage) on the Connected APIs card.
  const POOLED = /^(rapidApiKey|openwebninjaApiKey|braveApiKey|tavilyApiKey|serperApiKey|tinyfishApiKey|joobleApiKey|findworkApiKey|apifyApiKey|prospeoApiKey|anthropicApiKey|(deepseek|openai|gemini|openrouter|groq|mistral|xai|custom)ApiKey)$/;
  const keyField = (k, label, hint, href) => `<div class="field"><div class="keyhead"><label>${label} ${href ? `<a class="hint" href="${href}" target="_blank" rel="noopener">get one ↗</a>` : ""}</label>${s[`${k}Set`] && POOLED.test(k) ? `<button type="button" class="linkbtn plain" data-manage="${k}">Manage keys</button>` : s[`${k}Set`] && !s[`${k}FromEnv`] ? `<button type="button" class="linkbtn" data-clear="${k}">Remove</button>` : ""}</div>
    <input type="password" name="${k}" autocomplete="off" placeholder="${s[`${k}Set`] ? `Saved: ${esc(s[k])}${s[`${k}FromEnv`] ? " (from .env)" : ""}` : "Not set"}">${hint ? `<div class="hint">${hint}</div>` : ""}</div>`;
  const theme = ls.get("theme", "system");
  main.innerHTML = `${pageHead("Settings", `<span class="one-line">Keys stay on this computer in data/settings.json and are never shown back in full.</span>`, `<button type="submit" form="setForm" class="btn primary">Save all</button>`)}
  <div class="tabs set-tabs" role="tablist">${SET_TABS.map(([id, label]) => `<button type="button" role="tab" data-settab="${id}">${label}</button>`).join("")}</div>
  <div data-pane="ai">
    <div class="seg-sub" role="tablist">${SET_SUBS.map(([id, label]) => `<button type="button" role="tab" data-setsub="${id}">${label}</button>`).join("")}</div>
    <p class="set-intro muted" id="setIntro"></p>
    <div class="card api-panel"><div class="card-head"><h2>${BOLT} Connected APIs</h2><span class="spacer"></span><button type="button" class="btn small" id="apiCheck">${REDO} Re-check</button></div><div id="apiBox"><div class="muted small">Checking your services…</div></div></div>
  </div>
  <form id="setForm" autocomplete="off">
    <div data-pane="app" class="stack">
    <div class="card"><h2>Program</h2>
      <div class="field"><label for="openScreen">Open on</label><select name="openScreen" id="openScreen" style="max-width:380px"><option value="auto" ${(s.openScreen || "auto") === "auto" ? "selected" : ""}>Second monitor if I have one (default)</option><option value="primary" ${s.openScreen === "primary" ? "selected" : ""}>Main monitor</option>${/^\d+$/.test(s.openScreen) ? `<option value="${esc(s.openScreen)}" selected>Monitor ${esc(s.openScreen)}</option>` : ""}</select><div class="hint" id="screenHint">Used the next time the program starts.</div></div>
      <label class="check" style="margin:0 0 6px"><input type="checkbox" name="autoQuit" ${s.autoQuit === false ? "" : "checked"}>Close the program when I close its browser tab</label>
      <div class="hint">It quits a few seconds after the last tab closes, so you don't have to close the black window too. Reloading or opening a second tab won't close it. It never closes other programs.</div></div>
    <div class="card"><h2>Follow-up reminders</h2>
      <p class="small muted">After you mark a job as applied, a one-time "Follow up" reminder shows on it in the Tracker. Clear it and it stays cleared.</p>
      <label class="check" style="margin:0 0 12px"><input type="checkbox" name="followUpReminders" id="fuOn" ${s.followUpReminders === false ? "" : "checked"}>Show follow-up reminders</label>
      <div class="field"><label for="fuDays">Remind me after</label><select name="followUpDays" id="fuDays" style="max-width:200px">${[2, 3, 5, 7, 10, 14].map((n) => `<option value="${n}" ${(+s.followUpDays || 5) === n ? "selected" : ""}>${n} days</option>`).join("")}</select></div></div>
  <div class="card"><h2>Appearance</h2><div class="seg" role="radiogroup">${["system", "light", "dark"].map((t) => `<label><input type="radio" name="theme" value="${t}" ${theme === t ? "checked" : ""}>${t[0].toUpperCase() + t.slice(1)}</label>`).join("")}</div></div>
    </div>
    <div data-pane="ai">
    <div data-subpane="ai" class="grid cols-2 set-cols">
    <div class="card"><h2>Connect AI</h2>
      <p class="small muted">Used for evaluation, tailoring, resume structuring, cover letters, outreach, referral plans and interview prep. Local AI is free; a cloud AI bills your own account.</p>
      <div class="field"><label for="aiProv">Provider</label><select name="aiProvider" id="aiProv" style="max-width:360px">${(S.status.providers || []).map((pv) => `<option value="${pv.id}" ${(s.aiProvider || "local") === pv.id ? "selected" : ""}>${esc(pv.label)}</option>`).join("")}</select><div class="hint">Local AI needs no key. For a cloud AI, pick the one you have a key for; each remembers its own.</div></div>
      <div data-prov="claude" ${(s.aiProvider || "local") === "claude" ? "" : "hidden"}>
        ${keyField("anthropicApiKey", "Anthropic API key", "", "https://console.anthropic.com/settings/keys")}
        <div class="field"><label>Model</label><input type="text" name="model" value="${esc(s.model)}" list="models" style="max-width:320px"><datalist id="models"><option value="claude-opus-5-5"><option value="claude-sonnet-5-5"><option value="claude-haiku-5-5"></datalist><div class="hint">Default claude-opus-5-5 (best writing and judgment). Sonnet is cheaper and faster.</div></div>
        <label class="check"><input type="checkbox" name="useFallbacks" ${s.useFallbacks ? "checked" : ""}>Server-side fallbacks</label>
        <div class="hint">On by default. If the model declines a request, Anthropic retries it on a fallback model so you still get an answer. Turn off to only ever use the model above.</div>
        <p class="small muted" style="margin-top:8px">Claude can search the web, so Company check and the AI web job search work with it.</p>
      </div>
      ${(S.status.providers || []).filter((pv) => pv.id !== "claude").map((pv) => pv.local ? localAiHTML(pv, s, keyField) : `<div data-prov="${pv.id}" ${s.aiProvider === pv.id ? "" : "hidden"}>
        ${keyField(`${pv.id}ApiKey`, `${pv.label} API key${pv.custom ? " (optional for local models)" : ""}`, "", pv.help)}
        ${pv.custom ? `<div class="field"><label>Base URL</label><input type="text" name="customBaseUrl" value="${esc(s.customBaseUrl)}" placeholder="http://localhost:11434/v1" style="max-width:420px"></div>` : ""}
        <div class="field"><label>Model</label><input type="text" name="${pv.id}Model" value="${esc(s[`${pv.id}Model`])}" placeholder="${pv.custom ? "e.g. llama3.1" : esc(pv.model)}" style="max-width:320px"><div class="hint">${pv.model ? `Default ${esc(pv.model)}. If the provider renames models, put the new name here.` : "Required. The model name your endpoint serves."}</div></div>
        <div class="notice info small"><div class="grow">${esc(pv.label)} has no built-in web search, so <b>Company check</b>, the <b>AI web search</b> job source and the <b>AI web hunt</b> use the search provider below, then ${esc(pv.label)} reads the results. They work with no key (DuckDuckGo).${pv.note ? ` ${esc(pv.note)}` : ""}</div></div>
      </div>`).join("")}
    </div>
    <div class="card"><h2>Web search for your AI <span class="hint">used by local and most cloud AIs (Claude searches on its own)</span></h2>
      <p class="small muted" style="margin-top:0">Company check, the AI web search source, the AI web hunt and finding people on the web need live web results. For your local AI (and any AI other than Claude), the app runs the search itself and your AI reads what comes back. <b>Connect as many search providers as you like:</b> the app tries them from the top, and when one is out of requests, rate limited or blocked it switches to the next one automatically and skips the paused one for a while.</p>
      <div id="sOrder" class="sorder">${searchRowsHTML(s, keyField)}</div>
    </div>
    </div>
    <div data-subpane="sources" class="stack">
    <div class="card"><h2>Job search keys <span class="hint">all optional; free-plan sources, check each provider's current limits</span></h2>
      <div class="grid cols-3">
        ${keyField("rapidApiKey", "RapidAPI key (JSearch)", "Free plan on RapidAPI, with a small monthly request limit. Covers LinkedIn, Indeed, Glassdoor, ZipRecruiter via Google for Jobs.", "https://rapidapi.com/letscrape-6bRBa3QguO5/api/jsearch")}
        <div class="field"><label>JSearch pages per search</label><select name="jsearchPages" style="max-width:260px">${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${(s.jsearchPages || 1) === n ? "selected" : ""}>${n} page${n > 1 ? "s" : ""} (about ${n * 10} results)</option>`).join("")}</select><div class="hint">More pages means more LinkedIn, Indeed and Glassdoor results, but each page uses one request from your RapidAPI limit, and your plan's monthly total is shared across every search.</div></div>
      </div>
      <div class="grid cols-3" style="margin-top:14px">
        ${keyField("joobleApiKey", "Jooble API key", "Free key. International job aggregator.", "https://jooble.org/api/about")}
        ${keyField("findworkApiKey", "Findwork API key", "Free key. Tech, design and remote roles.", "https://findwork.dev/developers/")}
      </div>
      <h4 style="margin:18px 0 8px">USAJOBS <span class="hint">US federal jobs; free key, plus the email you registered with</span></h4>
      <div class="grid cols-2">
        ${keyField("usajobsKey", "USAJOBS key", "", "https://developer.usajobs.gov/apirequest/")}
        <div class="field"><label>USAJOBS email</label><input type="email" name="usajobsEmail" value="${esc(s.usajobsEmail)}"></div>
      </div></div>
    ${usageCardHTML()}
    <div class="card"><h2>Contact finder <span class="hint">optional</span></h2>
      <p class="small muted" style="margin-top:0">Finds real people in a job's hiring chain (hiring manager, department head, recruiter) from the application form's “Find a contact” button. Uses <a href="https://prospeo.io" target="_blank" rel="noopener">Prospeo</a> credits on your own account.</p>
      <div class="grid cols-3">${keyField("prospeoApiKey", "Prospeo API key", "Get it from your Prospeo dashboard.", "https://prospeo.io")}</div></div>
    <div class="card"><h2>Company career boards</h2><p class="small muted">Board names from the company's careers URL, e.g. boards.greenhouse.io/<b>figma</b>, jobs.lever.co/<b>name</b>, jobs.ashbyhq.com/<b>name</b>. Add studios you'd love to work at.</p>
      <div class="grid cols-3">${[["greenhouseBoards", "Greenhouse"], ["leverBoards", "Lever"], ["ashbyBoards", "Ashby"]].map(([k, l]) => `<div class="field"><label>${l}</label><textarea name="${k}" style="min-height:140px">${esc((s[k] || []).join("\n"))}</textarea></div>`).join("")}</div>
      <button type="button" class="btn small ghost" id="resetBoards">Reset to defaults</button></div>
    <div class="card"><h2>Job sources and pages to search</h2>
    <p class="small muted" style="margin-top:0">Untick a source to stop searching it everywhere (Jobs, the dashboard and automatic searches). Sources that need a key stay unavailable until you add one above.</p>
    <ul class="list">${(S.status.sources || []).map((x) => `<li class="row"><label class="check" style="margin:0"><input type="checkbox" name="srcUse" value="${x.id}" ${x.enabled === false ? "" : "checked"}><b>${esc(x.name)}</b></label><span class="badge ${x.active ? "good" : ""}">${x.active ? "ready" : "needs setup"}</span><span class="small muted grow">${esc(x.note)}</span></li>`).join("")}</ul>
    <div class="field" style="margin-top:14px"><label>Extra sites to search <span class="hint">one per line: a job board, studio or agency site, a community page</span></label>
      <textarea name="customSites" style="min-height:110px" placeholder="motionographer.com&#10;workingnotworking.com&#10;studioname.com/careers">${esc((s.customSites || []).join("\n"))}</textarea>
      <div class="hint">The AI web search and the AI web hunt look at these first, using your queries. Company boards (Greenhouse, Lever, Ashby) are listed above.</div></div>
  </div>
    </div>
    <div data-subpane="scraping" class="stack">
    <div class="card"><h2>LinkedIn reading (Apify) <span class="hint">optional</span></h2>
      <p class="small muted" style="margin-top:0">LinkedIn blocks normal reading. With an <a href="https://apify.com" target="_blank" rel="noopener">Apify</a> token, pasting a LinkedIn job or company link into the application form's autofill fills it in, and LinkedIn company pages feed the company research. Runs use your own Apify credit.</p>
      <div class="grid cols-3">${keyField("apifyApiKey", "Apify API token", "Apify Console → Settings → API & Integrations.", "https://console.apify.com/settings/integrations")}
        <div class="field"><label>Job post scraper <span class="hint">actor</span></label><input type="text" name="apifyJobActor" value="${esc(s.apifyJobActor)}" placeholder="curious_coder~linkedin-jobs-scraper"></div>
        <div class="field"><label>Company page scraper <span class="hint">actor</span></label><input type="text" name="apifyCompanyActor" value="${esc(s.apifyCompanyActor)}" placeholder="harvestapi~linkedin-company"></div></div>
      <div class="hint">Apify's community scrapers change over time. If one stops working, paste another actor's name here.</div></div>
    </div>
    </div>
    <div class="row set-foot"><span class="small muted">Changes save automatically.</span><span class="small" id="setSaved" role="status" style="color:var(--good)"></span></div>
  </form>

  <div data-pane="data" class="stack">
  <div class="card" id="dataCard"><h2>Data folder</h2><div id="dataBody"><div class="muted small">Loading…</div></div></div>
  <div class="card"><h2>Privacy</h2><p class="small">Your profile, resumes, letters, tracker, leads, imported LinkedIn connections and keys are saved as JSON files in the <code class="mono">data/</code> folder of this app, which git ignores. The server only listens on this computer. Text goes to your AI only when you press an AI button (with Local AI it never leaves this computer), and job searches call the job boards directly.</p></div>
  </div>`;
  const showPanes = () => {
    const tab = SET_TABS.some(([id]) => id === S.ui.setTab) ? S.ui.setTab : "ai";
    const sub = SET_SUBS.find(([id]) => id === S.ui.setSub) || SET_SUBS[0];
    $$("[data-pane]", main).forEach((el) => (el.hidden = el.dataset.pane !== tab));
    $$("[data-subpane]", main).forEach((el) => (el.hidden = el.dataset.subpane !== sub[0]));
    $$("[data-settab]", main).forEach((b) => b.setAttribute("aria-selected", b.dataset.settab === tab));
    $$("[data-setsub]", main).forEach((b) => b.setAttribute("aria-selected", b.dataset.setsub === sub[0]));
    $(".set-foot", main).hidden = tab === "data";
    $("#setIntro").innerHTML = `<b>${sub[1]}</b>: ${sub[2]}`;
  };
  let apiCtl = null;
  const mountApis = async () => {
    const old = $("#apiBox");
    if (!old) return;
    const box = old.cloneNode(false); // drops the previous listeners
    old.replaceWith(box);
    box.innerHTML = `<div class="muted small">Checking your services…</div>`;
    const sub = SET_SUBS.find(([id]) => id === S.ui.setSub) || SET_SUBS[0];
    apiCtl = await apis.mount(box, {
      groups: sub[3],
      onChange: () => rerender(),
      onLocal: () => {
        const sel = $("#aiProv");
        if (sel.value !== "local") { sel.value = "local"; sel.dispatchEvent(new Event("change", { bubbles: true })); }
        $('[data-prov="local"]', main)?.scrollIntoView({ behavior: "smooth", block: "center" });
      },
    });
  };
  showPanes();
  mountApis();
  $("#apiCheck").addEventListener("click", async (e) => { const b = e.currentTarget; b.disabled = true; await apiCtl?.check(); b.disabled = false; toast("Checked"); });
  main.addEventListener("click", (e) => {
    const t = e.target.closest("[data-settab]");
    if (t) { S.ui.setTab = t.dataset.settab; showPanes(); }
    const u = e.target.closest("[data-setsub]");
    if (u) { S.ui.setSub = u.dataset.setsub; S.ui.apiOpen = ""; S.ui.apiAll = false; showPanes(); mountApis(); }
    const m = e.target.closest("[data-manage]");
    if (m) { S.ui.apiOpen = m.dataset.manage; mountApis().then(() => $(".api-panel", main)?.scrollIntoView({ behavior: "smooth" })); }
  });
  const drawData = async () => {
    const box = $("#dataBody");
    if (!box) return;
    let loc;
    try { loc = await api("GET", "/api/data-location"); } catch (e) { box.innerHTML = errorHTML(e); return; }
    box.innerHTML = `<p class="small" style="margin-top:0">Everything you enter (profile, resumes, tracker, letters, keys) is saved in this folder:</p>
      <div class="out-block mono small" style="margin-bottom:12px">${esc(loc.dir)}</div>
      ${loc.migratedFrom && loc.isDefault ? `<div class="notice info" style="margin-bottom:12px"><div class="grow small">Your existing data was copied here from <span class="mono">${esc(loc.migratedFrom)}</span>. The old copy is still there and no longer used; delete that folder once you've checked everything looks right.</div></div>` : ""}
      ${loc.pinnedByEnv ? `<p class="small muted">This location is fixed by the CC_DATA_DIR setting, so it can't be changed here.</p>` : `
      <div class="field"><label>Move it to <span class="hint">full path of an empty folder, e.g. D:\\CareerCopilotData. Your files are copied, checked, then removed from the old place.</span></label>
        <div class="row" style="flex-wrap:nowrap"><input type="text" id="dataNew" placeholder="D:\\CareerCopilotData"><button type="button" class="btn primary" id="dataMove">Move</button></div></div>
      ${loc.isDefault ? "" : `<button type="button" class="btn small ghost" id="dataReset">Move back to the default location</button>`}
      <div class="small muted" id="dataMsg" style="margin-top:8px"></div>`}`;
    const msg = $("#dataMsg");
    const go = async (mode) => {
      const dir = $("#dataNew").value.trim();
      if (!dir) return (msg.textContent = "Enter the folder's full path first.");
      msg.style.color = ""; msg.textContent = "Working…";
      try {
        const r = await api("POST", "/api/data-location", { dir, mode });
        toast(mode === "use" ? "Now using the data in that folder" : `Moved ${r.moved} file${r.moved === 1 ? "" : "s"}`);
        drawData();
      } catch (err) {
        if (err.code === "DIR_HAS_DATA" && confirm(`${err.message}\n\nPress OK to use the data already in that folder (your current data stays where it is).`)) return go("use");
        msg.textContent = err.message; msg.style.color = "var(--bad)";
      }
    };
    $("#dataMove")?.addEventListener("click", () => go("move"));
    $("#dataReset")?.addEventListener("click", async () => {
      if (!confirm("Move your data back to the default location?")) return;
      try { await api("POST", "/api/data-location", { reset: true }); toast("Data moved back"); drawData(); } catch (err) { msg.textContent = err.message; msg.style.color = "var(--bad)"; }
    });
  };
  drawData();
  const form = $("#setForm");
  const collect = () => {
    const fd = new FormData(form);
    const body = { apifyJobActor: (fd.get("apifyJobActor") || "").trim(), apifyCompanyActor: (fd.get("apifyCompanyActor") || "").trim(), aiProvider: fd.get("aiProvider"), model: fd.get("model"), useFallbacks: !!fd.get("useFallbacks"), followUpDays: Number(fd.get("followUpDays")) || 5, followUpReminders: !!fd.get("followUpReminders"), jsearchPages: Number(fd.get("jsearchPages")) || 1, searchProviders: $$("[data-srow]", form).filter((r) => $("input[name=searchUse]", r).checked).map((r) => r.dataset.srow), disabledSources: $$("input[name=srcUse]", form).filter((c) => !c.checked).map((c) => c.value), customSites: fd.get("customSites") || "", usajobsEmail: fd.get("usajobsEmail"), greenhouseBoards: fd.get("greenhouseBoards"), leverBoards: fd.get("leverBoards"), ashbyBoards: fd.get("ashbyBoards") };
    if (fd.get("openScreen")) body.openScreen = fd.get("openScreen");
    body.autoQuit = !!fd.get("autoQuit");
    const compat = (S.status.providers || []).filter((pv) => pv.id !== "claude");
    for (const pv of compat) { const m = fd.get(`${pv.id}Model`); if (m !== null) body[`${pv.id}Model`] = m; }
    for (const id of ["custom", "local"]) if (fd.get(`${id}BaseUrl`) !== null) body[`${id}BaseUrl`] = fd.get(`${id}BaseUrl`);
    for (const k of ["anthropicApiKey", ...compat.map((pv) => `${pv.id}ApiKey`), "joobleApiKey", "findworkApiKey", "rapidApiKey", "usajobsKey", "braveApiKey", "tavilyApiKey", "serperApiKey", "prospeoApiKey", "apifyApiKey"]) if (fd.get(k)) body[k] = fd.get(k);
    return body;
  };
  // Every change is stored the moment it's made, so nothing is lost by leaving the page without pressing a button.
  let chain = Promise.resolve();
  const persist = () => {
    const body = collect();
    chain = chain.then(async () => {
      try {
        const saved = await api("PUT", "/api/state/settings", body);
        Object.assign(s, saved);
        for (const el of $$('input[type="password"][name]', form)) if (body[el.name] && el.value === body[el.name]) { el.value = ""; el.placeholder = `Saved: ${saved[el.name]}`; }
        await refreshStatus();
        S.ui.searchForm = null;
        renderNav();
        $("#setSaved").textContent = "Saved ✓";
      } catch (err) { toast(`Couldn't save: ${err.message}`, "bad"); }
    });
    return chain;
  };
  form.addEventListener("change", (e) => { if (e.target.name) persist(); });
  form.addEventListener("submit", async (e) => { e.preventDefault(); await persist(); toast("Settings saved"); rerender(); });
  // Fill the model dropdown with what's installed, keeping the saved choice selected.
  const loadLocalModels = async () => {
    const out = $("#localStatus");
    if (!out || !form.localBaseUrl.value.trim()) return;
    out.className = "small muted"; out.style.color = "";
    out.textContent = "Looking for your local AI…";
    try {
      const r = await api("POST", "/api/local/models", { baseUrl: form.localBaseUrl.value, apiKey: form.localApiKey?.value || "" });
      const saved = form.localModel.value;
      const missing = saved && !r.models.includes(saved);
      form.localModel.innerHTML = [...(missing ? [saved] : []), ...r.models].map((m) => `<option value="${esc(m)}">${esc(m)}${m === saved && missing ? " (not installed)" : ""}</option>`).join("") || `<option value="">No models installed</option>`;
      form.localModel.value = saved || r.models[0] || "";
      out.className = "small";
      out.style.color = r.models.length && !missing ? "var(--good)" : "var(--warn)";
      out.textContent = !r.models.length ? "Connected, but no models are installed yet. In Ollama, run: ollama pull llama3.1:8b" : missing ? `${saved} isn't installed on this server. Pick one from the list.` : `Connected. ${r.models.length} model${r.models.length > 1 ? "s" : ""} installed.`;
      if (!saved && r.models.length) persist();
    } catch (err) { out.className = "small"; out.style.color = "var(--bad)"; out.textContent = err.message; }
  };
  if (s.aiProvider === "local") loadLocalModels();
  api("GET", "/api/screens").then((r) => {
    const sel = $("#openScreen"), hint = $("#screenHint");
    if (!sel) return;
    if (!r.supported) { hint.textContent = "Choosing a monitor works on Windows. On this computer the browser decides."; return; }
    const value = sel.value;
    sel.innerHTML = [["auto", "Second monitor if I have one (default)"], ["primary", "Main monitor"], ...r.screens.map((x) => [String(x.n), `Monitor ${x.n}${x.primary ? " (main)" : ""} · ${x.w}×${x.h}`])].map(([v, n]) => `<option value="${v}">${esc(n)}</option>`).join("");
    sel.value = value;
    if (sel.value !== value) sel.value = "auto";
    if (r.screens.length < 2) hint.textContent = "Only one monitor is connected right now, so it opens there.";
  }).catch(() => {});
  main.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("[data-addinput]")) { e.preventDefault(); main.querySelector(`[data-keysave="${e.target.dataset.addinput}"]`).click(); } });
  main.addEventListener("click", async (e) => {
    const ka = e.target.closest("[data-keyadd]");
    if (ka) { const row = main.querySelector(`[data-addrow="${ka.dataset.keyadd}"]`); row.hidden = !row.hidden; if (!row.hidden) row.querySelector("input").focus(); }
    const ks = e.target.closest("[data-keysave]");
    if (ks) {
      const input = main.querySelector(`[data-addinput="${ks.dataset.keysave}"]`);
      try { await api("POST", "/api/keys/add", { field: ks.dataset.keysave, value: input.value }); toast("Key added"); rerender(); } catch (err) { toast(err.message, "bad"); }
    }
    const kr = e.target.closest("[data-keyrm]");
    if (kr && confirm("Remove this key?")) { const [field, i] = kr.dataset.keyrm.split(":"); try { await api("POST", "/api/keys/remove", { field, index: Number(i) }); rerender(); } catch (err) { toast(err.message, "bad"); } }
    const c = e.target.closest("[data-clear]");
    if (c && confirm("Remove this key?")) { await api("PUT", "/api/state/settings", { [c.dataset.clear]: "" }); await refreshStatus(); rerender(); }
    const mv = e.target.closest("[data-smove]");
    if (mv) {
      const row = mv.closest("[data-srow]"), dir = Number(mv.dataset.smove);
      const sib = dir < 0 ? row.previousElementSibling : row.nextElementSibling;
      if (sib) { dir < 0 ? sib.before(row) : sib.after(row); persist(); }
    }
    const preset = e.target.closest("[data-preset]");
    if (preset) { form.localBaseUrl.value = preset.dataset.preset; await loadLocalModels(); persist(); }
    if (e.target.id === "localTest") await loadLocalModels();
    if (e.target.id === "resetBoards") { for (const k of ["greenhouse", "lever", "ashby"]) form[`${k}Boards`].value = (s.defaultBoards[k] || []).join("\n"); toast("Defaults restored"); persist(); }
  });
  main.addEventListener("change", (e) => {
    if (e.target.name === "theme") { ls.set("theme", e.target.value); applyTheme(); }
    if (e.target.name === "aiProvider") $$("[data-prov]", main).forEach((el) => (el.hidden = el.dataset.prov !== e.target.value));
    if ((e.target.name === "aiProvider" && e.target.value === "local") || e.target.name === "localBaseUrl") loadLocalModels();
  });
});

// ================= Boot =================
function applyTheme() {
  const t = ls.get("theme", "dark");
  if (t === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.dataset.theme = t;
}
const isDark = () => document.documentElement.dataset.theme === "dark" || (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);

// Tells the program this tab is open, so it can close itself once the last one is closed.
function announceTab() {
  const id = uid();
  const beat = () => fetch("/api/heartbeat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }), keepalive: true }).catch(() => {});
  beat();
  setInterval(beat, 10000);
  if (window.EventSource) new EventSource("/api/live");
  window.addEventListener("pageshow", beat);
  window.addEventListener("pagehide", () => navigator.sendBeacon?.("/api/bye", new Blob([JSON.stringify({ id })], { type: "application/json" })));
}

const shared = { view, $, $$, esc, api, toast, pageHead, rerender, S, uid, save, today, trackJob, activeFocus, refreshStatus, fmtDate, dialog, ls };
setupLinkedIn({ ...shared, tailorFor: (job) => { setWorkingJob(job); openResumes("tailor"); } });
const apis = setupApis(shared);
const answers = setupAnswers({ ...shared, activeResume: () => activeResume(), jobPickerHTML: (...a) => jobPickerHTML(...a), bindJobPicker: (...a) => bindJobPicker(...a), hasJob: () => hasJob(), jobForAI: () => jobForAI() });
const inbox = setupInbox({ ...shared, renderNav: () => renderNav(), STATUS_LABEL });

async function boot() {
  applyTheme();
  announceTab();
  $("#themeBtn").addEventListener("click", () => { ls.set("theme", isDark() ? "light" : "dark"); applyTheme(); });
  if (ls.get("navHidden", false)) document.body.classList.add("nav-hidden");
  $("#menuBtn").addEventListener("click", () => {
    if (matchMedia("(min-width: 861px)").matches) { const h = document.body.classList.toggle("nav-hidden"); ls.set("navHidden", h); $("#menuBtn").setAttribute("aria-expanded", String(!h)); return; }
    const open = !$("#sidebar").classList.contains("open");
    $("#sidebar").classList.toggle("open", open);
    $("#scrim").hidden = !open;
    $("#menuBtn").setAttribute("aria-expanded", String(open));
  });
  $("#scrim").addEventListener("click", closeMenu);
  $("#focusPill").addEventListener("change", (e) => {
    if (e.target.value === "__suggest") { S.ui.openSuggest = true; e.target.value = activeFocus().id; if (location.hash === "#/profile") rerender(); else location.hash = "#/profile"; return; }
    S.profile.activeFocusId = e.target.value;
    save("profile");
    S.ui.searchForm = null;
    S.ui.jf = null;
    S.ui.hid = null;
    toast(`Focus: ${activeFocus().label}. Job search, ATS keywords and examples now follow it.`);
    rerender();
  });
  try {
    await loadAll();
  } catch (e) {
    $("#main").innerHTML = errorHTML(e);
    return;
  }
  inbox.load();
  window.addEventListener("hashchange", () => { render(); $("#main").focus({ preventScroll: true }); window.scrollTo(0, 0); });
  render();
}
boot();
