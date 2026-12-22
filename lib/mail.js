// Watches your own inbox for job alerts and replies to your applications, over IMAP.
// Read-only: it never changes, moves, flags or sends mail. Only job-related finds are kept, never whole messages.
import { simpleParser } from "mailparser";
import { read, write, remove } from "./store.js";
import { keyId } from "./services.js";

export const PRESETS = [
  { id: "gmail", label: "Gmail / Google Workspace", host: "imap.gmail.com", pass: "App Password", help: "https://myaccount.google.com/apppasswords", note: "Turn on 2-Step Verification, then create a 16-character App Password. Your normal password will not work." },
  { id: "outlook", label: "Outlook / Microsoft 365", host: "outlook.office365.com", pass: "App password", help: "", note: "Microsoft has turned off password sign-in for many accounts. If it keeps failing, forward your job emails to a Gmail address and connect that." },
  { id: "yahoo", label: "Yahoo Mail", host: "imap.mail.yahoo.com", pass: "App password", help: "https://login.yahoo.com/account/security", note: "Create an app password in Yahoo account security." },
  { id: "icloud", label: "iCloud Mail", host: "imap.mail.me.com", pass: "App-specific password", help: "https://appleid.apple.com", note: "Create an app-specific password and use your full iCloud address." },
  { id: "zoho", label: "Zoho Mail", host: "imap.zoho.com", pass: "Password or app password", help: "https://accounts.zoho.com/home#security/app_password", note: "Turn on IMAP in Zoho Mail settings first." },
  { id: "titan", label: "Titan Email", host: "imap.titan.email", pass: "Mailbox password", help: "", note: "Allow third-party app access in Titan's settings." },
  { id: "fastmail", label: "Fastmail", host: "imap.fastmail.com", pass: "App password", help: "", note: "Create an app password for IMAP in Privacy & Security." },
  { id: "other", label: "Other (type the server)", host: "", pass: "Password or app password", help: "", note: "Search your provider's help for “IMAP settings”. This app uses IMAP over SSL (port 993)." },
];

// ---------- Reading one message ----------

const SOURCES = [
  [/linkedin\.com/, "LinkedIn"], [/indeed\./, "Indeed"], [/glassdoor\./, "Glassdoor"], [/ziprecruiter\./, "ZipRecruiter"],
  [/wellfound\.|angel\.co/, "Wellfound"], [/builtin/, "Built In"], [/behance\./, "Behance"], [/dribbble\./, "Dribbble"],
  [/workingnotworking\./, "Working Not Working"], [/greenhouse/, "Greenhouse"], [/lever\.co/, "Lever"], [/ashbyhq/, "Ashby"],
  [/upwork\./, "Upwork"], [/monster\./, "Monster"], [/dice\.com/, "Dice"], [/google\./, "Google"],
];
const platformOf = (s) => (SOURCES.find(([re]) => re.test(s)) || [])[1] || "";

const JOB_LINK = /linkedin\.com\/(comm\/)?jobs\/view\/|indeed\.[a-z.]+\/(rc\/clk|viewjob|pagead\/clk|company\/[^?]+\/jobs)|glassdoor\.[a-z.]+\/(job-listing|partner\/jobListing)|ziprecruiter\.com\/(c\/[^?]+\/job|jobs|k)\/|greenhouse\.io\/[^/]+\/jobs\/\d|jobs\.lever\.co\/[^/]+\/[0-9a-f-]{8}|jobs\.ashbyhq\.com\/[^/]+\/[0-9a-f-]{8}|wellfound\.com\/(jobs|l)\/|behance\.net\/joblist\/|dribbble\.com\/jobs\/\d|builtin[a-z]*\.com\/job\/|workingnotworking\.com\/(projects|jobs)\/|upwork\.com\/jobs\/|\/(jobs?|careers?|openings?|positions?)\/[^?#]{6,}/i;
const GENERIC = /^(view|view job|view this job|apply|apply now|quick apply|easy apply|see (job|more|all).*|learn more|read more|save|unsubscribe|manage.*|help|settings|jobs?|here|open)$/i;
const ALERT_SENDER = /(job|career|talent|hiring|recruit|alert)[\w.-]*@|@[\w.-]*(linkedin|indeed|glassdoor|ziprecruiter|wellfound|builtin|behance|dribbble|workingnotworking|upwork|monster|dice|hired|otta|welcometothejungle|motionographer)/i;
const ALERT_SUBJECT = /\b(job|jobs|hiring|opening|openings|position|role|opportunit|career|gig|freelance)/i;

const decode = (s) => s.replace(/&nbsp;|&#160;|&zwnj;|&#8204;/gi, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&#x27;|&apos;/gi, "'").replace(/&middot;|&#183;/g, "·").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
const lines = (html) => decode(html.replace(/<br\s*\/?>|<\/(p|div|tr|td|h[1-6]|li|table)>/gi, "\n").replace(/<[^>]+>/g, " ")).split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);

/** The links of an HTML email, each with its own text lines and the lines that follow it. */
function htmlLinks(html) {
  const clean = String(html || "").replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
  const re = /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const found = [...clean.matchAll(re)];
  return found.map((m, i) => ({ url: decode(m[1]), text: lines(m[2]), after: lines(clean.slice(m.index + m[0].length, found[i + 1]?.index ?? m.index + m[0].length + 1500)).slice(0, 3) }));
}

/** Drop tracking parameters, keeping the ones that identify the posting. */
export function tidyUrl(raw) {
  try {
    const u = new URL(raw);
    const li = u.pathname.match(/\/jobs\/view\/(?:[^/]*-)?(\d+)/);
    if (/linkedin\.com$/.test(u.hostname) && li) return `https://www.linkedin.com/jobs/view/${li[1]}`;
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|trk|tracking|ref|refid|mid|eid|otp|lipi|midsig|trackingid|campaign|source|from)/i.test(k)) u.searchParams.delete(k);
    return u.href;
  } catch { return ""; }
}

/** Job postings listed in an alert or newsletter. */
export function findJobs({ html, text, from, subject }) {
  const alert = ALERT_SENDER.test(from || "") || ALERT_SUBJECT.test(subject || "");
  const jobs = new Map();
  let links = htmlLinks(html);
  if (!links.length) {
    const rows = String(text || "").split("\n").map((l) => l.trim());
    links = rows.flatMap((row, i) => (row.match(/https?:\/\/\S+/g) || []).map((url) => ({ url, text: [], before: rows.slice(Math.max(0, i - 4), i).filter((l) => l && !/https?:/.test(l)).slice(-3), after: [] })));
  }
  for (const l of links) {
    if (!/^https?:\/\//i.test(l.url) || !JOB_LINK.test(l.url) || !alert) continue;
    const url = tidyUrl(l.url);
    if (!url) continue;
    const own = l.text.filter((t) => !GENERIC.test(t));
    const rest = (own.length > 1 ? own.slice(1) : l.after).filter((t) => !GENERIC.test(t) && t.length < 90);
    const block = own.length ? [own[0], ...rest] : l.before || [];
    let [title, company = "", location = ""] = block;
    if (!title || title.length < 4 || title.length > 140 || GENERIC.test(title)) continue;
    const dot = company.split(/\s+[·•|]\s+|\s+-\s+/);
    if (dot.length > 1) [company, location] = dot;
    const job = { title, company: company.slice(0, 80), location: location.slice(0, 80), url, platform: platformOf(l.url) || platformOf(from || "") || "Company website" };
    const had = jobs.get(url);
    if (!had || (!had.company && job.company)) jobs.set(url, job);
  }
  return [...jobs.values()].slice(0, 30);
}

const UPDATE_KINDS = [
  ["offer", /pleased to (offer|extend)|offer letter|extend(ing)? (you )?an offer|job offer/i],
  ["rejected", /unfortunately|not (be )?(moving|move) forward|other (candidates|applicants)|not (been )?selected|decided (not to|to pursue)|position has been filled|will not be proceeding/i],
  ["interviewing", /\binterview\b|schedule (a|some) (call|time|chat)|your availability|phone screen|next (step|stage|round)|design (test|challenge)|take-home/i],
  ["applied", /thank(s| you) for (applying|your application)|we('ve| have)? received your application|application (was )?(sent|received|submitted)|indeed application/i],
];
const norm = (s) => String(s || "").toLowerCase().replace(/\b(inc|llc|ltd|co|corp|the|studios?|group)\b/g, "").replace(/[^a-z0-9]+/g, "");

/** A reply about an application: which company, and what it says happened. */
export function findUpdate({ from, fromName, subject, text }, companies = []) {
  const body = `${subject}\n${String(text || "").split(/\n(?:>|On .+wrote:|-----Original)/)[0].slice(0, 3000)}`;
  const kind = (UPDATE_KINDS.find(([, re]) => re.test(body)) || [])[0];
  if (!kind) return null;
  const sender = norm(`${fromName} ${String(from).split("@")[1] || ""}`);
  let company = companies.find((c) => norm(c).length > 2 && (sender.includes(norm(c)) || norm(subject).includes(norm(c)))) || "";
  const sent = subject.match(/application was sent to (.+)$/i) || subject.match(/(?:applying|application) (?:to|at|with) (.+?)(?:[!.]|$| for )/i);
  if (!company && sent) company = sent[1].trim().slice(0, 80);
  // Newsletters talk about interviews too: only count mail tied to a company or clearly about your application.
  if (!company || (!companies.includes(company) && kind !== "applied")) return null;
  const role = (subject.match(/^indeed application:\s*(.+)$/i) || body.match(/(?:application for|applying for|interest in) (?:the )?(.{4,70}?) (?:position|role|opening)/i) || [])[1] || "";
  return { kind, company, role: role.trim(), platform: platformOf(from), known: companies.includes(company) };
}

// ---------- The saved connection and what it found ----------

const CFG = "mail", BOX = "mailfinds";
export const mailConfig = () => read(CFG, null);
export const mailFinds = () => read(BOX, { jobs: [], updates: [] }) || { jobs: [], updates: [] };

export function publicMail() {
  const c = mailConfig();
  const account = c ? { preset: c.preset, host: c.host, port: c.port, user: c.user, auto: c.auto, lastCheck: c.lastCheck || null, lastError: c.lastError || "" } : null;
  const f = mailFinds();
  return { account, presets: PRESETS, jobs: f.jobs.filter((j) => !j.done), updates: f.updates.filter((u) => !u.done) };
}

export function saveAccount({ preset, host, port, user, pass, auto }) {
  const old = mailConfig() || {};
  const p = PRESETS.find((x) => x.id === preset) || PRESETS.at(-1);
  const h = String(host || p.host).trim().toLowerCase();
  const u = String(user || "").trim();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)) throw Object.assign(new Error("Enter your provider's IMAP server, like imap.yourprovider.com."), { status: 400 });
  if (!u) throw Object.assign(new Error("Enter your email address."), { status: 400 });
  const same = old.user === u && old.host === h;
  const secret = String(pass || "").trim() || (same ? old.pass : "");
  if (!secret) throw Object.assign(new Error("Enter the app password."), { status: 400 });
  write(CFG, { preset: p.id, host: h, port: Number(port) || 993, user: u, pass: p.id === "gmail" ? secret.replace(/\s+/g, "") : secret, auto: auto === undefined ? old.auto ?? 30 : Number(auto) || 0, lastUid: same ? old.lastUid || 0 : 0, lastCheck: same ? old.lastCheck : null, lastError: "" });
}

export function forgetAccount() {
  remove(CFG);
  remove(BOX);
}

export function markFind(id, done = true) {
  const f = mailFinds();
  for (const x of [...f.jobs, ...f.updates]) if (x.id === id) x.done = done;
  write(BOX, f);
}

let ClientClass = null; // tests swap this
export const _setMailClient = (c) => { ClientClass = c; };
async function client(cfg) {
  const Client = ClientClass || (await import("imapflow")).ImapFlow;
  const c = new Client({ host: cfg.host, port: cfg.port, secure: cfg.port === 993, auth: { user: cfg.user, pass: cfg.pass }, logger: false, socketTimeout: 60_000 });
  c.on?.("error", () => {});
  try {
    await c.connect();
  } catch (e) {
    const auth = e.authenticationFailed || /auth|credentials|login/i.test(`${e.responseText || ""} ${e.message}`);
    throw Object.assign(new Error(auth ? "The mail server refused that sign-in. Check the address and use an app password, not your normal one." : `Couldn't reach ${cfg.host}. Check the server name and your internet connection.`), { status: 400 });
  }
  return c;
}

let running = null;
/** Look at mail that arrived since last time (the past 3 weeks on the first run). */
export function checkMail() {
  running ||= doCheck().finally(() => { running = null; });
  return running;
}

async function doCheck() {
  const cfg = mailConfig();
  if (!cfg) throw Object.assign(new Error("Connect your email first."), { status: 400 });
  const companies = [...new Set((read("tracker", { items: [] })?.items || []).map((t) => t.company).filter(Boolean))];
  const found = mailFinds();
  const seen = new Set([...found.jobs, ...found.updates].map((x) => x.id));
  let added = 0, checked = 0, maxUid = cfg.lastUid || 0;
  try {
    const c = await client(cfg);
    const lock = await c.getMailboxLock("INBOX", { readOnly: true });
    try {
      let uids = await c.search(cfg.lastUid ? { uid: `${cfg.lastUid + 1}:*` } : { since: new Date(Date.now() - 21 * 86400000) }, { uid: true });
      uids = (uids || []).filter((u) => u > (cfg.lastUid || 0)).sort((a, b) => a - b).slice(-250);
      if (uids.length) for await (const msg of c.fetch(uids, { uid: true, source: true }, { uid: true })) {
        checked++;
        maxUid = Math.max(maxUid, msg.uid);
        try {
          const p = await simpleParser(msg.source, { skipImageLinks: true });
          const mail = { from: p.from?.value?.[0]?.address || "", fromName: p.from?.value?.[0]?.name || "", subject: p.subject || "", text: p.text || "", html: p.html || "" };
          const at = (p.date || new Date()).toISOString();
          const update = findUpdate(mail, companies);
          if (update) {
            const id = `u${keyId(`${update.company}|${update.kind}|${mail.subject}|${at}`)}`;
            if (!seen.has(id)) { seen.add(id); found.updates.unshift({ id, ...update, subject: mail.subject.slice(0, 200), from: mail.from, at }); added++; }
            continue;
          }
          for (const j of findJobs(mail)) {
            const id = `j${keyId(j.url)}`;
            if (!seen.has(id)) { seen.add(id); found.jobs.unshift({ id, ...j, subject: mail.subject.slice(0, 200), at }); added++; }
          }
        } catch { /* one unreadable message must not stop the rest */ }
      }
    } finally {
      lock.release();
      await c.logout().catch(() => {});
    }
  } catch (e) {
    write(CFG, { ...cfg, lastError: e.message });
    throw e;
  }
  write(BOX, { jobs: found.jobs.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 400), updates: found.updates.slice(0, 100) });
  write(CFG, { ...cfg, lastUid: maxUid, lastCheck: new Date().toISOString(), lastError: "" });
  return { checked, added };
}

/** While the app is open, look every so often. */
export function startMailWatch(log = console.log) {
  const timer = setInterval(async () => {
    const c = mailConfig();
    if (!c?.auto || Date.now() - Date.parse(c.lastCheck || 0) < c.auto * 60_000) return;
    try { const r = await checkMail(); if (r.added) log(`Email check: ${r.added} new job-related find${r.added === 1 ? "" : "s"}.`); } catch { /* shown on the Inbox page */ }
  }, 60_000);
  timer.unref?.();
}
