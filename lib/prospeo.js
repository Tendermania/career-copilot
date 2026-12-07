// Finds real people at a company through Prospeo (prospeo.io) so you can contact someone in the hiring chain.
// Prospeo is a paid-credit service: a search costs credits, and so does revealing an email. The key is the user's own.
const BASE = "https://api.prospeo.io";

export class ProspeoError extends Error {
  constructor(message, code = "PROSPEO", status = 502) { super(message); this.code = code; this.status = status; }
}

async function call(path, body, key) {
  if (!key) throw new ProspeoError("Add your Prospeo API key in Settings first.", "NO_PROSPEO_KEY", 400);
  let r;
  try {
    r = await fetch(`${BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json", "X-KEY": key }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  } catch (e) {
    throw new ProspeoError(e.name === "TimeoutError" ? "Prospeo took too long to answer. Try again." : "Couldn't reach Prospeo. Check your internet connection.", "PROSPEO_OFFLINE");
  }
  let j = {};
  try { j = await r.json(); } catch { /* not json */ }
  const code = String(j.error_code || j.code || "");
  const detail = String(j.message || j.error_message || (typeof j.error === "string" ? j.error : "") || "").slice(0, 200);
  if (r.status === 401 || r.status === 403 || /INVALID_API_KEY|UNAUTHORI/i.test(code)) throw new ProspeoError("Prospeo didn't accept that API key. Check it in Settings.", "BAD_PROSPEO_KEY", 400);
  if (r.status === 429 || /RATE_LIMIT/i.test(code)) throw new ProspeoError("Prospeo says you're going too fast. Wait a minute and try again.", "PROSPEO_RATE", 429);
  if (/INSUFFICIENT_CREDITS/i.test(code) || r.status === 402) throw new ProspeoError("You're out of Prospeo credits. Top up on prospeo.io.", "PROSPEO_CREDITS", 402);
  if (/NO_RESULTS/i.test(code) || r.status === 404) return { results: [], none: true };
  if (!r.ok || j.error === true) throw new ProspeoError(`Prospeo: ${detail || code || `HTTP ${r.status}`}`, "PROSPEO", r.status >= 500 ? 502 : 400);
  return j;
}

const SENIOR = ["Founder/Owner", "C-Suite", "Vice President", "Head", "Director", "Manager", "Senior", "Entry", "Intern"];

/** Titles to try, by how close they sit to the job. Used when no AI is set up, or as the base the AI refines. */
export function fallbackTiers(job = {}) {
  const t = String(job.title || "").toLowerCase();
  const dept = /motion|design|animat|creative|video|brand|ux|ui|illustrat|3d/.test(t) ? "Design" : /engineer|develop|software|data|devops/.test(t) ? "Engineering" : /market|content|social|growth|seo/.test(t) ? "Marketing" : /product/.test(t) ? "Product" : /sales|account/.test(t) ? "Sales" : "";
  const lead = dept === "Design" ? ["Creative Director", "Art Director", "Design Manager", "Design Lead"] : dept ? [`${dept} Manager`, `${dept} Lead`, `Team Lead ${dept}`] : ["Hiring Manager", "Team Lead", "Manager"];
  const head = dept === "Design" ? ["Head of Design", "Director of Design", "VP of Design", "Chief Creative Officer"] : dept ? [`Head of ${dept}`, `Director of ${dept}`, `VP of ${dept}`] : ["Head of Operations", "Director", "Vice President"];
  return [
    { id: "manager", label: "Likely hiring manager", why: "The person this role most likely reports to.", titles: lead },
    { id: "head", label: "Department head", why: "Owns the budget for the team, and often signs off on hires.", titles: head },
    { id: "recruiter", label: "Recruiter / talent", why: "Runs the hiring process and can tell you where your application stands.", titles: ["Recruiter", "Talent Acquisition", "Talent Partner", "Technical Recruiter", "Head of Talent"] },
    { id: "founder", label: "Founder / leadership", why: "At small studios and startups, the founder often does the hiring.", titles: ["Founder", "Co-Founder", "CEO", "Owner", "Managing Director"] },
  ];
}

const clean = (x) => String(x || "").replace(/^https?:\/\/(www\.)?/i, "").replace(/\/.*$/, "").trim();

/** One search. Costs Prospeo credits (about one per call). Returns people without emails; reveal those one at a time. */
export async function findPeople({ company, website, titles = [], seniority = [] }, key) {
  const names = [String(company || "").trim()].filter(Boolean);
  if (!names.length && !website) throw new ProspeoError("Which company?", "NO_COMPANY", 400);
  const filters = { company: website ? { websites: { include: [clean(website)] } } : { names: { include: names } } };
  if (titles.length) filters.person_job_title = { include: titles.slice(0, 20) };
  const sen = seniority.filter((x) => SENIOR.includes(x));
  if (sen.length) filters.person_seniority = { include: sen };
  const j = await call("/search-person", { page: 1, filters }, key);
  const people = (j.results || []).slice(0, 25).map((r) => {
    const p = r.person || r;
    const co = r.company || p.company || {};
    return {
      id: p.person_id || p.id || "",
      name: p.full_name || [p.first_name, p.last_name].filter(Boolean).join(" ") || "",
      title: p.current_job_title || p.job_title || p.title || "",
      linkedin: p.linkedin_url || p.linkedin || "",
      company: co.name || String(company || ""),
      location: [p.location?.city, p.location?.state, p.location?.country].filter(Boolean).join(", "),
    };
  }).filter((p) => p.name || p.linkedin);
  return { people, none: !people.length };
}

/** Reveal one person's verified email. Costs a credit, and only when an email is found. */
export async function revealEmail(personId, key) {
  if (!personId) throw new ProspeoError("Missing person to look up.", "NO_PERSON", 400);
  const j = await call("/enrich-person", { only_verified_email: true, data: { person_id: personId } }, key);
  const r = (j.results || [])[0] || j;
  const p = r.person || j.person || r;
  const em = p.email;
  const email = typeof em === "string" ? em : em?.email || "";
  return { email, status: em?.status || (email ? "found" : "not found"), none: !email };
}
