// LinkedIn tools built on public Apify actors: jobs, people, a company's employees, company pages, posts and
// profiles. Nothing logs in to LinkedIn. Every run costs the key owner's Apify credit, so results are cached.
import { runActor, ApifyError } from "./apify.js";
import { read, write, keysFor, settings } from "./store.js";
import { withKeys } from "./keypool.js";

const CACHE = "licache";
const CACHE_MS = 3 * 24 * 3600 * 1000;

const str = (v) => (v == null ? "" : typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const pick = (o, ...ks) => { for (const k of ks) { const v = k.split(".").reduce((a, p) => (a == null ? a : a[p]), o); if (v != null && v !== "") return v; } return undefined; };
const plain = (v) => str(v).replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ").trim();

export const liUrl = (s, kind) => {
  const m = String(s || "").match(/linkedin\.com\/(in|company)\/([^/?#\s]+)/i);
  if (!m || (kind && m[1].toLowerCase() !== kind)) return "";
  return `https://www.linkedin.com/${m[1].toLowerCase()}/${m[2]}`;
};

export function normPerson(it) {
  const cur = arr(it.currentPosition)[0] || arr(it.currentPositions)[0] || arr(it.positions)[0] || arr(it.experience)[0] || {};
  const name = str(pick(it, "fullName", "name")) || `${str(it.firstName)} ${str(it.lastName)}`.trim();
  const loc = pick(it, "location.linkedinText", "location.parsed.text", "location.name", "location", "geoLocationName");
  const url = liUrl(str(pick(it, "linkedinUrl", "url", "profileUrl"))) || (it.publicIdentifier ? `https://www.linkedin.com/in/${str(it.publicIdentifier)}` : "");
  if (!name && !url) return null;
  return {
    name, url,
    headline: str(pick(it, "headline", "occupation", "jobTitle")) || str(cur.position || cur.title),
    title: str(pick(cur, "position", "title", "role")),
    company: str(pick(it, "companyName", "currentCompany")) || str(pick(cur, "companyName", "company.name", "company")),
    location: typeof loc === "string" ? loc : str(pick(loc || {}, "linkedinText", "text", "name")),
    about: plain(pick(it, "about", "summary", "description")).slice(0, 1500),
    photo: str(pick(it, "photo", "profilePicture.url", "profilePicture", "pictureUrl")),
    experience: arr(pick(it, "experience", "experiences", "positions")).map((x) => ({ title: str(pick(x, "position", "title")), company: str(pick(x, "companyName", "company.name", "company")), period: str(pick(x, "duration", "period", "dateRange")) })).filter((x) => x.title || x.company).slice(0, 8),
    skills: arr(pick(it, "skills", "topSkills")).map((x) => (typeof x === "string" ? x : str(x.name))).filter(Boolean).slice(0, 25),
  };
}

export function normCompany(it) {
  const c = {
    name: str(pick(it, "name", "companyName")), url: liUrl(str(pick(it, "linkedinUrl", "url", "companyUrl"))),
    website: str(pick(it, "website", "websiteUrl")), tagline: str(pick(it, "tagline", "headline")),
    about: plain(pick(it, "description", "about", "overview")).slice(0, 2000), industry: str(pick(it, "industry", "industries.0.name", "industries.0")),
    size: str(pick(it, "employeeCountRange.start", "employeeCount", "companySize")), location: str(pick(it, "headquarter.city", "headquarters", "city")),
    followers: Number(pick(it, "followerCount", "followers")) || null, logo: str(pick(it, "logo", "logoUrl", "logo.url")),
  };
  return c.name || c.url ? c : null;
}

export function normPost(it) {
  const text = plain(pick(it, "content", "text", "commentary", "postText")).slice(0, 1500);
  if (!text) return null;
  return { text, url: str(pick(it, "linkedinUrl", "url", "postUrl")), author: str(pick(it, "author.name", "authorName")), at: str(pick(it, "postedAt.date", "postedAt", "date", "publishedAt")), likes: Number(pick(it, "engagement.likes", "likes", "numLikes")) || 0 };
}

export function normJob(it) {
  const title = str(pick(it, "title", "jobTitle", "position"));
  if (!title) return null;
  return {
    source: "LinkedIn", title, company: str(pick(it, "companyName", "company.name", "company")),
    location: str(pick(it, "location", "jobLocation")), url: str(pick(it, "link", "jobUrl", "url")),
    postedAt: str(pick(it, "postedAt", "publishedAt", "listedAt")), type: str(pick(it, "employmentType", "contractType")),
    salary: arr(pick(it, "salaryInfo", "salary")).map(str).filter(Boolean).join(" – "),
    description: plain(pick(it, "descriptionText", "description")).slice(0, 8000), logo: str(pick(it, "companyLogo", "company.logo")),
    applicants: str(pick(it, "applicantsCount", "applicants")),
  };
}

const list = (v) => String(v || "").split(/[,\n]+/).map((x) => x.trim()).filter(Boolean);
const need = (value, message) => { if (!value) throw new ApifyError(message, "INPUT", 400); return value; };

/** tool -> how to build the actor's input from the form, and how to read what comes back. */
export const TOOLS = {
  jobs: {
    actor: (s) => s.apifyJobActor || "curious_coder/linkedin-jobs-scraper", norm: normJob,
    input: ({ query, location, days, remote }, n) => {
      need(query, "What job title or keyword?");
      const q = new URLSearchParams({ keywords: query });
      if (location) q.set("location", location);
      if (days) q.set("f_TPR", `r${Number(days) * 86400}`);
      if (remote) q.set("f_WT", "2");
      return { urls: [`https://www.linkedin.com/jobs/search/?${q}`], count: n, scrapeCompany: false };
    },
  },
  people: {
    actor: () => "harvestapi/linkedin-profile-search", norm: normPerson,
    input: ({ query, titles, location }, n) => {
      need(query || titles, "Who are you looking for? Add keywords or a job title.");
      return { searchQuery: query || "", currentJobTitles: list(titles), locations: list(location), maxItems: n, profileScraperMode: "Short ($4 per 1k)" };
    },
  },
  employees: {
    actor: () => "harvestapi/linkedin-company-employees", norm: normPerson,
    input: ({ url, titles }, n) => ({ companies: [need(liUrl(url, "company"), "Paste the company's LinkedIn page link (linkedin.com/company/…).")], jobTitles: list(titles), maxItems: n, profileScraperMode: "Short ($4 per 1k)" }),
  },
  company: {
    actor: (s) => s.apifyCompanyActor || "harvestapi/linkedin-company", norm: normCompany,
    input: ({ url }) => { const u = need(liUrl(url, "company"), "Paste the company's LinkedIn page link (linkedin.com/company/…)."); return { companies: [u], urls: [u] }; },
  },
  posts: {
    actor: (s, { url }) => (/linkedin\.com\/in\//i.test(url) ? "harvestapi/linkedin-profile-posts" : "harvestapi/linkedin-company-posts"), norm: normPost,
    input: ({ url }, n) => { const u = need(liUrl(url), "Paste a LinkedIn profile or company link."); return { targetUrls: [u], maxPosts: n }; },
  },
  profile: {
    actor: () => "harvestapi/linkedin-profile-scraper", norm: normPerson,
    input: ({ url }) => ({ urls: [need(liUrl(url, "in"), "Paste a LinkedIn profile link (linkedin.com/in/…).")], profileScraperMode: "Profile details no email ($4 per 1k)" }),
  },
};

export async function runTool(tool, params = {}) {
  const T = TOOLS[tool];
  if (!T) throw new ApifyError("No such LinkedIn tool.", "INPUT", 400);
  const s = settings();
  const limit = Math.min(50, Math.max(1, Math.round(Number(params.limit)) || 20));
  const actor = T.actor(s, params);
  const input = T.input(params, limit);
  const sig = JSON.stringify([actor, input]);
  const cache = read(CACHE, {}) || {};
  const hit = cache[sig];
  if (!params.fresh && hit && Date.now() - hit.at < CACHE_MS) return { results: hit.results, cached: true, at: hit.at };
  const keys = keysFor(s, "apifyApiKey");
  if (!keys.length) throw new ApifyError("Add your Apify token under Settings → Connected APIs first.", "NO_APIFY_KEY", 400);
  const items = await withKeys("apifyApiKey", keys, (key) => runActor(actor, input, key));
  const results = items.map(T.norm).filter(Boolean).slice(0, limit);
  const at = Date.now();
  const fresh = Object.fromEntries(Object.entries({ ...cache, [sig]: { at, results } }).filter(([, v]) => at - v.at < CACHE_MS).slice(-40));
  write(CACHE, fresh);
  return { results, cached: false, at };
}
