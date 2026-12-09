// Reads LinkedIn job posts and company pages through Apify (apify.com), since LinkedIn blocks direct reads.
// The key is the user's own and runs cost Apify credits. Which "actor" (scraper) does the work is configurable in
// Settings, because Apify's community actors come and go; the defaults below are only a starting point.
export const DEFAULT_JOB_ACTOR = "curious_coder~linkedin-jobs-scraper";
export const DEFAULT_COMPANY_ACTOR = "harvestapi~linkedin-company";

export class ApifyError extends Error {
  constructor(message, code = "APIFY", status = 502) { super(message); this.code = code; this.status = status; }
}

const actorPath = (id) => String(id || "").trim().replace(/^https?:\/\/(www\.)?apify\.com\//i, "").replace(/\/+$/, "").replace("/", "~");

/** Run an actor and wait for its results (Apify's run-sync endpoint; up to ~5 minutes). */
export async function runActor(actor, input, key) {
  if (!key) throw new ApifyError("Add your Apify API token in Settings first.", "NO_APIFY_KEY", 400);
  const id = actorPath(actor);
  if (!id) throw new ApifyError("Set an Apify actor in Settings.", "NO_ACTOR", 400);
  let r;
  try {
    r = await fetch(`https://api.apify.com/v2/acts/${encodeURIComponent(id)}/run-sync-get-dataset-items?timeout=120`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify(input), signal: AbortSignal.timeout(150000),
    });
  } catch (e) {
    throw new ApifyError(e.name === "TimeoutError" ? "Apify took too long. Try again, or try a smaller request." : "Couldn't reach Apify. Check your internet connection.", "APIFY_OFFLINE");
  }
  let j = null;
  try { j = await r.json(); } catch { /* not json */ }
  if (r.status === 401 || r.status === 403) throw new ApifyError("Apify didn't accept that token. Check it in Settings.", "BAD_APIFY_KEY", 400);
  if (r.status === 404) throw new ApifyError(`Apify has no actor called “${id}”. Check the actor name in Settings.`, "APIFY_ACTOR", 400);
  if (r.status === 402 || /not-enough-usage|limit/i.test(String(j?.error?.type || ""))) throw new ApifyError("Your Apify account is out of credit or at its limit.", "APIFY_CREDIT", 402);
  if (!r.ok) throw new ApifyError(`Apify: ${String(j?.error?.message || `HTTP ${r.status}`).slice(0, 200)}`, "APIFY", r.status >= 500 ? 502 : 400);
  return Array.isArray(j) ? j : [];
}

const pick = (o, ...keys) => { for (const k of keys) { const v = k.split(".").reduce((a, p) => (a == null ? a : a[p]), o); if (v != null && v !== "" && typeof v !== "object") return String(v).trim(); } return ""; };
const text = (v) => String(v || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

export const isLinkedIn = (u) => /(^|\/\/|\.)linkedin\.com\//i.test(String(u || ""));
export const isLinkedInCompany = (u) => /linkedin\.com\/(company|school|showcase)\//i.test(String(u || ""));

/** One job post. Returns the tracker fields plus the description. */
export async function linkedinJob(url, { key, actor }) {
  const items = await runActor(actor || DEFAULT_JOB_ACTOR, { urls: [url], startUrls: [{ url }], jobUrls: [url], count: 1, limit: 1, scrapeCompany: false }, key);
  const j = items[0];
  if (!j) throw new ApifyError("Apify couldn't read that LinkedIn posting (it may have closed). Try a screenshot instead.", "APIFY_EMPTY", 404);
  const loc = pick(j, "location", "jobLocation", "formattedLocation", "location.name");
  const work = pick(j, "workplaceType", "workType", "workplace", "remote");
  const type = pick(j, "employmentType", "contractType", "jobType", "type");
  const t = /full/i.test(type) ? "Full-time" : /part/i.test(type) ? "Part-time" : /contract/i.test(type) ? "Contract" : /intern/i.test(type) ? "Internship" : /temp/i.test(type) ? "Temporary" : /free/i.test(type) ? "Freelance" : "Unspecified";
  const posted = pick(j, "postedAt", "publishedAt", "postedTime", "listedAt", "postedDate");
  return {
    data: {
      company: pick(j, "companyName", "company", "company.name", "companyTitle", "hiringOrganization"),
      role: pick(j, "title", "jobTitle", "position", "name"),
      location: loc,
      workplace: /remote/i.test(work + loc) ? "Remote" : /hybrid/i.test(work) ? "Hybrid" : /on-?site/i.test(work) ? "On-site" : "Unspecified",
      type: t,
      salary: pick(j, "salary", "salaryInfo", "salaryRange", "compensation", "baseSalary"),
      status: "applied", appliedAt: "", source: "LinkedIn",
      notes: posted ? `Posted ${posted.slice(0, 10)}` : "",
    },
    description: text(j.descriptionText || j.descriptionHtml || j.description || j.jobDescription).slice(0, 12000),
    url: pick(j, "link", "url", "jobUrl", "applyUrl") || url,
  };
}

/** A company page, as text for the company research, plus a few fields. */
export async function linkedinCompany(url, { key, actor }) {
  const items = await runActor(actor || DEFAULT_COMPANY_ACTOR, { companies: [url], urls: [url], startUrls: [{ url }], company_urls: [url] }, key);
  const c = items[0];
  if (!c) throw new ApifyError("Apify couldn't read that LinkedIn company page.", "APIFY_EMPTY", 404);
  const arr = (v) => (Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : x?.name || x?.title || "")).filter(Boolean).join(", ") : String(v || ""));
  const f = {
    name: pick(c, "name", "companyName", "title"),
    tagline: pick(c, "tagline", "slogan", "headline"),
    about: text(c.description || c.about || c.overview),
    industry: arr(c.industries || c.industry),
    size: pick(c, "employeeCount", "staffCount", "companySize", "employeesCount", "employeeCountRange.start") ,
    website: pick(c, "website", "websiteUrl", "companyUrl"),
    location: pick(c, "headquarter", "headquarters", "headquarter.city", "location", "locations.0.city"),
    founded: pick(c, "foundedOn.year", "founded", "foundedYear"),
    specialties: arr(c.specialities || c.specialties),
    followers: pick(c, "followerCount", "followers"),
  };
  const lines = [f.name && `Company: ${f.name}`, f.tagline && `Tagline: ${f.tagline}`, f.industry && `Industry: ${f.industry}`, f.size && `Size: ${f.size} employees`, f.location && `HQ: ${f.location}`, f.founded && `Founded: ${f.founded}`, f.specialties && `Specialties: ${f.specialties}`, f.website && `Website: ${f.website}`, f.about && `About: ${f.about}`].filter(Boolean);
  return { fields: f, pages: [{ url, title: `${f.name || "LinkedIn"} (LinkedIn page, via Apify)`, chars: lines.join("\n").length }], text: `--- ${url} (LinkedIn company page, via Apify)\n${lines.join("\n").slice(0, 8000)}` };
}
