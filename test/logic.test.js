// Run with: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { findEvidence, titleEvidence, stem, findSkills } from "../lib/text.js";
import { analyze } from "../lib/ats.js";
import { parseConnections, companyKey, buildContext, scoreConnection, leadQuality, overview } from "../lib/network.js";

const RESUME = `Jordan Example
jordan@example.com | jordan.example.com

SKILLS
Social Media Marketing, Video Editing, After Effects, Canva

EXPERIENCE
Marketing Coordinator | Acme | Jan 2022 – Present
- Managed Instagram and TikTok accounts, growing followers 40%
- Ran paid campaigns across
Meta and Google

EDUCATION
BA Communications, State University, 2021`;

const JOB = { title: "Social Media Marketing Manager", description: "We need a social media marketing manager with social media marketing experience. You will run paid social campaigns, manage content calendars and report on analytics. Experience with Hootsuite and Python is a plus. Social media marketing strategy across Instagram and TikTok." };

test("stemmer makes word forms comparable", () => {
  assert.equal(stem("marketing"), stem("marketer"));
  assert.equal(stem("managed"), stem("management"));
  assert.equal(stem("animation"), stem("animator"));
});

test("evidence: exact, reworded, wrapped lines and true negatives", () => {
  assert.equal(findEvidence(RESUME, "social media marketing").match, "exact");
  assert.equal(findEvidence(RESUME, "Social media marketer").match, "close");
  assert.ok(findEvidence(RESUME, "3+ years of social media marketing experience"));
  assert.ok(findEvidence(RESUME, "campaigns on Meta"), "phrase split across two lines");
  assert.equal(findEvidence(RESUME, "Python"), null);
  assert.equal(findEvidence(RESUME, "Cinema 4D"), null);
});

test("job title evidence", () => {
  assert.equal(titleEvidence(RESUME, "Marketing Coordinator (Remote)").level, "full");
  assert.equal(titleEvidence(RESUME, "Senior Social Media Marketing Manager").level, "partial");
  assert.equal(titleEvidence(RESUME, "Motion Designer").level, null);
});

test("skills vocabulary knows social media marketing", () => {
  assert.ok(findSkills(RESUME).includes("Social media marketing"));
});

test("ATS check doesn't list social media marketing as missing", () => {
  const k = analyze({ resumeText: RESUME, jobText: JOB.description, jobTitle: JOB.title }).keyword;
  assert.ok(k.matched.includes("Social media marketing"));
  assert.ok(!k.missing.some((m) => /social media marketing$/i.test(m)));
  assert.ok(k.missing.includes("Python"));
});

const CSV = `Notes:
"When exporting your connection data, you may notice that some of the email addresses are missing."

First Name,Last Name,URL,Email Address,Company,Position,Connected On
Sam,Lee,https://www.linkedin.com/in/samlee,,"Duolingo, Inc.",Motion Design Lead,14 Nov 2025
Ana,Diaz,https://www.linkedin.com/in/ana,,Acme,Senior Recruiter,01 Jan 2020
Bo,Chen,https://www.linkedin.com/in/bo,,Globex,Accountant,02 Feb 2021
Sam,Lee,https://www.linkedin.com/in/samlee,,"Duolingo, Inc.",Motion Design Lead,14 Nov 2025
`;

test("LinkedIn export parses past the notes preamble, with quotes and duplicates", () => {
  const { items, skipped } = parseConnections(CSV);
  assert.equal(items.length, 3);
  assert.equal(skipped, 1);
  assert.equal(items[0].company, "Duolingo, Inc.");
  assert.equal(items[0].connectedOn, "2025-11-14");
  assert.throws(() => parseConnections("just,some\nrandom,csv"), /LinkedIn connections file/);
});

test("company names normalise", () => {
  assert.equal(companyKey("Duolingo, Inc."), companyKey("duolingo"));
  assert.equal(companyKey("The Acme Company LLC"), "acme");
});

const tracker = [{ id: "t1", company: "Duolingo", role: "Motion Designer", status: "applied" }];
const focus = { roles: ["Motion Designer"], keywords: ["After Effects"] };

test("LinkedIn export parses past the notes preamble, with quotes and duplicates", () => {
  const { items, skipped } = parseConnections(CSV);
  assert.equal(items.length, 3);
  assert.equal(skipped, 1);
  assert.equal(items[0].company, "Duolingo, Inc.");
  assert.equal(items[0].connectedOn, "2025-11-14");
  assert.throws(() => parseConnections("just,some\nrandom,csv"), /LinkedIn connections file/);
});

test("company names normalise", () => {
  assert.equal(companyKey("Duolingo, Inc."), companyKey("duolingo"));
  assert.equal(companyKey("The Acme Company LLC"), "acme");
});


test("connections rank by company, field and role", () => {
  const ctx = buildContext({ focus, tracker, targets: ["Acme"] });
  const [sam, ana, bo] = parseConnections(CSV).items.map((c) => scoreConnection(c, ctx));
  assert.equal(sam.tier, "strong");
  assert.equal(sam.roleType, "hiring manager");
  assert.ok(ana.tags.includes("recruiter") && ana.score > bo.score);
  assert.equal(bo.score, 0);
});

test("lead quality responds to relationship, company, status and rating", () => {
  const ctx = buildContext({ focus, tracker });
  const base = { name: "Sam Lee", title: "Motion Design Lead", company: "Duolingo", relationship: "Former colleague", status: "talking" };
  const warm = leadQuality(base, ctx);
  const cold = leadQuality({ ...base, relationship: "Cold (no link yet)", status: "new", company: "Globex" }, ctx);
  assert.equal(warm.tier, "High");
  assert.ok(cold.score < warm.score);
  assert.ok(leadQuality({ ...base, rating: "not" }, ctx).score <= 15);
  assert.match(warm.nextStep, /applied for Motion Designer/);
});

test("overview ties leads, connections and companies together", () => {
  const ov = overview({ focus, tracker, savedJobs: [], connections: parseConnections(CSV).items, leadsStore: { items: [{ id: "l1", name: "Sam Lee", company: "Duolingo Inc", title: "Motion Design Lead", relationship: "LinkedIn connection", status: "new" }], targets: ["Acme"] } });
  assert.equal(ov.suggestions.find((c) => c.name === "Sam Lee").isLead, true, "matched by name + company without a URL");
  const duo = ov.companies.find((c) => c.key === "duolingo");
  assert.equal(duo.leads.length, 1);
  assert.equal(duo.connectionCount, 0);
  assert.equal(ov.companies.find((c) => c.key === "acme").connectionCount, 1);
});

test("posting filler is not offered as keywords", async () => {
  const { topPhrases } = await import("../lib/text.js");
  const job = "We want a motion designer. Please note this is a freelance role. Please send your reel. You will meet the team. Our best work is motion design for brand campaigns. Brand campaigns and motion design are the core of what we do. Hook viewers fast. Please apply.";
  const got = topPhrases(job);
  for (const junk of ["want", "please", "please note", "note", "meet", "best", "hook", "you.", "you. please"]) assert.ok(!got.includes(junk), `${junk} should be filtered`);
  assert.ok(got.includes("brand campaigns"));
  assert.ok(got.some((p) => p.includes("motion design")));
});

import { referralCandidates, keepSourced, referralSearchLinks } from "../lib/network.js";

test("referral finder: connections at the company, field contacts elsewhere, search links", () => {
  const conns = parseConnections(CSV + "Zed,Moss,https://www.linkedin.com/in/zed,,Duolingo,Senior Motion Designer,01 Jun 2022\nIvy,Ng,https://www.linkedin.com/in/ivy,,Pixar,Motion Designer,01 Jun 2022\n").items;
  const focusX = { roles: ["Motion Designer"], keywords: ["After Effects"] };
  const ctx = buildContext({ focus: focusX, tracker });
  const out = referralCandidates({ company: "Duolingo, Inc.", ctx, connections: conns, leads: [{ id: "l1", name: "Zed Moss", company: "Duolingo", relationship: "LinkedIn connection", status: "new" }], focus: focusX });
  assert.deepEqual(out.atCompany.map((c) => c.name).sort(), ["Sam Lee", "Zed Moss"]);
  assert.equal(out.atCompany[0].name, "Sam Lee", "the design lead comes before a peer");
  assert.equal(out.atCompany.find((c) => c.name === "Zed Moss").isLead, true);
  assert.deepEqual(out.elsewhere.map((c) => c.name), ["Ivy Ng"]);
  assert.equal(out.leads.length, 1);
  assert.ok(out.links.some((l) => /linkedin\.com\/search\/results\/people/.test(l.url) && /Duolingo/.test(decodeURIComponent(l.url))));
  assert.equal(referralSearchLinks("Acme").length, 4);
});

test("people the AI found are kept only if their page was in the search results", () => {
  const sources = [{ url: "https://acme.com/team/" }, { url: "https://example.com/talk?utm=1" }];
  const people = [{ name: "A", url: "https://acme.com/team" }, { name: "B", url: "https://example.com/talk" }, { name: "C", url: "https://made-up.com/c" }, { name: "", url: "https://acme.com/team" }, { name: "D", url: "" }];
  assert.deepEqual(keepSourced(people, sources).map((p) => p.name), ["A", "B"]);
});

import { skillCoverage, verifyEvaluation, buildEvidence } from "../lib/evidence.js";

test("the shared evidence check also accepts reworded skills, so a false 'missing' is removed", () => {
  const resume = "Jordan\nSKILLS\nSocial media marketer, Canva\nEXPERIENCE\nMarketing Coordinator | Acme | 2022 - Present";
  assert.equal(skillCoverage("Social media marketing", resume).status, "direct");
  assert.equal(skillCoverage("Python", resume).status, "missing");
  const ev = buildEvidence({ resumeText: resume, job: { title: "Social Media Marketing Manager", description: "You will run social media marketing." } });
  const out = verifyEvaluation({ fitScore: 40, gaps: [{ requirement: "Social media marketing experience", severity: "dealbreaker", status: "missing", suggestion: "" }], strengths: [] }, resume, ev);
  assert.equal(out.gaps.length, 0, "the gap is dropped once the resume is searched");
  assert.ok(out.fitScore > 40);
});
