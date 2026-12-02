// Career Copilot UI. Vanilla JS, no build step. All data lives on your machine
// (the local server writes to ./data); nothing here talks to third parties.

// ================= Utilities =================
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
  status: { aiReady: false, ai: { provider: "claude", label: "Claude", webSearch: true }, sources: [], aiTells: [] },
  profile: null, resumes: { activeId: null, items: [] }, tracker: { items: [] }, savedJobs: { items: [] }, documents: { items: [] }, companies: {}, settings: null,
  leads: { items: [], targets: [], dismissed: [], plan: null }, net: null,
  ui: { job: ls.get("job", { title: "", company: "", location: "", type: "", salary: "", url: "", description: "" }), resumeId: null, jobsTab: "results", lastSearch: ls.get("lastSearch", null) },
  pending: {}, results: {}, errors: {},
};
const STORE_KEYS = { profile: "profile", resumes: "resumes", tracker: "tracker", savedJobs: "saved-jobs", documents: "documents", leads: "leads" };
const savers = {};
function save(key, now = false) {
  savers[key] ||= debounce(() => api("PUT", `/api/state/${STORE_KEYS[key]}`, S[key]).catch((e) => toast(`Couldn't save: ${e.message}`, "bad")), 350);
  if (now) return api("PUT", `/api/state/${STORE_KEYS[key]}`, S[key]);
  savers[key]();
}
const saveJob = debounce(() => ls.set("job", S.ui.job), 300);

async function loadAll() {
  const [status, profile, resumes, tracker, savedJobs, documents, companies, leads] = await Promise.all([
    api("GET", "/api/status"), api("GET", "/api/state/profile"), api("GET", "/api/state/resumes"), api("GET", "/api/state/tracker"),
    api("GET", "/api/state/saved-jobs"), api("GET", "/api/state/documents"), api("GET", "/api/state/companies"), api("GET", "/api/state/leads"),
  ]);
  Object.assign(S, {
    status, profile: profile || {}, resumes: resumes || { activeId: null, items: [] }, tracker: tracker || { items: [] },
    savedJobs: savedJobs || { items: [] }, documents: documents || { items: [] }, companies: companies || {},
    leads: { items: [], targets: [], dismissed: [], plan: null, ...(leads || {}) },
  });
  S.leads.items ||= [];
  S.profile.focuses ||= [];
  S.resumes.items ||= [];
  S.tracker.items ||= [];
  S.savedJobs.items ||= [];
  S.documents.items ||= [];
}
const refreshStatus = async () => { S.status = await api("GET", "/api/status"); };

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
    return `<div class="notice info"><div class="grow"><b>${S.status.ai?.local ? "Local AI isn't set up yet." : `This needs an AI key (${esc(S.status.ai?.label || "Claude")}).`}</b><br>AI features use your own key (Claude or DeepSeek) or an AI running on this computer. Everything else (ATS check, job search, tracker) works without one.</div><a class="btn small primary" href="#/settings">${S.status.ai?.local ? "Set up" : "Add key"}</a></div>`;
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

async function runAI(key, task, body, { label = "Claude is working…", expect = 60, onDone } = {}) {
  if (S.pending[key]) return;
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

function renderResume(r, template = "original") {
  if (!r) return "";
  const fmt = r.format || {};
  const c = r.contact || {};
  const original = template === "original";
  const hcase = original ? fmt.headingCase || "UPPERCASE" : template === "modern" ? "Title Case" : "UPPERCASE";
  const bullet = original && fmt.bulletChar ? fmt.bulletChar.trim().slice(0, 2) : "•";
  const lay = layoutFrom(fmt);
  const contact = [c.location, c.phone, c.email, ...(c.links || [])].filter(Boolean).map(linkify).join(original ? esc(lay.sep.includes("|") ? "  |  " : "  ·  ") : "  ·  ");
  let h = `<article class="paper tpl-${template}" style="--bullet:'${bullet.replace(/'/g, "")} '">`;
  h += `<header><h1 class="rs-name">${esc(c.name)}</h1>${c.headline ? `<p class="rs-headline">${esc(c.headline)}</p>` : ""}${contact ? `<p class="rs-contact">${contact}</p>` : ""}</header>`;
  for (const s of r.sections || []) {
    h += `<section class="rs-section"><h2 class="rs-heading">${esc(applyCase(s.heading, hcase))}</h2>`;
    if (s.text) h += `<p class="rs-text">${esc(s.text)}</p>`;
    for (const it of s.items || []) {
      let left, right;
      if (original) {
        const ord = lay.datesRight ? lay.order.filter((k) => k !== "dates") : lay.order;
        left = ord.map((k) => it[k]).filter(Boolean).map((v, i) => (i === 0 ? `<b>${esc(v)}</b>` : esc(v))).join(esc(lay.sep));
        right = lay.datesRight ? esc(it.dates || "") : "";
      } else {
        left = [it.title && `<b>${esc(it.title)}</b>`, it.organization && esc(it.organization)].filter(Boolean).join(template === "modern" ? " — " : ", ");
        right = [it.location, it.dates].filter(Boolean).map(esc).join(" · ");
      }
      h += `<div class="rs-item">${left || right ? `<div class="rs-line"><span>${left}</span><span class="rs-right">${right}</span></div>` : ""}`;
      if (it.details) h += `<p class="rs-details">${esc(it.details)}</p>`;
      if (it.bullets?.length) h += `<ul class="rs-bullets">${it.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`;
      h += `</div>`;
    }
    h += `</section>`;
  }
  return h + `</article>`;
}

function printHTML(html) {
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
function resumeExportBar(id) {
  return `<div class="row" data-export="${id}">
    <div class="seg" role="radiogroup" aria-label="Template">${["original", "classic", "modern", "compact"].map((t, i) => `<label><input type="radio" name="tpl-${id}" value="${t}" ${i === 0 ? "checked" : ""}>${t === "original" ? "Original format" : t[0].toUpperCase() + t.slice(1)}</label>`).join("")}</div>
    <span class="grow"></span>
    <button class="btn small" data-act="print">Print / PDF</button>
    <button class="btn small" data-act="docx">DOCX</button>
    <button class="btn small" data-act="txt">Plain text</button>
    <button class="btn small ghost" data-act="copy">Copy text</button>
  </div><div class="resume-preview" data-preview="${id}" style="margin-top:12px"></div>`;
}
function bindResumeExport(root, id, getResume) {
  const bar = $(`[data-export="${id}"]`, root);
  const prev = $(`[data-preview="${id}"]`, root);
  if (!bar) return;
  const tpl = () => $("input[type=radio]:checked", bar)?.value || "original";
  const draw = () => { prev.innerHTML = renderResume(getResume(), tpl()); };
  bar.addEventListener("change", draw);
  bar.addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (!act) return;
    const r = getResume();
    const base = fileSafe(`${r.contact?.name || "Resume"}-${activeFocus().roles?.[0] || "Resume"}`);
    if (act === "print") printHTML(renderResume(r, tpl()));
    if (act === "docx") exportDocx({ kind: "resume", resume: r, template: tpl() }, `${base}.docx`);
    if (act === "txt") download(`${base}.txt`, toText(r));
    if (act === "copy") copyText(toText(r));
  });
  draw();
}

// ================= Shared pickers =================
function jobOptions() {
  const saved = S.savedJobs.items.map((j) => `<option value="saved:${esc(j.id)}">${esc(j.title)} — ${esc(j.company)}</option>`).join("");
  const tracked = S.tracker.items.filter((t) => t.description).map((t) => `<option value="tracker:${esc(t.id)}">${esc(t.role)} — ${esc(t.company)} (tracker)</option>`).join("");
  return `<option value="">Pick a saved job…</option>${saved}${tracked}`;
}

function jobPickerHTML(prefix, { compact = false } = {}) {
  const j = S.ui.job;
  return `<div class="job-picker" data-jp="${prefix}">
    ${S.savedJobs.items.length || S.tracker.items.some((t) => t.description) ? `<div class="field"><select data-jsel aria-label="Pick a saved job">${jobOptions()}</select></div>` : ""}
    <div class="grid cols-2"><div class="field"><label>Job title</label><input type="text" data-jf="title" value="${esc(j.title)}" placeholder="Motion Designer"></div>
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
  S.ui.job = { id: j.id, title: j.title || "", company: j.company || "", location: j.location || "", type: j.type || "", salary: j.salary || "", url: j.applyUrl || j.url || "", description: j.description || "" };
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
  dashboard: '<path d="M4 13h6V4H4zm10 7h6V11h-6zM4 20h6v-4H4zm10-11h6V4h-6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  profile: '<circle cx="12" cy="8" r="4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  resumes: '<path d="M7 3h7l5 5v13H7z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M14 3v5h5M10 13h6M10 17h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  evaluate: '<path d="M4 18l5-5 4 4 7-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M15 9h5v5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  ats: '<path d="M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8.5 12l2.5 2.5 4.5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  jobs: '<rect x="3" y="7" width="18" height="13" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9 7V5h6v2M3 12h18" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  companies: '<path d="M4 21V5l8-2v18M12 8h8v13M7 8h2M7 12h2M7 16h2M15 12h2M15 16h2M2 21h20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  networking: '<circle cx="6" cy="12" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="18" cy="6" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="18" cy="18" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8.3 10.8l7.4-3.6M8.3 13.2l7.4 3.6" stroke="currentColor" stroke-width="1.8"/>',
  cover: '<rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3 7l9 6 9-6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  interview: '<path d="M4 5h16v10H9l-5 4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  tracker: '<path d="M5 4v16M12 4v10M19 4v6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  settings: '<circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
};
const VIEWS = {};
const NAV = [
  ["Overview", ["dashboard", "profile", "resumes"]],
  ["Apply", ["evaluate", "ats", "jobs", "companies"]],
  ["Reach out", ["networking", "cover", "interview"]],
  ["Manage", ["tracker", "settings"]],
];
function view(id, title, render) {
  VIEWS[id] = { id, title, render };
}

function renderNav() {
  const cur = currentRoute().id;
  const due = S.tracker.items.filter(isFollowUpDue).length;
  const leadsDue = S.leads.items.filter(isLeadDue).length;
  $("#sidebar").innerHTML = NAV.map(([g, ids]) => `<div class="nav-group">${g}</div>${ids.map((id) => `<a href="#/${id}" ${id === cur ? 'aria-current="page"' : ""}><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id]}</svg>${VIEWS[id].title}${id === "tracker" && due ? `<span class="badge warn">${due}</span>` : ""}${id === "networking" && leadsDue ? `<span class="badge warn">${leadsDue}</span>` : ""}<span class="badge accent" data-busy="${id}" hidden>…</span></a>`).join("")}`).join("");
  $("#sidebar").insertAdjacentHTML("beforeend", `<div class="version">v${esc(S.status.version || "")} · ${esc(S.status.build || "")}</div>`);
  updateNavBusy();
  drawFocusMenu();
}

// ----- Job focus menu (top bar): switch fields, or add a related one -----
const RELATED_FIELDS = [
  { label: "Video editing & post-production", roles: ["Video Editor", "Post-Production Editor", "Colorist", "Motion Editor"], keywords: ["Premiere Pro", "DaVinci Resolve", "After Effects", "Final Cut Pro", "color grading"] },
  { label: "3D & CGI", roles: ["3D Artist", "3D Generalist", "CG Artist", "Lighting Artist"], keywords: ["Cinema 4D", "Blender", "Octane", "Redshift", "Houdini", "Maya"] },
  { label: "Graphic & brand design", roles: ["Graphic Designer", "Brand Designer", "Visual Designer", "Marketing Designer"], keywords: ["Illustrator", "Photoshop", "InDesign", "Figma", "brand identity", "typography"] },
  { label: "UI / product design", roles: ["Product Designer", "UI Designer", "UX Designer", "Interaction Designer", "Motion Designer (product)"], keywords: ["Figma", "Rive", "Lottie", "Protopie", "prototyping", "design systems"] },
  { label: "Illustration & character animation", roles: ["2D Animator", "Character Animator", "Illustrator", "Storyboard Artist"], keywords: ["Toon Boom", "Procreate", "Photoshop", "storyboarding", "character animation", "rigging"] },
  { label: "VFX & compositing", roles: ["VFX Artist", "Compositor", "Roto Artist", "Technical Artist"], keywords: ["Nuke", "Houdini", "After Effects", "compositing", "rotoscoping"] },
  { label: "Game art & technical art", roles: ["Game Artist", "Technical Artist", "Environment Artist", "Animator (games)"], keywords: ["Unreal Engine", "Unity", "Blender", "Substance", "Maya"] },
  { label: "Social media & content", roles: ["Social Media Manager", "Content Creator", "Social Media Marketing Specialist", "Community Manager"], keywords: ["social media marketing", "content strategy", "Canva", "CapCut", "Hootsuite", "short-form video"] },
  { label: "Digital & content marketing", roles: ["Digital Marketing Specialist", "Content Marketing Manager", "Marketing Coordinator", "Brand Marketing"], keywords: ["content marketing", "SEO", "email marketing", "Google Analytics", "campaigns"] },
  { label: "Art & creative direction", roles: ["Art Director", "Creative Director", "Design Lead", "Associate Creative Director"], keywords: ["art direction", "creative direction", "brand strategy", "pitching", "team leadership"] },
];

function drawFocusMenu() {
  const act = activeFocus();
  const label = $("#focusLabel");
  if (label) label.textContent = act.label || "Job focus";
  const menu = $("#focusMenu");
  if (!menu) return;
  menu.innerHTML = `<div class="menu-head">Job focus <span>drives your job search and fit scores</span></div>
    ${(S.profile.focuses || []).map((f) => `<button type="button" role="menuitemradio" aria-checked="${f.id === act.id}" class="menu-item ${f.id === act.id ? "on" : ""}" data-focus="${esc(f.id)}"><span class="tick" aria-hidden="true"></span>${esc(f.label)}</button>`).join("")}
    <div class="menu-sep"></div>
    <button type="button" role="menuitem" class="menu-item" data-focus-add><span class="plus" aria-hidden="true">+</span>Add a related field…</button>
    <button type="button" role="menuitem" class="menu-item" data-focus-edit><span class="plus" aria-hidden="true">✎</span>Edit job focuses</button>`;
}
function setFocusMenu(open) {
  const m = $("#focusMenu"), b = $("#focusBtn");
  if (!m || !b) return;
  m.hidden = !open;
  b.setAttribute("aria-expanded", String(open));
}
function switchFocus(id) {
  S.profile.activeFocusId = id;
  save("profile");
  S.ui.searchForm = null;
  toast(`Focus: ${activeFocus().label}`);
  rerender();
}
function addRelatedFieldDialog() {
  const have = new Set((S.profile.focuses || []).map((f) => f.label.toLowerCase()));
  const options = RELATED_FIELDS.filter((r) => !have.has(r.label.toLowerCase()));
  dialog(`<div class="dlg-body"><h2>Add a related field</h2>
    <p class="small muted">A job focus is a set of roles and keywords. Switching focus changes what Jobs searches for and how fit scores are calculated. Pick a field close to yours and it's ready to use; you can fine-tune its roles and keywords in Profile.</p>
    ${options.length ? `<div class="field-list">${options.map((r, i) => `<button type="button" class="field-opt" data-rel="${i}"><b>${esc(r.label)}</b><span class="small muted">${esc(r.roles.slice(0, 3).join(" · "))}</span></button>`).join("")}</div>` : `<p class="muted">You've added all the suggestions. Create your own in Profile.</p>`}
    </div><div class="dlg-foot"><button type="button" class="btn ghost" data-own>Create my own in Profile</button><span class="grow"></span><button type="button" class="btn" data-close>Cancel</button></div>`, {
    onOpen: (dlg) => {
      dlg.addEventListener("click", (e) => {
        const o = e.target.closest("[data-rel]");
        if (o) {
          const r = options[Number(o.dataset.rel)];
          const f = { id: uid(), label: r.label, roles: [...r.roles], keywords: [...r.keywords], avoidKeywords: [], industries: [], seniority: "" };
          S.profile.focuses.push(f);
          S.profile.activeFocusId = f.id;
          save("profile");
          S.ui.searchForm = null;
          dlg.close();
          toast(`Added and switched to ${r.label}`);
          rerender();
        }
        if (e.target.closest("[data-own]")) { dlg.close(); go("profile"); }
      });
    },
  });
}
const BUSY_MAP = { evaluate: ["evaluate", "tailor"], jobs: ["jobs"], companies: ["company"], networking: ["referral", "outreach", "leadplan", "netplan", "rankconn", "referrers", "refmsgs"], cover: ["cover", "humanize"], interview: ["interview"], profile: ["about"], resumes: ["structure"], ats: ["extract"] };
function updateNavBusy() {
  for (const el of $$("[data-busy]")) el.hidden = !(BUSY_MAP[el.dataset.busy] || []).some((k) => S.pending[k]);
}

function currentRoute() {
  const [id, q] = location.hash.replace(/^#\/?/, "").split("?");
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
const STATUSES = ["saved", "applied", "interviewing", "offer", "rejected", "ghosted"];
const STATUS_LABEL = { saved: "Saved", applied: "Applied", interviewing: "Interviewing", offer: "Offer", rejected: "Rejected", ghosted: "Ghosted" };
function isFollowUpDue(t) {
  return !t.archived && t.followUpAt && t.followUpAt <= today() && ["saved", "applied", "interviewing"].includes(t.status);
}

view("dashboard", "Dashboard", (main) => {
  const p = S.profile, f = activeFocus();
  const items = S.tracker.items.filter((t) => !t.archived);
  const due = items.filter(isFollowUpDue);
  const counts = Object.fromEntries(STATUSES.map((s) => [s, items.filter((t) => t.status === s).length]));
  const last = S.ui.lastSearch;
  const savedIds = new Set(S.savedJobs.items.map((j) => j.id));
  const matches = (last?.jobs || []).filter((j) => !savedIds.has(j.id) && j.fit?.score >= 40).slice(0, 6);
  const r = activeResume();

  const actions = [];
  if (!S.status.aiReady) actions.push(["Add an AI key (Claude or DeepSeek) to turn on evaluation, tailoring and writing help.", "#/settings", "Settings"]);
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
  ${!S.status.aiReady ? `<div class="notice info" style="margin-bottom:14px"><div class="grow"><b>Running without AI.</b> ATS checks, job search, saving jobs and the tracker all work now. Add a Claude or DeepSeek key, or connect an AI running on this computer, in Settings for evaluation, tailoring, cover letters and outreach.</div><a class="btn small primary" href="#/settings">Add key</a></div>` : ""}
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
    ${matches.length ? `<ul class="list">${matches.map((j) => `<li class="row">${scoreRing(j.fit.score, true)}<div class="grow"><a href="${esc(j.applyUrl || j.url)}" target="_blank" rel="noopener"><b>${esc(j.title)}</b></a> · ${esc(j.company)}<div class="small muted">${esc(j.type)} · ${j.remote ? "Remote" : esc(j.location)} · ${esc(j.source)} · ${ago(j.postedAt)}</div></div></li>`).join("")}</ul>` : `<p class="muted">No matches yet. Run a search in Jobs.</p>`}
  </div>
  <div class="card" style="margin-top:14px"><div class="card-head"><h2>Pipeline</h2></div>
    <div class="row">${STATUSES.map((s) => `<div style="min-width:110px"><div class="stat">${counts[s]}</div><div class="stat-label">${STATUS_LABEL[s]}</div></div>`).join("")}</div>
  </div>`;
});

// ================= Profile =================
const PROFILE_FIELDS = [
  ["whoIAm", "Who I am", "In your own words. Background, what drives you, what makes you you."],
  ["whatIDo", "What I do", "Your craft. E.g. 2D/3D motion for brands and products, UI animation in Rive, editing."],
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
  main.innerHTML = `${pageHead("Who I am", "This is the human part. Everything Claude writes for you draws on it, so it sounds like you and tells your real story. Saved automatically.")}
  <div class="split">
    <div class="stack">
      <div class="card"><h2>Basics</h2>
        <div class="field"><label>Name</label><input type="text" data-pk="name" value="${esc(p.name)}"></div>
        <div class="field"><label>Headline</label><input type="text" data-pk="headline" value="${esc(p.headline)}" placeholder="Motion Designer · 2D/3D · Rive & Lottie"></div>
        <div class="field"><label>Location</label><input type="text" data-pk="location" value="${esc(p.location)}"></div>
        <div class="field"><label>Links <span class="hint">portfolio, reel, LinkedIn — one per line</span></label><textarea data-pk="links" data-kind="lines" style="min-height:80px">${esc((p.links || []).join("\n"))}</textarea></div>
      </div>
      <div class="card"><h2>Preferences</h2>
        <label>Workplace</label><div style="margin-bottom:10px">${["Remote", "Hybrid", "On-site"].map((w) => `<label class="check"><input type="checkbox" data-pref="workplace" value="${w}" ${(p.preferences.workplace || []).includes(w) ? "checked" : ""}>${w}</label>`).join("")}</div>
        <label>Employment types</label><div style="margin-bottom:10px">${["Full-time", "Part-time", "Contract", "Contract-to-hire", "Freelance", "Internship"].map((w) => `<label class="check"><input type="checkbox" data-pref="types" value="${w}" ${(p.preferences.types || []).includes(w) ? "checked" : ""}>${w}</label>`).join("")}</div>
        <div class="grid cols-2"><div class="field"><label>Minimum pay</label><input type="text" data-prefk="minPay" value="${esc(p.preferences.minPay)}" placeholder="$85k or $60/hr"></div>
        <div class="field"><label>Locations</label><input type="text" data-prefk="locations" value="${esc(p.preferences.locations)}" placeholder="NYC, US remote"></div></div>
      </div>
      <div class="card"><div class="card-head"><h2>Job focuses</h2><span class="spacer"></span><button class="btn small" id="addFocus">+ New focus</button></div>
        <p class="small muted">Each focus has its own target roles and keywords. Switch the active one from the top bar.</p>
        <div class="field"><label>Editing</label><select id="focusSel">${p.focuses.map((x) => `<option value="${esc(x.id)}" ${x.id === f.id ? "selected" : ""}>${esc(x.label)}${x.id === p.activeFocusId ? " (active)" : ""}</option>`).join("")}</select></div>
        <div id="focusForm"></div>
      </div>
    </div>
    <div class="stack">
      <div class="card"><div class="card-head"><h2>About you</h2><span class="spacer"></span><button class="btn small" id="helpWrite"><span class="ai-dot"></span>Help me write this</button></div>
        <div id="aboutHelper" hidden class="stack" style="margin-bottom:14px">
          <div class="field"><label>Rough answers <span class="hint">bullet points, half sentences, anything</span></label><textarea id="aboutAnswers" placeholder="- started in graphic design, moved to motion in 2019&#10;- love UI animation, did the Rive onboarding for X&#10;- want a small in-house team, remote">${esc(S.ui.aboutAnswers || "")}</textarea></div>
          <div class="row"><button class="btn primary" id="aboutRun"><span class="ai-dot"></span>Draft it</button></div>
          ${slotHTML("about")}
        </div>
        ${PROFILE_FIELDS.map(([k, label, hint]) => `<div class="field"><label for="pf-${k}">${label} <span class="hint">${hint}</span></label><textarea id="pf-${k}" data-pk="${k}">${esc(p[k])}</textarea></div>`).join("")}
      </div>
      <div class="card"><h2>Voice samples</h2><p class="small muted">Paste 2-4 things you've written yourself: emails, posts, a past cover letter you liked. Claude matches this voice.</p>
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
    const item = { id: uid(), name: file.name.replace(/\.[^.]+$/, ""), createdAt: new Date().toISOString(), text: r.text, meta: r.meta, structured: null, source: "upload" };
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
  return runAI("structure", "structureResume", { text: item.text }, {
    label: `Reading the structure of “${item.name}”…`, expect: 40,
    onDone: (r) => {
      item.structured = r.data;
      save("resumes");
      if (currentRoute().id === "resumes") rerender();
    },
  });
}

view("resumes", "Resumes", (main) => {
  const items = S.resumes.items;
  S.ui.resumeSel = resumeById(S.ui.resumeSel)?.id || S.resumes.activeId || items[0]?.id;
  const sel = resumeById(S.ui.resumeSel);
  main.innerHTML = `${pageHead("Resumes", "Keep several versions. The active one is used by default everywhere. Uploads stay on this computer.")}
  <div class="split">
    <div class="stack">
      <div class="card"><h2>Add a resume</h2>
        <div class="dropzone" id="drop" tabindex="0" role="button" aria-label="Upload a resume file"><b>Drop a PDF, DOCX or TXT</b><br><span class="small">or click to choose</span></div>
        <input type="file" id="file" accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" hidden>
        <details style="margin-top:12px"><summary class="small" style="cursor:pointer">Paste text instead</summary>
          <div class="field" style="margin-top:8px"><label>Name</label><input type="text" id="pasteName" placeholder="Motion resume 2026"></div>
          <div class="field"><textarea id="pasteText" class="tall" placeholder="Paste your resume text…"></textarea></div>
          <button class="btn" id="pasteSave">Save pasted resume</button>
        </details>
      </div>
      <div class="card"><h2>Versions</h2>
        ${items.length ? `<ul class="list">${items.map((r) => `<li><div class="row"><label class="check" style="margin:0" title="Make active"><input type="radio" name="activeRes" value="${esc(r.id)}" ${r.id === S.resumes.activeId ? "checked" : ""}><span class="sr-only">Active</span></label>
          <button class="btn ghost small grow" style="justify-content:flex-start;text-align:left;white-space:normal" data-open="${esc(r.id)}"><b>${esc(r.name)}</b></button>
          ${r.id === sel?.id ? '<span class="badge accent">open</span>' : ""}</div>
          <div class="small muted" style="padding-left:30px">${fmtDate(r.createdAt)} · ${esc(r.source === "tailored" ? `tailored${r.job?.company ? ` for ${r.job.company}` : ""}` : r.meta?.type?.toUpperCase() || "pasted")}${r.structured ? " · structured" : ""}${r.id === S.resumes.activeId ? " · <b>active</b>" : ""}</div></li>`).join("")}</ul>` : `<p class="muted">No resumes yet.</p>`}
      </div>
    </div>
    <div class="stack">${sel ? resumeDetailHTML(sel) : `<div class="card empty">Add a resume to see it here.</div>`}</div>
  </div>`;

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
    if (e.target.name === "activeRes") { S.resumes.activeId = e.target.value; save("resumes"); toast("Active resume set"); rerender(); }
  });
  main.addEventListener("click", (e) => {
    const o = e.target.closest("[data-open]");
    if (o) { S.ui.resumeSel = o.dataset.open; S.ui.resumeTab = null; rerender(); }
  });
  if (sel) bindResumeDetail(main, sel);
});

function resumeDetailHTML(r) {
  const tab = S.ui.resumeTab || (r.structured ? "preview" : "text");
  const m = r.meta || {};
  const warn = [m.hasTables && "tables", m.hasImages && "images", m.multiColumn && "multiple columns"].filter(Boolean);
  return `<div class="card"><div class="card-head"><input type="text" id="resName" value="${esc(r.name)}" aria-label="Version name" style="font-weight:700;max-width:360px"><span class="spacer"></span>
      <button class="btn small" id="resDup">Duplicate</button><button class="btn small ghost danger" id="resDel">Delete</button></div>
    <div class="row small muted" style="margin-bottom:10px">${m.type ? `<span class="badge">${esc(m.type.toUpperCase())}</span>` : ""}${m.pages ? `<span>${m.pages} page${m.pages > 1 ? "s" : ""}</span>` : ""}<span>${(r.text || "").split(/\s+/).filter(Boolean).length} words</span>
      ${warn.length ? `<span class="badge warn">has ${warn.join(", ")}</span>` : ""}<a href="#/ats" class="small">ATS check →</a></div>
    ${(m.warnings || []).map((w) => `<div class="notice warn small" style="margin-bottom:8px">${esc(w)}</div>`).join("")}
    ${!r.structured ? `<div class="notice info" style="margin-bottom:10px"><div class="grow">To use templates, the format lock and tailoring, Claude reads this resume into sections (wording copied exactly, nothing improved).</div><button class="btn small primary" id="resStructure"><span class="ai-dot"></span>Structure it</button></div>${slotHTML("structure")}` : ""}
    <div class="tabs" role="tablist">${[["preview", "Preview & export", !!r.structured], ["edit", "Edit", true], ["text", "Plain text", true]].filter((x) => x[2]).map(([k, l]) => `<button role="tab" aria-selected="${k === tab}" data-rtab="${k}">${l}</button>`).join("")}</div>
    <div id="resTab">
      ${tab === "preview" && r.structured ? `${r.structured.format ? `<p class="small muted">Detected format: ${esc(r.structured.format.headingCase)} headings · bullet “${esc(r.structured.format.bulletChar)}” · ${esc(r.structured.format.dateStyle)} · ${esc(r.structured.format.itemLayout)}</p>` : ""}${resumeExportBar("res")}` : ""}
      ${tab === "edit" ? (r.structured ? `<div id="resEditor">${structuredEditorHTML(r.structured)}</div><p class="small muted" style="margin-top:8px">Changes save automatically.</p>` : `<div class="field"><label>Resume text</label><textarea id="resText" class="xtall">${esc(r.text)}</textarea></div>`) : ""}
      ${tab === "text" ? `<div class="row" style="margin-bottom:8px"><button class="btn small" data-copy-from="#plainText">Copy</button><button class="btn small" id="dlTxt">Download .txt</button></div><textarea id="plainText" class="xtall mono" readonly>${esc(r.structured ? toText(r.structured) : r.text)}</textarea>` : ""}
    </div></div>`;
}

function bindResumeDetail(main, r) {
  $("#resName").addEventListener("input", (e) => { r.name = e.target.value; save("resumes"); });
  $("#resDel").addEventListener("click", () => {
    if (!confirm(`Delete “${r.name}”? This can't be undone.`)) return;
    S.resumes.items = S.resumes.items.filter((x) => x.id !== r.id);
    if (S.resumes.activeId === r.id) S.resumes.activeId = S.resumes.items[0]?.id || null;
    S.ui.resumeSel = null;
    save("resumes");
    rerender();
  });
  $("#resDup").addEventListener("click", () => {
    const c = { ...clone(r), id: uid(), name: `${r.name} (copy)`, createdAt: new Date().toISOString() };
    S.resumes.items.unshift(c);
    S.ui.resumeSel = c.id;
    save("resumes");
    rerender();
  });
  $("#resStructure")?.addEventListener("click", () => structureResume(r));
  $$("[data-rtab]", main).forEach((b) => b.addEventListener("click", () => { S.ui.resumeTab = b.dataset.rtab; rerender(); }));
  if (r.structured) bindResumeExport(main, "res", () => r.structured);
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
    <a class="small" href="#/ats">Full ATS report →</a></div></div>`;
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

function atsReportHTML(rep) {
  const k = rep.keyword;
  const part = (l, v) => `<div>${esc(l)}</div><div class="row" style="flex-wrap:nowrap"><div class="meter grow"><span style="width:${v}%;background:${v >= 75 ? "var(--good)" : v >= 50 ? "var(--accent)" : "var(--warn)"}"></span></div><b style="width:2.5em;text-align:right">${v}</b></div>`;
  const yes = (b) => (b ? '<span class="badge good">yes</span>' : '<span class="badge bad">missing</span>');
  return `<div class="grid cols-2">
    <div class="card"><div class="row" style="flex-wrap:nowrap">${scoreRing(rep.overall)}<div><h2 style="margin:0">ATS score</h2><p class="small muted" style="margin:0">${k ? "Half format/content, half keyword match with this job." : "Format and content only. Add a job for keyword matching."}</p></div></div>
      <div class="kv" style="margin-top:14px">${part("Parsing", rep.parts.parsing)}${part("Sections", rep.parts.sections)}${part("Contact", rep.parts.contact)}${part("Writing", rep.parts.writing)}${k ? part("Keywords", k.score) : ""}</div></div>
    <div class="card"><h2>Contact & sections</h2><div class="kv">
      <div>Email</div><div>${yes(rep.contact.email)}</div><div>Phone</div><div>${yes(rep.contact.phone)}</div><div>Portfolio / reel</div><div>${yes(rep.contact.portfolio)}</div><div>LinkedIn</div><div>${yes(rep.contact.linkedin)}</div>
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

view("ats", "ATS Check", (main) => {
  const r = pickedResume();
  main.innerHTML = `${pageHead("ATS check", "How applicant tracking systems will read your resume: parsing risks, headings, contact links, keywords, and writing. Instant and free; no AI needed.")}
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
      onDone: (x) => { S.ui.extraKeywords = [...new Set([...(x.data.keywords || []), ...(x.data.tools || [])])]; S.ui.jobInfo = x.data; if (currentRoute().id === "ats") rerender(); },
    });
  });
  run();
});
slots.extract = { render: (r) => `<div class="small muted" style="margin-top:8px">${esc(r.data.summary || "")} ${r.data.employmentType ? `· ${esc(r.data.employmentType)}` : ""} ${r.data.workplace ? `· ${esc(r.data.workplace)}` : ""}</div>` };

// ================= Evaluate & Tailor =================
view("evaluate", "Evaluate & Tailor", (main) => {
  const t = S.ui.tailorOpts ||= { intensity: "balanced", keepLength: true, facts: "", notes: "" };
  main.innerHTML = `${pageHead("Evaluate & tailor", "Paste a job (or pick one from search). You get an instant ATS read, then Claude's honest evaluation, then a tailored version that keeps your resume's format.")}
  <div class="split">
    <div class="card"><h2>The job</h2>${jobPickerHTML("ev")}</div>
    <div class="stack">
      <div class="card"><h2>Your resume</h2>${resumePickerHTML()}<div id="evAts"></div></div>
      <div class="card"><h2>Evaluate</h2><p class="small muted">Fit score, what a recruiter sees in 6 seconds, strengths, gaps, and questions only you can answer.</p>
        <button class="btn primary" id="evRun"><span class="ai-dot"></span>Evaluate my fit</button></div>
    </div>
  </div>
  <div style="margin-top:14px">${slotHTML("evaluate")}</div>
  <div class="card" style="margin-top:14px"><div class="card-head"><h2>Tailor while keeping your format</h2></div>
    <div class="grid cols-2">
      <div><label>Intensity</label><div class="seg" role="radiogroup">${[["light", "Light"], ["balanced", "Balanced"], ["bold", "Bold"]].map(([v, l]) => `<label><input type="radio" name="intensity" value="${v}" ${t.intensity === v ? "checked" : ""}>${l}</label>`).join("")}</div>
        <p class="small muted" style="margin-top:6px">Light: swap in exact keywords, reorder. Balanced: rewrite weak bullets. Bold: rebuild around this job (still truthful).</p>
        <label class="check"><input type="checkbox" id="keepLen" ${t.keepLength ? "checked" : ""}>Keep the same length</label></div>
      <div><div class="field"><label>Extra facts <span class="hint">true things not on your resume; answers to Claude's questions go here too</span></label><textarea id="tFacts" style="min-height:80px">${esc(t.facts)}</textarea></div>
        <div class="field"><label>Instructions <span class="hint">optional</span></label><input type="text" id="tNotes" value="${esc(t.notes)}" placeholder="Lead with UI animation work"></div></div>
    </div>
    <div class="row"><button class="btn primary" id="tRun"><span class="ai-dot"></span>Tailor resume</button><span class="small muted">Titles, companies, dates and section order are locked to your original.</span></div>
    <div style="margin-top:12px">${slotHTML("structure")}${slotHTML("tailor")}</div>
  </div>`;

  const drawAts = async () => {
    const r = pickedResume();
    const box = $("#evAts");
    if (!r || !box) return;
    try { box.innerHTML = atsCompactHTML(await atsFor(r)); } catch (e) { box.innerHTML = errorHTML(e); }
  };
  bindJobPicker(main, debounce(drawAts, 600));
  bindResumePicker(main, drawAts);
  drawAts();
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
      await runAI("structure", "structureResume", { text: r.text }, { label: "Step 1 of 2: reading your resume's structure…", expect: 40, onDone: (x) => { r.structured = x.data; save("resumes"); } });
      if (!r.structured) return;
    }
    const answers = [t.facts, ...(S.ui.evalAnswers || []).filter((a) => a?.a?.trim()).map((a) => `Q: ${a.q}\nA: ${a.a}`)].filter(Boolean).join("\n\n");
    const job = clone(S.ui.job);
    const original = clone(r.structured);
    runAI("tailor", "tailor", { resume: resumeForAI(r), job: jobForAI(job), options: { intensity: t.intensity, keepLength: t.keepLength, answers, notes: t.notes } }, {
      label: `${r.structured ? "" : "Step 2 of 2: "}Tailoring “${r.name}” to ${job.title || "this job"}… (this is the longest step)`, expect: 90,
      onDone: (x) => { S.ui.tailorBase = { resumeId: r.id, resumeName: r.name, original, job }; S.ui.tailorChanges = computeChanges(original, x.data.resume); },
    });
  });
});

slots.evaluate = {
  render: (r) => {
    const d = r.data;
    const vClass = /Strong|Good/.test(d.verdict) ? "good" : /Stretch/.test(d.verdict) ? "warn" : "bad";
    return `<div class="card"><div class="row" style="flex-wrap:nowrap;align-items:flex-start">${scoreRing(Math.round(d.fitScore))}<div class="grow">
      <div class="row"><span class="badge ${vClass}">${esc(d.verdict)}</span><span class="badge accent">${esc(d.recommendation)}</span></div>
      <p style="margin:8px 0 0;font-size:1.05rem" contenteditable="true">${esc(d.headline)}</p></div></div>
      <hr><h4>What a recruiter sees in 6 seconds</h4><p contenteditable="true">${esc(d.recruiterSixSeconds)}</p>
      <div class="grid cols-2"><div><h4>Strengths</h4><ul class="list">${d.strengths.map((s) => `<li><b contenteditable="true">${esc(s.point)}</b><div class="small muted" contenteditable="true">${esc(s.evidence)}</div></li>`).join("")}</ul></div>
      <div><h4>Gaps</h4><ul class="list">${d.gaps.map((g) => `<li><div class="row">${sevBadge(g.severity)}<b class="grow">${esc(g.requirement)}</b></div><div class="small muted">${esc(g.status)}</div>${g.resumeEvidence ? `<div class="small evidence ${g.disputed ? "disputed" : ""}">${g.disputed ? "<b>Check this one:</b> your resume says " : "On your resume: "}“${esc(g.resumeEvidence)}”${g.disputed ? ". If that covers it, ignore this gap." : ""}</div>` : ""}<div class="small" contenteditable="true">${esc(g.suggestion)}</div></li>`).join("") || '<li class="muted">No major gaps.</li>'}</ul></div></div>
      ${r.evidence ? `<p class="small muted" style="margin-top:10px">Checked against your resume text: ${r.evidence.found} of the job's terms were found there and given to the AI as fact.${r.evidence.rechecked ? ` The first pass called ${r.evidence.rechecked} thing${r.evidence.rechecked > 1 ? "s" : ""} missing that your resume does show, so it was sent back and re-evaluated.` : ""}${r.evidence.disputed ? ` ${r.evidence.disputed} gap${r.evidence.disputed > 1 ? "s are" : " is"} still flagged “check this one”.` : ""} Think it got something wrong? Put the facts in “Extra facts” below and evaluate again.</p>` : ""}
      <hr><h4>Section by section</h4><ul class="list">${d.sectionFeedback.map((s) => `<li><b>${esc(s.section)}:</b> <span contenteditable="true">${esc(s.feedback)}</span></li>`).join("")}</ul>
      <hr><h4>Portfolio / reel</h4><p contenteditable="true">${esc(d.portfolioAdvice)}</p>
      ${d.questionsForYou?.length ? `<hr><h4>Questions only you can answer</h4><p class="small muted">Your answers are passed to tailoring as true facts. Skip any you'd rather not answer.</p>
        ${d.questionsForYou.map((q, i) => `<div class="field"><label>${esc(q)}</label><textarea data-ans="${i}" style="min-height:56px">${esc(S.ui.evalAnswers?.[i]?.a || "")}</textarea></div>`).join("")}` : ""}
      <div class="row end"><button class="btn small" data-track="saved">Track this job</button><button class="btn small" data-track="applied">I applied</button><button class="btn small" id="evSave">Save evaluation</button></div></div>`;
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
      toast(b.dataset.track === "applied" ? "Marked as applied. Follow-up set for a week from now." : "Added to tracker");
      renderNav();
    });
    $("#evSave", el)?.addEventListener("click", () => saveDocument("evaluation", `Evaluation: ${S.ui.job.title || "job"} @ ${S.ui.job.company || ""}`, { ...r.data, edited: el.innerText }));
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

function computeChanges(orig, tail) {
  const ch = [];
  const add = (c) => ch.push({ id: ch.length, accepted: true, edited: null, ...c });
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
  return ch;
}

function applyChanges(tail, changes) {
  const out = clone(tail);
  const val = (c) => (c.accepted ? c.edited ?? c.after : c.before);
  for (const c of changes) {
    if (c.kind === "field") {
      if (c.field === "headline") out.contact.headline = val(c);
      else if (c.j == null) out.sections[c.i].text = val(c);
      else out.sections[c.i].items[c.j][c.field] = val(c);
    }
    if (c.kind === "items" && !c.accepted) out.sections[c.i].items = clone(c.before);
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
    rm.filter((c) => !c.accepted).forEach((c) => nb.push(c.before));
    it.bullets = nb;
  }));
  return out;
}

const itemsText = (items) => (items || []).map((it) => [[it.title, it.organization, it.dates].filter(Boolean).join(" | "), ...(it.bullets || []).map((b) => `- ${b}`)].join("\n")).join("\n\n");

function changeHTML(c) {
  const st = c.accepted ? "" : "rejected";
  let body;
  if (c.kind === "items") body = `<div class="grid cols-2"><div><h4>Before</h4><div class="out-block small">${esc(itemsText(c.before))}</div></div><div><h4>After</h4><div class="out-block small">${esc(itemsText(c.after))}</div></div></div>`;
  else if (c.kind === "removed") body = `<div class="text"><del>${esc(c.before)}</del></div>`;
  else body = `<div class="text">${c.before ? wordDiff(c.before, c.edited ?? c.after) : `<ins>${esc(c.edited ?? c.after)}</ins>`}</div>
    <details><summary class="small" style="cursor:pointer">Edit wording</summary><textarea data-edit="${c.id}" style="margin-top:6px">${esc(c.edited ?? c.after)}</textarea></details>`;
  const ph = placeholdersIn(c.edited ?? c.after);
  return `<div class="change ${st}" data-change="${c.id}"><div class="row"><span class="where grow">${esc(c.label)}</span>
    ${ph.length && c.accepted ? `<span class="badge info" title="Replace with a real number before using">fill in ${ph.length}</span>` : ""}
    <div class="seg" role="radiogroup" aria-label="Accept or reject"><label><input type="radio" name="ch-${c.id}" value="1" ${c.accepted ? "checked" : ""}>${c.kind === "removed" ? "Remove" : "Accept"}</label><label><input type="radio" name="ch-${c.id}" value="0" ${!c.accepted ? "checked" : ""}>${c.kind === "removed" ? "Keep" : "Reject"}</label></div></div>${body}</div>`;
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
      ${changes.length ? changes.map(changeHTML).join("") : `<p class="muted">No wording changes.</p>`}
      ${d.changes?.length ? `<details style="margin-top:10px"><summary class="small" style="cursor:pointer">Claude's reasons for each change</summary><ul class="list small">${d.changes.map((c) => `<li><b>${esc(c.where)}</b>: ${esc(c.why)}</li>`).join("")}</ul></details>` : ""}
    </div>
    <div class="card" style="margin-top:14px"><div class="card-head"><h3>Result</h3><span class="spacer"></span><button class="btn primary" id="tSave">Save as new version</button></div>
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
      changes.forEach((c) => (c.accepted = all.dataset.all === "1"));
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
      toast("Saved as a new version");
      if (confirm("Saved. Open it in Resumes?")) go("resumes");
    });
  },
};

// ================= Jobs =================
const JOB_TYPES = ["Full-time", "Part-time", "Contract", "Contract-to-hire", "Freelance", "Internship", "Temporary", "Unspecified"];
const jobIndex = new Map();
S.ui.verify = {};

function searchDefaults() {
  const f = activeFocus();
  const src = (S.status.sources || []).filter((s) => s.active && s.id !== "web").map((s) => s.id);
  return { queries: (f.roles || []).slice(0, 3).join(", "), location: "", remoteOnly: false, maxAgeDays: 14, types: [], sources: src };
}

async function runSearch() {
  const f = S.ui.searchForm;
  const key = "jobs";
  if (S.pending[key]) return;
  const ctrl = new AbortController();
  const web = f.sources.includes("web");
  S.pending[key] = { label: web ? "Searching job boards, plus Claude searching studio sites and niche boards…" : "Searching job boards…", expect: web ? 90 : 20, t0: Date.now(), ctrl };
  delete S.errors[key];
  refreshSlot(key);
  updateNavBusy();
  try {
    const r = await api("POST", "/api/jobs/search", { queries: csv(f.queries), location: f.location, remoteOnly: f.remoteOnly, maxAgeDays: Number(f.maxAgeDays), types: f.types, sources: f.sources }, { signal: ctrl.signal });
    r.at = new Date().toISOString();
    S.results.jobs = r;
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

const isSaved = (id) => S.savedJobs.items.some((j) => j.id === id);

function jobCardHTML(j) {
  jobIndex.set(j.id, j);
  const v = S.ui.verify[j.url];
  const vBadge = v ? `<span class="badge ${v.status === "open" ? "good" : v.status === "closed" || v.status === "likely-closed" ? "bad" : ""}" title="${esc(v.reason)}">${v.status === "open" ? "Still open" : v.status === "closed" ? "Closed" : v.status === "likely-closed" ? "Likely closed" : v.status === "checking" ? "Checking…" : "Couldn't verify"}</span>` : "";
  const typeClass = /Contract|Freelance|Temporary/.test(j.type) ? "warn" : j.type === "Full-time" ? "good" : "";
  const tr = trackedFor(j);
  const applied = tr && tr.status !== "saved";
  const trBadge = tr ? `<span class="badge ${applied ? "good" : "accent"}">${applied ? `${STATUS_LABEL[tr.status]}${tr.appliedAt ? ` ${fmtDate(tr.appliedAt)}` : ""}` : "In tracker"}</span>` : "";
  return `<article class="card job" data-job="${esc(j.id)}">
    <div><h3><a href="${esc(j.applyUrl || j.url)}" target="_blank" rel="noopener">${esc(j.title)}</a></h3>
      <div class="meta"><b>${esc(j.company)}</b><span>${esc(j.location || "")}</span>${j.salary ? `<span>${esc(j.salary)}</span>` : ""}<span>${j.postedAt ? ago(j.postedAt) : esc(j.postedText || "date unknown")}</span></div>
      <div class="row" style="margin-top:6px;gap:6px"><span class="badge ${typeClass}">${esc(j.type)}</span>${j.remote ? '<span class="badge info">Remote</span>' : ""}<span class="badge">${esc(j.source)}${j.via ? ` · ${esc(j.via)}` : ""}</span>${(j.alsoOn || []).length ? `<span class="badge" title="Also listed on">also on ${esc(j.alsoOn.join(", "))}</span>` : ""}${vBadge}${trBadge}</div>
    </div>
    <div class="side">${scoreRing(j.fit?.score ?? 0, true)}<span class="small muted">fit</span></div>
    <div class="full small">${(j.fit?.why || []).length ? `<span class="muted">Why: ${esc(j.fit.why.join(" · "))}</span>` : ""}${j.fit?.missingSkills?.length ? `<div class="muted">Skills they list that you haven't: ${esc(j.fit.missingSkills.slice(0, 6).join(", "))}</div>` : ""}</div>
    ${(j.flags || []).length ? `<div class="full">${j.flags.map((f) => `<div class="flag ${f.level}">${esc(f.text)}</div>`).join("")}</div>` : ""}
    <div class="full row" style="gap:6px">
      <button class="btn small ${isSaved(j.id) ? "" : "primary"}" data-ja="save">${isSaved(j.id) ? "Saved ✓" : "Save"}</button>
      <button class="btn small" data-ja="evaluate">Evaluate & tailor</button>
      <button class="btn small" data-ja="cover">Cover letter</button>
      <button class="btn small" data-ja="company">Company check</button>
      <button class="btn small" data-ja="network">Referrals</button>
      ${applied ? "" : `<button class="btn small" data-ja="applied">I applied</button>`}
      ${tr ? "" : `<button class="btn small" data-ja="track">Track</button>`}
      <button class="btn small ghost" data-ja="verify">Verify still open</button>
      <button class="btn small ghost" data-ja="desc" aria-expanded="false">Details</button>
    </div>
    <div class="full desc" hidden>${esc(j.description)}</div>
  </article>`;
}

const trackedFor = (j) => S.tracker.items.find((x) => (j.id && x.jobId === j.id) || (x.url && x.url === (j.applyUrl || j.url)) || (x.company && x.role && norm2(x.company) === norm2(j.company) && norm2(x.role) === norm2(j.title)));
const norm2 = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
// "Duolingo, Inc." and "Duolingo" are the same company.
const coKey = (v) => norm2(v).replace(/\b(incorporated|inc|llc|ltd|limited|corp|corporation|co|company|gmbh|plc|group|holdings|the)\b/g, " ").replace(/\s+/g, " ").trim() || norm2(v);
const sameCompany = (a, b) => { const x = coKey(a), y = coKey(b); return !!x && !!y && (x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `)); };
const leadsAt = (company) => S.leads.items.filter((l) => l.rating !== "not" && sameCompany(l.company, company));

function trackJob(j, status = "saved", extra = {}) {
  let t = trackedFor(j);
  if (!t) {
    t = { id: uid(), jobId: j.id, company: j.company, role: j.title, url: j.applyUrl || j.url, location: j.location, type: j.type, salary: j.salary, description: j.description, status: "saved", savedAt: today(), appliedAt: "", followUpAt: "", contacts: "", notes: "", resumeId: "", coverId: "", source: j.source || "", history: [{ status: "saved", at: new Date().toISOString() }], ...extra };
    S.tracker.items.unshift(t);
  }
  // Marking applied moves a saved entry forward; it never moves an interview back.
  if (status === "applied" && t.status === "saved") {
    Object.assign(t, { status: "applied", appliedAt: t.appliedAt || today(), followUpAt: t.followUpAt || addDays(7), ...extra });
    (t.history ||= []).push({ status: "applied", at: new Date().toISOString() });
  }
  save("tracker");
  S.net = null; // companies changed, so the network view recomputes
  return t;
}

async function verifyJobs(js) {
  for (const j of js) S.ui.verify[j.url] = { status: "checking", reason: "" };
  redrawJobBadges(js);
  const urls = js.map((j) => j.url);
  try {
    const r = urls.length === 1 ? { results: { [urls[0]]: await api("POST", "/api/jobs/verify", { url: urls[0] }) } } : await api("POST", "/api/jobs/verify", { urls });
    Object.assign(S.ui.verify, r.results);
  } catch (e) {
    for (const u of urls) S.ui.verify[u] = { status: "unknown", reason: e.message };
  }
  redrawJobBadges(js);
}
function redrawJobBadges(js) {
  for (const j of js) {
    const el = document.querySelector(`[data-job="${CSS.escape(j.id)}"]`);
    if (el) {
      const open = !$(".desc", el).hidden;
      el.outerHTML = jobCardHTML(j);
      if (open) { const n = document.querySelector(`[data-job="${CSS.escape(j.id)}"] .desc`); if (n) n.hidden = false; }
    }
  }
}

function bindJobActions(root) {
  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-ja]");
    if (!b) return;
    const card = b.closest("[data-job]");
    const j = jobIndex.get(card.dataset.job) || S.savedJobs.items.find((x) => x.id === card.dataset.job);
    if (!j) return;
    const a = b.dataset.ja;
    if (a === "desc") { const d = $(".desc", card); d.hidden = !d.hidden; b.setAttribute("aria-expanded", String(!d.hidden)); }
    if (a === "save") {
      if (isSaved(j.id)) S.savedJobs.items = S.savedJobs.items.filter((x) => x.id !== j.id);
      else S.savedJobs.items.unshift({ ...j, savedAt: new Date().toISOString() });
      save("savedJobs");
      redrawJobBadges([j]);
      if (S.ui.jobsTab === "saved") rerender();
    }
    if (a === "verify") verifyJobs([j]);
    if (a === "evaluate") { setWorkingJob(j); go("evaluate"); }
    if (a === "cover") { setWorkingJob(j); go("cover"); }
    if (a === "network") { setWorkingJob(j); S.ui.netTab = "referral"; S.net = null; go("networking"); }
    if (a === "company") go("companies", `c=${encodeURIComponent(j.company)}&role=${encodeURIComponent(j.title)}`);
    if (a === "track") { trackJob(j); toast("Added to tracker"); renderNav(); redrawJobBadges([j]); }
    if (a === "applied") { trackJob(j, "applied", { resumeId: activeResume()?.id || "" }); toast("Marked as applied. Follow-up set for a week from now."); renderNav(); redrawJobBadges([j]); }
  });
}

function filteredJobs(all) {
  const f = S.ui.jf ||= { type: "", remote: "", source: "", minFit: 0, within: 0, text: "", sort: "fit" };
  let js = all.filter((j) => (!f.type || j.type === f.type) && (!f.remote || (f.remote === "remote" ? j.remote : !j.remote)) && (!f.source || j.source === f.source) && (j.fit?.score ?? 0) >= f.minFit && (!f.within || !j.postedAt || Date.now() - new Date(j.postedAt).getTime() <= f.within * 86400000));
  if (f.text) { const t = f.text.toLowerCase(); js = js.filter((j) => `${j.title} ${j.company} ${j.location} ${j.description}`.toLowerCase().includes(t)); }
  if (f.sort === "new") js = [...js].sort((a, b) => new Date(b.postedAt || 0) - new Date(a.postedAt || 0));
  return js;
}

view("jobs", "Jobs", (main, params) => {
  if (params.get("tab")) S.ui.jobsTab = params.get("tab");
  const f = S.ui.searchForm ||= searchDefaults();
  if (!S.results.jobs && S.ui.lastSearch) S.results.jobs = { ...S.ui.lastSearch, status: {}, dropped: {}, restored: true };
  const tab = S.ui.jobsTab;
  main.innerHTML = `${pageHead("Jobs", "Currently open postings from many boards. Expired and old postings are dropped, duplicates are merged, and each job shows its type, pay, fit and red flags.")}
  <div class="tabs" role="tablist"><button role="tab" aria-selected="${tab !== "saved"}" data-jt="results">Search</button><button role="tab" aria-selected="${tab === "saved"}" data-jt="saved">Saved (${S.savedJobs.items.length})</button></div>
  ${tab === "saved" ? `<div id="savedList">${S.savedJobs.items.length ? S.savedJobs.items.map(jobCardHTML).join("") : '<div class="card empty">No saved jobs yet.</div>'}</div>` : `
  <form class="card" id="searchForm">
    <div class="grid cols-3">
      <div class="field" style="grid-column:span 2"><label>Search for <span class="hint">comma-separated; from your active focus</span></label><input type="text" name="queries" value="${esc(f.queries)}"></div>
      <div class="field"><label>Location <span class="hint">optional</span></label><input type="text" name="location" value="${esc(f.location)}" placeholder="New York"></div>
    </div>
    <div class="row" style="margin-bottom:8px">
      <label class="check"><input type="checkbox" name="remoteOnly" ${f.remoteOnly ? "checked" : ""}>Remote only</label>
      <label class="check" style="font-weight:500">Posted within <select name="maxAgeDays" style="width:auto;min-height:32px;margin-left:6px">${[3, 7, 14, 30, 60].map((d) => `<option value="${d}" ${+f.maxAgeDays === d ? "selected" : ""}>${d} days</option>`).join("")}</select></label>
    </div>
    <details><summary class="small" style="cursor:pointer">Types and sources</summary>
      <div style="margin-top:10px"><label>Job types <span class="hint">none checked = all</span></label>${JOB_TYPES.filter((t) => t !== "Unspecified").map((t) => `<label class="check"><input type="checkbox" name="types" value="${t}" ${f.types.includes(t) ? "checked" : ""}>${t}</label>`).join("")}</div>
      <div style="margin-top:8px"><label>Sources</label>${(S.status.sources || []).map((s) => `<label class="check" title="${esc(s.note)}"><input type="checkbox" name="sources" value="${s.id}" ${f.sources.includes(s.id) ? "checked" : ""} ${s.active ? "" : "disabled"}>${esc(s.name)}${s.active ? "" : ` <span class="hint">(${s.id === "web" ? "needs Claude" : "needs key"})</span>`}${s.id === "web" && s.active ? ' <span class="hint">(uses API credit)</span>' : ""}</label>`).join("")}</div>
    </details>
    <div class="row" style="margin-top:12px"><button class="btn primary" type="submit">Search</button><button class="btn ghost" type="button" id="resetSearch">Reset to focus</button></div>
  </form>
  <div style="margin-top:14px">${slotHTML("jobs")}</div>`}`;

  $$("[data-jt]", main).forEach((b) => b.addEventListener("click", () => { S.ui.jobsTab = b.dataset.jt; history.replaceState(null, "", "#/jobs"); rerender(); }));
  bindJobActions(main);
  const form = $("#searchForm");
  if (!form) return;
  form.addEventListener("change", () => {
    const fd = new FormData(form);
    Object.assign(f, { queries: fd.get("queries"), location: fd.get("location"), remoteOnly: !!fd.get("remoteOnly"), maxAgeDays: fd.get("maxAgeDays"), types: fd.getAll("types"), sources: fd.getAll("sources") });
  });
  form.addEventListener("input", (e) => { if (e.target.name === "queries" || e.target.name === "location") f[e.target.name] = e.target.value; });
  form.addEventListener("submit", (e) => { e.preventDefault(); form.dispatchEvent(new Event("change")); if (!f.sources.length) return toast("Pick at least one source.", "bad"); runSearch(); });
  $("#resetSearch").addEventListener("click", () => { S.ui.searchForm = searchDefaults(); rerender(); });
});

slots.jobs = {
  empty: () => `<div class="card empty">Search to see open jobs. Free sources work without any keys.</div>`,
  render: (r) => {
    const fl = S.ui.jf ||= { type: "", remote: "", source: "", minFit: 0, within: 0, text: "", sort: "fit" };
    const srcs = [...new Set(r.jobs.map((j) => j.source))];
    const st = Object.entries(r.status || {});
    return `<div class="card">
      <div class="row small" style="margin-bottom:8px"><b>${r.jobs.length} open jobs</b><span class="muted">${r.restored ? `from your last search (${ago(r.at)}). Search again for fresh results.` : `searched ${r.total ?? "?"} postings · dropped ${r.dropped?.stale || 0} old, ${r.dropped?.expired || 0} expired, ${r.dropped?.offTopic || 0} off-topic`}</span></div>
      ${st.length ? `<div class="chips" style="margin-bottom:10px">${st.map(([id, s]) => `<span class="chip ${s.ok ? "" : "bad"}" title="${esc(s.error || "")}">${esc((S.status.sources.find((x) => x.id === id) || {}).name || id)}: ${s.ok ? s.count : "failed"}</span>`).join("")}</div>` : ""}
      ${st.some(([, s]) => !s.ok) ? `<p class="small muted">Failed sources are usually temporary (site down or rate limit). Hover a red chip for the reason.</p>` : ""}
      <div class="grid cols-4" id="jobFilters">
        <div class="field"><label>Type</label><select data-f="type"><option value="">All types</option>${JOB_TYPES.map((t) => `<option ${fl.type === t ? "selected" : ""}>${t}</option>`).join("")}</select></div>
        <div class="field"><label>Remote</label><select data-f="remote"><option value="">Any</option><option value="remote" ${fl.remote === "remote" ? "selected" : ""}>Remote</option><option value="onsite" ${fl.remote === "onsite" ? "selected" : ""}>On-site / hybrid</option></select></div>
        <div class="field"><label>Source</label><select data-f="source"><option value="">All sources</option>${srcs.map((s) => `<option ${fl.source === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></div>
        <div class="field"><label>Posted within</label><select data-f="within"><option value="0">Any</option>${[1, 3, 7, 14, 30].map((d) => `<option value="${d}" ${+fl.within === d ? "selected" : ""}>${d} day${d > 1 ? "s" : ""}</option>`).join("")}</select></div>
        <div class="field"><label>Minimum fit: <span id="minFitV">${fl.minFit}</span></label><input type="range" min="0" max="90" step="5" value="${fl.minFit}" data-f="minFit" ></div>
        <div class="field"><label>Sort</label><select data-f="sort"><option value="fit">Best fit</option><option value="new" ${fl.sort === "new" ? "selected" : ""}>Newest</option></select></div>
        <div class="field" style="grid-column:span 2"><label>Filter text</label><input type="search" data-f="text" value="${esc(fl.text)}" placeholder="e.g. Rive, games, NYC"></div>
      </div>
      <div class="row"><span class="small muted" id="shownCount"></span><span class="grow"></span><button class="btn small" id="verifyAll">Verify all shown</button></div>
    </div><div id="jobList" style="margin-top:12px"></div>`;
  },
  bind: (el, r) => {
    const draw = () => {
      const js = filteredJobs(r.jobs);
      $("#shownCount", el).textContent = `Showing ${Math.min(js.length, 100)} of ${js.length}`;
      $("#jobList", el).innerHTML = js.length ? js.slice(0, 100).map(jobCardHTML).join("") : `<div class="card empty">No jobs match these filters.</div>`;
    };
    const fl = S.ui.jf;
    $("#jobFilters", el).addEventListener("input", (e) => {
      const k = e.target.dataset.f;
      if (!k) return;
      fl[k] = ["minFit", "within"].includes(k) ? Number(e.target.value) : e.target.value;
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
  main.innerHTML = `${pageHead("Company check", "Before you apply: ratings from Glassdoor, Indeed and others (with links), how they treat contractors, pay, interview process, recent layoffs or news, and red flags. Claude searches the web; results are cached for 14 days.")}
  ${S.status.ai?.webSearch === false ? `<div class="notice info" style="margin-bottom:14px"><div class="grow">Company check searches the web, which ${esc(S.status.ai.label)}'s API can't do. Switch the AI provider to Claude in Settings to use it. Earlier results still show below.</div><a class="btn small" href="#/settings">Settings</a></div>` : ""}
  <div class="card"><div class="grid cols-3">
    <div class="field"><label>Company</label><input type="text" id="coName" value="${esc(S.ui.company || "")}" placeholder="e.g. Buck, Duolingo"></div>
    <div class="field"><label>Role <span class="hint">optional</span></label><input type="text" id="coRole" value="${esc(S.ui.companyRole || "")}"></div>
    <div class="field" style="align-self:end"><div class="row"><button class="btn primary" id="coRun"><span class="ai-dot"></span>Research</button><label class="check" style="margin:0"><input type="checkbox" id="coFresh">Ignore cache</label></div></div>
  </div></div>
  <div style="margin-top:14px">${slotHTML("company")}</div>
  ${cached.length ? `<div class="card" style="margin-top:14px"><h2>Researched before</h2><div class="chips">${cached.map((c) => `<button class="chip" data-co="${esc(c.data?.company || "")}">${esc(c.data?.company || "?")} <span class="faint">${ago(c.fetchedAt)}</span></button>`).join("")}</div></div>` : ""}`;
  const run = (refresh) => {
    const company = $("#coName").value.trim();
    if (!company) return toast("Enter a company name.", "bad");
    S.ui.company = company;
    S.ui.companyRole = $("#coRole").value.trim();
    runAI("company", "companyResearch", { company, role: S.ui.companyRole, refresh }, {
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
    if (d.raw) return `<div class="card"><p class="small muted">Claude's notes (couldn't be structured):</p><div class="out-block" contenteditable="true">${esc(d.raw)}</div>${sourcesHTML(r.sources)}</div>`;
    return `<div class="card"><div class="card-head"><h2>${esc(d.company)}</h2><span class="muted small">${esc([d.industry, d.size, d.headquarters].filter(Boolean).join(" · "))}</span><span class="spacer"></span><span class="badge">${r.cached ? `cached ${ago(r.fetchedAt)}` : "fresh"}</span></div>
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
      <div class="field"><label>Do it by</label><div class="row" style="flex-wrap:nowrap"><input type="date" name="nextActionAt" value="${esc(l.nextActionAt)}"><button type="button" class="btn small" data-plus="3">+3d</button><button type="button" class="btn small" data-plus="7">+7d</button></div></div></div>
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
  return `<div class="grid cols-4">
      <div class="card"><div class="stat">${st.leads}</div><div class="stat-label">Leads</div></div>
      <div class="card"><div class="stat">${st.high}</div><div class="stat-label">High quality</div></div>
      <div class="card"><div class="stat" style="color:${st.due ? "var(--bad)" : "inherit"}">${st.due}</div><div class="stat-label">Actions due</div></div>
      <div class="card"><div class="stat">${st.talking}</div><div class="stat-label">In conversation · ${st.waiting} awaiting reply</div></div>
    </div>
    <div class="card toolbar" style="margin-top:14px"><div class="row">
      <input type="search" id="lfText" placeholder="Search name, company, notes…" value="${esc(f.text)}" style="max-width:260px">
      <select id="lfStatus" class="mini" aria-label="Status"><option value="">Any status</option><option value="active" ${f.status === "active" ? "selected" : ""}>Active (not dead or quiet)</option>${LEAD_STATUSES.map((s) => `<option value="${s}" ${f.status === s ? "selected" : ""}>${LEAD_STATUS_LABEL[s]}</option>`).join("")}</select>
      <select id="lfRating" class="mini" aria-label="Rating"><option value="">Any rating</option>${[["good", "Good leads"], ["maybe", "Maybe"], ["not", "Not a fit"], ["unrated", "Not rated yet"], ["hide-not", "Hide “not a fit”"]].map(([v, l]) => `<option value="${v}" ${f.rating === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <select id="lfSort" class="mini" aria-label="Sort">${[["quality", "Best quality first"], ["due", "Next action date"], ["recent", "Recently added"], ["company", "Company"], ["name", "Name"]].map(([v, l]) => `<option value="${v}" ${f.sort === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      ${coName ? `<span class="chip">At ${esc(coName)}<button id="lfCoClear" aria-label="Clear company filter">✕</button></span>` : ""}
      <span class="grow"></span><button class="btn small" id="leadCsv">Export CSV</button><button class="btn primary small" id="leadAdd">+ Add lead</button>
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
      <div class="field"><label>Who</label><input type="text" id="oRecipient" value="${esc(o.recipient)}" placeholder="Sam Lee, Motion Lead at Duolingo"></div>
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
  if (!f) return `<div class="card empty">Pick a job and press <b>Find people who can refer me</b>. You'll see your own connections at the company first, then (with Claude) people in your field who work there.</div>`;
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
      ${web ? `<label class="check"><input type="checkbox" id="refWeb" ${S.ui.refWeb === false ? "" : "checked"}>Also search the web for people in my field who work there <span class="hint">(AI, uses Claude's web search)</span></label>` : `<p class="small muted">Web search for people is off with ${esc(S.status.ai?.label || "this AI")}${S.status.aiReady ? "" : " (no AI connected yet)"}. Your connections, leads and search links still work.</p>`}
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
    $("#refSave", el).addEventListener("click", () => saveDocument("referral", `Referral plan: ${S.ui.job.company || S.ui.job.title}`, r.data));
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
      <div class="grid cols-2">
        <div class="field"><label>Format</label><select data-co="format">${[["letter", "Classic letter"], ["email", "Email to a person"], ["portal", "Application text box"], ["dm", "Short DM"]].map(([v, l]) => `<option value="${v}" ${o.format === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <div class="field"><label>Tone</label><select data-co="tone">${["warm and direct", "confident and concise", "enthusiastic but grounded", "formal", "playful (for studios with personality)"].map((t) => `<option ${o.tone === t ? "selected" : ""}>${t}</option>`).join("")}</select></div>
        <div class="field"><label>Length</label><select data-co="length">${["short (150-200 words)", "standard (250-350 words)", "long (400-450 words)"].map((t) => `<option ${o.length === t ? "selected" : ""}>${t}</option>`).join("")}</select></div>
        <div class="field"><label>To <span class="hint">optional</span></label><input type="text" data-co="recipient" value="${esc(o.recipient)}" placeholder="Sam Lee, Creative Director"></div>
      </div>
      <div class="field"><label>Why this job? <span class="hint">your hook: a project of theirs, a connection, a reason</span></label><textarea data-co="hook" style="min-height:70px">${esc(o.hook)}</textarea></div>
      <div class="field"><label>Anything else <span class="hint">optional</span></label><input type="text" data-co="notes" value="${esc(o.notes)}" placeholder="Mention I can start in January"></div>
      <button class="btn primary" id="clRun"><span class="ai-dot"></span>Write cover letter</button></div>
    ${saved.length ? `<div class="card"><h2>Saved letters</h2><ul class="list">${saved.map((d) => `<li class="row"><button class="btn ghost small grow" style="justify-content:flex-start" data-load="${esc(d.id)}">${esc(d.title)}</button><span class="small muted">${fmtDate(d.createdAt)}</span><button class="btn small ghost danger" data-del="${esc(d.id)}" aria-label="Delete">✕</button></li>`).join("")}</ul></div>` : ""}
  </div><div>${slotHTML("cover")}</div></div>`;
  bindJobPicker(main);
  bindResumePicker(main);
  main.addEventListener("input", (e) => { if (e.target.dataset.co) o[e.target.dataset.co] = e.target.value; });
  main.addEventListener("change", (e) => { if (e.target.dataset.co) o[e.target.dataset.co] = e.target.value; });
  $("#clRun").addEventListener("click", () => {
    if (!hasJob()) return toast("Paste the job description first.", "bad");
    S.ui.coverDocId = null;
    runAI("cover", "coverLetter", { resume: resumeForAI(pickedResume()), job: jobForAI(), options: { ...o } }, { label: "Writing your letter…", expect: 60 });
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
      <hr><h4>Check it</h4><p class="small muted" id="clTellsMsg">${tells.length ? `Generic or AI-sounding: <b>${esc(tells.join(", "))}</b>. Rewrite those in your own words.` : "No stock phrases found."} Bracketed bits are placeholders to fill in.</p>
      <div class="out-block" id="clPreview">${highlightTells(d.body)}</div>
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
    $("#clHuman", el).addEventListener("click", () => runAI("humanize", "humanize", { text: d.body, purpose: `cover letter (${S.ui.coverOpts?.format || "letter"})` }, {
      label: "Rewriting in your voice…", expect: 30,
      onDone: (x) => { d.previousBody = d.body; d.body = x.data.text; refreshSlot("cover"); },
    }));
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
    $("#ivSave", el).addEventListener("click", () => saveDocument("interview", `Interview prep: ${S.ui.job.title} @ ${S.ui.job.company}`, { ...r.data, editedText: $("#ivSheet", el).innerText }));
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

function editApplication(t = null) {
  const isNew = !t;
  t = t ? clone(t) : { id: uid(), company: "", role: "", url: "", location: "", type: "", salary: "", status: "saved", savedAt: today(), appliedAt: "", followUpAt: "", contacts: "", notes: "", resumeId: "", coverId: "", description: "", history: [] };
  const covers = S.documents.items.filter((d) => d.type === "cover");
  const d = dialog(`<form method="dialog"><div class="dlg-body"><h2>${isNew ? "Add application" : esc(`${t.role} · ${t.company}`)}</h2>
    <div class="grid cols-2">
      <div class="field"><label>Company</label><input type="text" name="company" value="${esc(t.company)}" required></div>
      <div class="field"><label>Role</label><input type="text" name="role" value="${esc(t.role)}" required></div>
      <div class="field"><label>Status</label><select name="status">${STATUSES.map((s) => `<option value="${s}" ${t.status === s ? "selected" : ""}>${STATUS_LABEL[s]}</option>`).join("")}</select></div>
      <div class="field"><label>Type</label><select name="type"><option value="">—</option>${JOB_TYPES.map((x) => `<option ${t.type === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
      <div class="field"><label>Applied on</label><input type="date" name="appliedAt" value="${esc(t.appliedAt)}"></div>
      <div class="field"><label>Follow up on</label><div class="row" style="flex-wrap:nowrap"><input type="date" name="followUpAt" value="${esc(t.followUpAt)}"><button type="button" class="btn small" data-plus="7">+7d</button></div></div>
      <div class="field"><label>Posting URL</label><input type="url" name="url" value="${esc(t.url)}"></div>
      <div class="field"><label>Salary / rate</label><input type="text" name="salary" value="${esc(t.salary)}"></div>
      <div class="field"><label>Resume used</label><select name="resumeId"><option value="">—</option>${S.resumes.items.map((r) => `<option value="${esc(r.id)}" ${t.resumeId === r.id ? "selected" : ""}>${esc(r.name)}</option>`).join("")}</select></div>
      <div class="field"><label>Cover letter used</label><select name="coverId"><option value="">—</option>${covers.map((c) => `<option value="${esc(c.id)}" ${t.coverId === c.id ? "selected" : ""}>${esc(c.title)}</option>`).join("")}</select></div>
    </div>
    <div class="field"><label>Contacts <span class="hint">recruiter, referrer, hiring manager</span></label><textarea name="contacts" style="min-height:60px">${esc(t.contacts)}</textarea></div>
    <div class="field"><label>Notes</label><textarea name="notes">${esc(t.notes)}</textarea></div>
    ${peopleAtHTML(t.company)}
    <details><summary class="small" style="cursor:pointer">Job description</summary><textarea name="description" class="tall" style="margin-top:6px">${esc(t.description)}</textarea></details>
    ${t.history?.length ? `<p class="small muted" style="margin-top:10px">History: ${t.history.map((h) => `${STATUS_LABEL[h.status]} ${fmtDate(h.at)}`).join(" → ")}</p>` : ""}
  </div><div class="dlg-foot">${isNew ? "" : `<button type="button" class="btn ghost danger" data-delete>Delete</button><button type="button" class="btn ghost" data-archive>${t.archived ? "Restore" : "Archive"}</button><button type="button" class="btn ghost" data-use>Use this job in tools</button>`}<span class="grow"></span><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" value="save">Save</button></div></form>`, {
    onOpen: (dlg) => {
      const f = $("form", dlg);
      $("[data-plus]", dlg).addEventListener("click", () => (f.followUpAt.value = addDays(7)));
      f.status.addEventListener("change", () => {
        if (f.status.value === "applied" && !f.appliedAt.value) f.appliedAt.value = today();
        if (["applied", "interviewing"].includes(f.status.value) && !f.followUpAt.value) f.followUpAt.value = addDays(7);
      });
      $("[data-delete]", dlg)?.addEventListener("click", () => {
        if (!confirm("Delete this application?")) return;
        S.tracker.items = S.tracker.items.filter((x) => x.id !== t.id);
        save("tracker");
        S.net = null;
        dlg.close();
        rerender();
      });
      $("[data-archive]", dlg)?.addEventListener("click", () => { archiveApp(t.id, !t.archived); dlg.close(); });
      $("[data-use]", dlg)?.addEventListener("click", () => { setWorkingJob({ title: f.role.value, company: f.company.value, url: f.url.value, description: f.description.value, type: f.type.value, salary: f.salary.value }); dlg.close(); toast("Loaded into Evaluate, Cover Letters, Networking and Interview Prep"); });
      f.addEventListener("submit", () => {
        const fd = Object.fromEntries(new FormData(f));
        if (fd.status !== t.status || isNew) (t.history ||= []).push({ status: fd.status, at: new Date().toISOString() });
        Object.assign(t, fd);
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
const DONE_STATUSES = ["rejected", "ghosted"];

function archiveApp(id, on = true) {
  const t = S.tracker.items.find((x) => x.id === id);
  if (!t) return;
  t.archived = on;
  if (on) t.archivedAt = new Date().toISOString(); else delete t.archivedAt;
  save("tracker");
  S.net = null;
  toast(on ? "Archived. Find it under Show → Archived." : "Restored");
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

view("tracker", "Tracker", (main) => {
  const all = S.tracker.items;
  const show = S.ui.trackerShow || "active";
  const month = S.ui.trackerMonth || "";
  const tq = (S.ui.trackerSearch || "").toLowerCase();
  const mode = S.ui.trackerMode || "board";
  const inShow = (t) => (show === "all" ? true : show === "archived" ? !!t.archived : !t.archived);
  const shown = all.filter(inShow);
  const months = [...new Set(shown.map(monthOf))].sort().reverse();
  const scoped = shown.filter((t) => !month || monthOf(t) === month);
  const items = tq ? scoped.filter((t) => `${t.role} ${t.company} ${t.notes} ${t.contacts} ${t.location}`.toLowerCase().includes(tq)) : scoped;
  const due = all.filter(isFollowUpDue);
  const sent = scoped.filter((t) => t.appliedAt || ["applied", "interviewing", "offer", "rejected", "ghosted"].includes(t.status));
  const weekAgo = addDays(-7);
  const heard = sent.filter((t) => ["interviewing", "offer", "rejected"].includes(t.status)).length;
  const leadCount = (t) => leadsAt(t.company).length;
  const doneCount = all.filter((t) => !t.archived && DONE_STATUSES.includes(t.status)).length;
  const scopeLabel = month ? monthLabel(month) : show === "archived" ? "archived" : "total";
  const acts = (t) => `<span class="tact"><button class="link" data-tact="archive" data-id="${esc(t.id)}">${t.archived ? "Restore" : "Archive"}</button><button class="link danger" data-tact="delete" data-id="${esc(t.id)}">Delete</button></span>`;
  const card = (t) => `<div class="app-card ${t.archived ? "dim" : ""}" data-app="${esc(t.id)}" tabindex="0" role="button"><b>${esc(t.role)}</b><div class="muted">${esc(t.company)}</div>${leadCount(t) ? `<div class="small"><span class="badge accent">${leadCount(t)} lead${leadCount(t) > 1 ? "s" : ""} here</span></div>` : ""}
      ${t.appliedAt ? `<div class="small faint">Applied ${fmtDate(t.appliedAt)}</div>` : ""}${isFollowUpDue(t) ? `<div class="due">Follow up due</div>` : t.followUpAt && !t.archived && ["applied", "interviewing", "saved"].includes(t.status) ? `<div class="small faint">Follow up ${fmtDate(t.followUpAt)}</div>` : ""}${acts(t)}</div>`;
  const rows = (list) => list.map((t) => `<tr data-app="${esc(t.id)}" class="${t.archived ? "dim" : ""}" style="cursor:pointer"><td><b>${esc(t.role)}</b></td><td>${esc(t.company)}</td><td>${STATUS_LABEL[t.status]}${t.archived ? ' <span class="badge">archived</span>' : ""}</td><td>${fmtDate(t.appliedAt)}</td><td ${isFollowUpDue(t) ? 'style="color:var(--bad);font-weight:600"' : ""}>${t.archived ? "" : fmtDate(t.followUpAt)}</td><td>${esc(t.type)}</td><td>${leadCount(t) || ""}</td><td class="small">${esc(resumeById(t.resumeId)?.name || "")}</td><td>${acts(t)}</td></tr>`).join("");
  const head = `<thead><tr><th>Role</th><th>Company</th><th>Status</th><th>Applied</th><th>Follow up</th><th>Type</th><th>Leads</th><th>Resume</th><th></th></tr></thead>`;

  let body;
  if (!all.length) body = `<div class="card empty">No applications yet. Add one, or press “I applied” or “Track” on any job.</div>`;
  else if (!items.length) body = `<div class="card empty">${tq ? `No applications match “${esc(S.ui.trackerSearch)}”.` : show === "archived" ? "Nothing archived yet. Archive an application to tuck it away without deleting it." : "Nothing here for this month."}</div>`;
  else if (mode === "month") {
    const groups = [...new Set(items.map(monthOf))].sort().reverse();
    body = groups.map((m) => {
      const g = items.filter((t) => monthOf(t) === m).sort((a, b) => String(b.appliedAt || b.savedAt || "").localeCompare(String(a.appliedAt || a.savedAt || "")));
      const n = (st) => g.filter((t) => t.status === st).length;
      const applied = g.filter((t) => t.appliedAt || t.status !== "saved").length;
      const chips = [[applied, "applied"], [n("interviewing"), "interviewing"], [n("offer"), "offer"], [n("rejected"), "rejected"], [n("ghosted"), "no reply"], [n("saved"), "just saved"]].filter(([c]) => c);
      return `<div class="card" style="margin-bottom:14px"><div class="card-head"><h2>${esc(monthLabel(m))}</h2><span class="spacer"></span><span class="muted small">${g.length} job${g.length === 1 ? "" : "s"}</span></div>
        <div class="chips" style="margin-bottom:10px">${chips.map(([c, l]) => `<span class="chip">${c} ${l}</span>`).join("")}</div>
        <div class="table-wrap"><table>${head}<tbody>${rows(g)}</tbody></table></div></div>`;
    }).join("");
  } else if (mode === "board") body = `<div class="kanban">${STATUSES.map((st) => {
    const its = items.filter((t) => t.status === st);
    return `<div class="lane"><h4><span>${STATUS_LABEL[st]}</span><span>${its.length}</span></h4>${its.map(card).join("")}</div>`;
  }).join("")}</div>`;
  else body = `<div class="card table-wrap"><table>${head}<tbody>${rows(items)}</tbody></table></div>`;

  main.innerHTML = `${pageHead("Applications", "Every job you've applied to, from saved through offer. Archive what's finished, or view it month by month.", `<button class="btn" id="csvBtn">Export CSV</button><button class="btn primary" id="addApp">+ Add</button>`)}
  ${due.length ? `<div class="notice warn" style="margin-bottom:14px"><div class="grow"><b>${due.length} follow-up${due.length > 1 ? "s" : ""} due:</b> ${due.map((t) => esc(`${t.role} @ ${t.company}`)).join(", ")}. A short, friendly check-in is normal about a week after applying.</div></div>` : ""}
  <div class="grid cols-4" style="margin-bottom:14px">
    <div class="card"><div class="stat">${sent.length}</div><div class="stat-label">Applied (${esc(scopeLabel)})</div></div>
    <div class="card"><div class="stat">${sent.filter((t) => t.appliedAt && t.appliedAt >= weekAgo).length}</div><div class="stat-label">Applied in the last 7 days</div></div>
    <div class="card"><div class="stat">${sent.filter((t) => t.status === "applied").length}</div><div class="stat-label">Waiting to hear back</div></div>
    <div class="card"><div class="stat">${sent.length ? `${Math.round((heard / sent.length) * 100)}%` : "—"}</div><div class="stat-label">Heard back (${heard} of ${sent.length})</div></div>
  </div>
  <div class="row" style="margin-bottom:10px">
    <div class="tabs grow" role="tablist" style="margin-bottom:0"><button role="tab" aria-selected="${mode === "board"}" data-tm="board">Board</button><button role="tab" aria-selected="${mode === "table"}" data-tm="table">Table</button><button role="tab" aria-selected="${mode === "month"}" data-tm="month">By month</button></div>
    <select id="trShow" class="mini" aria-label="Show"><option value="active" ${show === "active" ? "selected" : ""}>Active</option><option value="archived" ${show === "archived" ? "selected" : ""}>Archived (${all.filter((t) => t.archived).length})</option><option value="all" ${show === "all" ? "selected" : ""}>Everything</option></select>
    <select id="trMonth" class="mini" aria-label="Month"><option value="">All months</option>${months.map((m) => `<option value="${m}" ${m === month ? "selected" : ""}>${esc(monthLabel(m))} (${shown.filter((t) => monthOf(t) === m).length})</option>`).join("")}</select>
    <input type="search" id="trackerSearch" placeholder="Search applications…" value="${esc(S.ui.trackerSearch || "")}" style="max-width:220px">
    ${doneCount && show !== "archived" ? `<button class="btn small" id="archiveDone" title="Archive every application marked Rejected or Ghosted">Archive ${doneCount} rejected / no reply</button>` : ""}
  </div>
  ${body}`;

  $("#addApp").addEventListener("click", () => editApplication());
  $("#trackerSearch")?.addEventListener("input", debounce((e) => {
    S.ui.trackerSearch = e.target.value;
    rerender();
    const el = $("#trackerSearch");
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }, 250));
  $("#trShow").addEventListener("change", (e) => { S.ui.trackerShow = e.target.value; S.ui.trackerMonth = ""; rerender(); });
  $("#trMonth").addEventListener("change", (e) => { S.ui.trackerMonth = e.target.value; rerender(); });
  $("#archiveDone")?.addEventListener("click", () => {
    const list = all.filter((t) => !t.archived && DONE_STATUSES.includes(t.status));
    if (!confirm(`Archive ${list.length} rejected / no-reply application${list.length > 1 ? "s" : ""}? You can restore them from Show → Archived.`)) return;
    for (const t of list) { t.archived = true; t.archivedAt = new Date().toISOString(); }
    save("tracker");
    S.net = null;
    renderNav();
    rerender();
  });
  $$("[data-tm]", main).forEach((b) => b.addEventListener("click", () => { S.ui.trackerMode = b.dataset.tm; rerender(); }));
  main.addEventListener("click", (e) => {
    const act = e.target.closest("[data-tact]");
    if (act) { e.stopPropagation(); return act.dataset.tact === "delete" ? deleteApp(act.dataset.id) : archiveApp(act.dataset.id, !all.find((x) => x.id === act.dataset.id)?.archived); }
    const a = e.target.closest("[data-app]");
    if (a) editApplication(S.tracker.items.find((x) => x.id === a.dataset.app));
  });
  main.addEventListener("keydown", (e) => { const a = e.target.closest("[data-app]"); if (a && e.key === "Enter" && e.target === a) editApplication(S.tracker.items.find((x) => x.id === a.dataset.app)); });
  $("#csvBtn").addEventListener("click", () => {
    const cols = ["company", "role", "status", "month", "type", "salary", "appliedAt", "followUpAt", "archived", "url", "contacts", "notes"];
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    download(`applications-${today()}.csv`, [cols.join(","), ...all.map((t) => cols.map((c) => q(c === "month" ? monthOf(t) : c === "archived" ? (t.archived ? "yes" : "") : t[c])).join(","))].join("\n"), "text/csv");
  });
});

// ================= Settings =================
view("settings", "Settings", async (main) => {
  main.innerHTML = `${pageHead("Settings", `<span class="one-line">Keys stay on this computer in data/settings.json and are never shown back in full.</span>`)}<div class="loading"><div class="spinner"></div>Loading…</div>`;
  let s;
  try { s = await api("GET", "/api/state/settings"); } catch (e) { main.innerHTML = errorHTML(e); return; }
  const keyField = (k, label, hint, href) => `<div class="field"><label>${label} ${href ? `<a class="hint" href="${href}" target="_blank" rel="noopener">get one ↗</a>` : ""}</label>
    <div class="row" style="flex-wrap:nowrap"><input type="password" name="${k}" autocomplete="off" placeholder="${s[`${k}Set`] ? `Saved: ${esc(s[k])}${s[`${k}FromEnv`] ? " (from .env)" : ""}` : "Not set"}">${s[`${k}Set`] && !s[`${k}FromEnv`] ? `<button type="button" class="btn small ghost danger" data-clear="${k}">Remove</button>` : ""}</div>${hint ? `<div class="hint">${hint}</div>` : ""}</div>`;
  const theme = ls.get("theme", "system");
  main.innerHTML = `${pageHead("Settings", `<span class="one-line">Keys stay on this computer in data/settings.json and are never shown back in full.</span>`)}
  <form id="setForm" class="stack" autocomplete="off">
    <div class="card"><h2>AI provider</h2>
      <p class="small muted">Used for evaluation, tailoring, resume structuring, cover letters, outreach, lead assessment, networking plans and interview prep. Billed to your own account with that provider.</p>
      <div class="seg" role="radiogroup" aria-label="AI provider" style="margin-bottom:12px">${[["claude", "Claude (Anthropic)"], ["deepseek", "DeepSeek"], ["local", "Local AI (this computer)"]].map(([v, l]) => `<label><input type="radio" name="aiProvider" value="${v}" ${(s.aiProvider || "claude") === v ? "checked" : ""}>${l}</label>`).join("")}</div>
      <div data-prov="claude" ${(s.aiProvider || "claude") === "claude" ? "" : "hidden"}>
        ${keyField("anthropicApiKey", "Anthropic API key", "", "https://console.anthropic.com/settings/keys")}
        <div class="field"><label>Model</label><input type="text" name="model" value="${esc(s.model)}" list="models" style="max-width:320px"><datalist id="models"><option value="claude-opus-5-5"><option value="claude-sonnet-5-5"><option value="claude-haiku-5-5"></datalist><div class="hint">Default claude-opus-5-5 (best writing and judgment). Sonnet is cheaper and faster.</div></div>
        <label class="check"><input type="checkbox" name="useFallbacks" ${s.useFallbacks ? "checked" : ""}>Server-side fallbacks</label>
        <div class="hint">On by default. If the model declines a request, Anthropic retries it on a fallback model so you still get an answer. Turn off to only ever use the model above.</div>
        <p class="small muted" style="margin-top:8px">Claude can search the web, so Company check and the AI web job search work with it.</p>
      </div>
      <div data-prov="local" ${s.aiProvider === "local" ? "" : "hidden"}>
        <p class="small muted" style="margin-top:0">Run an AI on your own computer with a free program like <b>Ollama</b> or <b>LM Studio</b>. Those programs offer a small local server, so this is still an “API”, but it runs on your machine: no account, no key, no cost per use, and your resume never leaves the computer.</p>
        <details style="margin-bottom:10px"><summary class="small" style="cursor:pointer"><b>Just installed Ollama? Do this</b></summary>
          <ol class="steps small"><li>Make sure Ollama is running (its llama icon is in your system tray). It starts a local server on its own.</li>
            <li>Download a model. Open Command Prompt or PowerShell and run <code class="mono">ollama pull llama3.1:8b</code> (about 5 GB; needs roughly 8 GB of free memory). On a weaker computer try <code class="mono">llama3.2:3b</code>, but expect weaker results.</li>
            <li>In Ollama's own Settings, set <b>Context length</b> to 16k or more, so long resumes aren't cut off.</li>
            <li>Back here: press <b>Ollama</b> below, then <b>Test connection &amp; find models</b>, then <b>Save settings</b>.</li></ol></details>
        <div class="row" style="margin-bottom:8px"><span class="small muted">Quick fill:</span><button type="button" class="btn small" data-preset="http://localhost:11434/v1">Ollama</button><button type="button" class="btn small" data-preset="http://localhost:1234/v1">LM Studio</button><button type="button" class="btn small" data-preset="http://localhost:8080/v1">llama.cpp</button><button type="button" class="btn small" data-preset="http://localhost:1337/v1">Jan</button></div>
        <div class="field"><label>Server address</label><input type="text" name="localBaseUrl" value="${esc(s.localBaseUrl)}" placeholder="http://localhost:11434/v1"></div>
        <div class="field"><label>Model</label><div class="row" style="flex-wrap:nowrap"><input type="text" name="localModel" value="${esc(s.localModel)}" list="localmodels" placeholder="llama3.1:8b" style="max-width:320px"><datalist id="localmodels"></datalist><button type="button" class="btn small" id="localTest">Test connection &amp; find models</button></div><div id="localStatus" class="small" style="margin-top:6px" role="status"></div></div>
        ${keyField("localApiKey", "Key <span class='hint'>only if your server asks for one</span>", "")}
        <div class="notice warn small"><div class="grow"><b>What to expect.</b> Small local models are slower and less careful than Claude. For evaluation and tailoring, use a 7B+ model (for example Llama 3.1 8B, Qwen 2.5 7B or bigger) and raise its <b>context length</b> to 16k or more (Ollama defaults to a small window that cuts off long resumes). Company check and AI web job search need web search, so they only work with Claude.</div></div>
      </div>
      <div data-prov="deepseek" ${s.aiProvider === "deepseek" ? "" : "hidden"}>
        ${keyField("deepseekApiKey", "DeepSeek API key", "", "https://platform.deepseek.com/api_keys")}
        <div class="field"><label>Model</label><input type="text" name="deepseekModel" value="${esc(s.deepseekModel)}" list="dsmodels" style="max-width:320px"><datalist id="dsmodels"><option value="deepseek-v4-flash"></datalist><div class="hint">Default deepseek-v4-flash. If DeepSeek renames its models, put the new name here.</div></div>
        <div class="notice info small"><div class="grow">DeepSeek's API has no web search, so <b>Company check</b> and the <b>AI web search</b> job source are off while DeepSeek is selected. Everything else works. Note: per DeepSeek's privacy policy, what you send (your resume, job text) is processed and stored on servers in China.</div></div>
      </div>
    </div>
    <div class="card"><h2>Job search keys <span class="hint">all optional, all free tiers</span></h2>
      <div class="grid cols-2">
        <div class="field"><label>Adzuna app ID <a class="hint" href="https://developer.adzuna.com/" target="_blank" rel="noopener">get one ↗</a></label><input type="text" name="adzunaAppId" value="${esc(s.adzunaAppId)}"></div>
        ${keyField("adzunaAppKey", "Adzuna app key", "")}
        <div class="field"><label>Adzuna country</label><select name="adzunaCountry">${["us", "gb", "ca", "au", "de", "fr", "nl", "in", "nz", "sg", "za", "at", "be", "br", "ch", "es", "it", "mx", "pl"].map((c) => `<option ${s.adzunaCountry === c ? "selected" : ""}>${c}</option>`).join("")}</select></div>
        ${keyField("rapidApiKey", "RapidAPI key (JSearch)", "Subscribe to JSearch's free plan on RapidAPI. Covers LinkedIn, Indeed, Glassdoor, ZipRecruiter via Google for Jobs.", "https://rapidapi.com/letscrape-6bRBa3QguO5/api/jsearch")}
        ${keyField("usajobsKey", "USAJOBS key", "", "https://developer.usajobs.gov/apirequest/")}
        <div class="field"><label>USAJOBS email <span class="hint">the one you registered with</span></label><input type="email" name="usajobsEmail" value="${esc(s.usajobsEmail)}"></div>
      </div></div>
    <div class="card"><h2>Company career boards</h2><p class="small muted">Board names from the company's careers URL, e.g. boards.greenhouse.io/<b>figma</b>, jobs.lever.co/<b>name</b>, jobs.ashbyhq.com/<b>name</b>. Add studios you'd love to work at.</p>
      <div class="grid cols-3">${[["greenhouseBoards", "Greenhouse"], ["leverBoards", "Lever"], ["ashbyBoards", "Ashby"]].map(([k, l]) => `<div class="field"><label>${l}</label><textarea name="${k}" style="min-height:140px">${esc((s[k] || []).join("\n"))}</textarea></div>`).join("")}</div>
      <button type="button" class="btn small ghost" id="resetBoards">Reset to defaults</button></div>
    <div class="row"><button class="btn primary" type="submit">Save settings</button></div>
  </form>
  <div class="card" style="margin-top:14px"><h2>Job sources</h2><ul class="list">${(S.status.sources || []).map((x) => `<li class="row"><span class="badge ${x.active ? "good" : ""}">${x.active ? "active" : "off"}</span><b>${esc(x.name)}</b><span class="small muted grow">${esc(x.note)}</span></li>`).join("")}</ul></div>
  <div class="card" style="margin-top:14px"><h2>Appearance</h2><div class="seg" role="radiogroup">${["system", "light", "dark"].map((t) => `<label><input type="radio" name="theme" value="${t}" ${theme === t ? "checked" : ""}>${t[0].toUpperCase() + t.slice(1)}</label>`).join("")}</div></div>
  <div class="card" style="margin-top:14px"><h2>Privacy</h2><p class="small">Your profile, resumes, letters, tracker, leads, imported LinkedIn connections and keys are saved as JSON files in the <code class="mono">data/</code> folder of this app, which git ignores. The server only listens on this computer. Text is sent to Anthropic only when you press an AI button, and job searches call the job boards directly.</p></div>`;
  const form = $("#setForm");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const body = { aiProvider: fd.get("aiProvider"), model: fd.get("model"), deepseekModel: fd.get("deepseekModel"), localBaseUrl: fd.get("localBaseUrl"), localModel: fd.get("localModel"), useFallbacks: !!fd.get("useFallbacks"), adzunaAppId: fd.get("adzunaAppId"), adzunaCountry: fd.get("adzunaCountry"), usajobsEmail: fd.get("usajobsEmail"), greenhouseBoards: fd.get("greenhouseBoards"), leverBoards: fd.get("leverBoards"), ashbyBoards: fd.get("ashbyBoards") };
    for (const k of ["anthropicApiKey", "deepseekApiKey", "localApiKey", "adzunaAppKey", "rapidApiKey", "usajobsKey"]) if (fd.get(k)) body[k] = fd.get(k);
    try {
      await api("PUT", "/api/state/settings", body);
      await refreshStatus();
      S.ui.searchForm = null;
      toast("Settings saved");
      rerender();
    } catch (err) { toast(err.message, "bad"); }
  });
  main.addEventListener("click", async (e) => {
    const c = e.target.closest("[data-clear]");
    if (c && confirm("Remove this key?")) { await api("PUT", "/api/state/settings", { [c.dataset.clear]: "" }); await refreshStatus(); rerender(); }
    const preset = e.target.closest("[data-preset]");
    if (preset) { form.localBaseUrl.value = preset.dataset.preset; $("#localStatus").textContent = ""; }
    if (e.target.id === "localTest") {
      const out = $("#localStatus");
      out.className = "small muted";
      out.textContent = "Looking for your local AI…";
      try {
        const r = await api("POST", "/api/local/models", { baseUrl: form.localBaseUrl.value, apiKey: form.localApiKey?.value || "" });
        $("#localmodels").innerHTML = r.models.map((m) => `<option value="${esc(m)}">`).join("");
        if (!r.models.length) { out.className = "small"; out.style.color = "var(--warn)"; out.textContent = "Connected, but no models are installed yet. In Ollama, run: ollama pull llama3.1:8b"; }
        else {
          if (!form.localModel.value || !r.models.includes(form.localModel.value)) form.localModel.value = r.models[0];
          out.style.color = "var(--good)";
          out.textContent = `Connected. ${r.models.length} model${r.models.length > 1 ? "s" : ""} found: ${r.models.slice(0, 6).join(", ")}${r.models.length > 6 ? "…" : ""}. Save settings to use it.`;
        }
      } catch (err) { out.style.color = "var(--bad)"; out.textContent = err.message; }
    }
    if (e.target.id === "resetBoards") { for (const k of ["greenhouse", "lever", "ashby"]) form[`${k}Boards`].value = (s.defaultBoards[k] || []).join("\n"); toast("Defaults filled in. Save to apply."); }
  });
  main.addEventListener("change", (e) => {
    if (e.target.name === "theme") { ls.set("theme", e.target.value); applyTheme(); }
    if (e.target.name === "aiProvider") $$("[data-prov]", main).forEach((el) => (el.hidden = el.dataset.prov !== e.target.value));
  });
});

// ================= Boot =================
function applyTheme() {
  const t = ls.get("theme", "system");
  if (t === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.dataset.theme = t;
}
const isDark = () => document.documentElement.dataset.theme === "dark" || (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);

async function boot() {
  applyTheme();
  $("#themeBtn").addEventListener("click", () => { ls.set("theme", isDark() ? "light" : "dark"); applyTheme(); });
  $("#menuBtn").addEventListener("click", () => {
    const open = !$("#sidebar").classList.contains("open");
    $("#sidebar").classList.toggle("open", open);
    $("#scrim").hidden = !open;
    $("#menuBtn").setAttribute("aria-expanded", String(open));
  });
  $("#scrim").addEventListener("click", closeMenu);
  $("#focusBtn").addEventListener("click", (e) => { e.stopPropagation(); setFocusMenu($("#focusMenu").hidden); });
  $("#focusMenu").addEventListener("click", (e) => {
    const it = e.target.closest(".menu-item");
    if (!it) return;
    setFocusMenu(false);
    if (it.dataset.focus) return it.dataset.focus === activeFocus().id ? undefined : switchFocus(it.dataset.focus);
    if ("focusAdd" in it.dataset) addRelatedFieldDialog();
    if ("focusEdit" in it.dataset) go("profile");
  });
  document.addEventListener("click", (e) => { if (!e.target.closest(".focus-wrap")) setFocusMenu(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { setFocusMenu(false); $("#focusBtn").focus(); } });
  try {
    await loadAll();
  } catch (e) {
    $("#main").innerHTML = errorHTML(e);
    return;
  }
  window.addEventListener("hashchange", () => { render(); $("#main").focus({ preventScroll: true }); window.scrollTo(0, 0); });
  render();
}
boot();
