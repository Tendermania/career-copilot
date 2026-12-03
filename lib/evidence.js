// Evidence-based skill matching. A job asking for "video editing" is met by a resume that lists
// Premiere Pro; a gap should only be called a gap after the resume has actually been searched.
import { SKILLS, norm, containsTerm, findSkills, findEvidence } from "./text.js";
import { segments } from "./fit.js";

// Tool or craft -> broader skills that listing it genuinely demonstrates.
export const IMPLIES = {
  "Premiere Pro": ["Video editing", "Adobe Creative Suite"],
  "Final Cut Pro": ["Video editing"],
  "DaVinci Resolve": ["Video editing", "Color grading"],
  "After Effects": ["Motion design", "Compositing", "Adobe Creative Suite"],
  "Photoshop": ["Image editing", "Adobe Creative Suite"],
  "Illustrator": ["Vector illustration", "Graphic design", "Adobe Creative Suite"],
  "InDesign": ["Graphic design", "Typography", "Adobe Creative Suite"],
  "Blender": ["3D animation", "3D modeling"],
  "Cinema 4D": ["3D animation", "3D modeling", "Motion design"],
  "Maya": ["3D animation", "3D modeling"],
  "3ds Max": ["3D modeling"],
  "Houdini": ["3D animation", "VFX"],
  "ZBrush": ["3D modeling"],
  "Nuke": ["Compositing", "VFX"],
  "Figma": ["UI/UX design", "Prototyping"],
  "Sketch": ["UI/UX design"],
  "Protopie": ["Prototyping", "UI animation", "Interactive design"],
  "Rive": ["UI animation", "Interactive design"],
  "Lottie": ["UI animation"],
  "Framer": ["UI/UX design", "Prototyping", "Web design"],
  "Spline": ["3D modeling", "Interactive design"],
  "Jitter": ["Motion design", "UI animation"],
  "Unity": ["Interactive design"],
  "Unreal Engine": ["3D animation", "Interactive design"],
  "Trapcode": ["Motion design"],
  "Element 3D": ["3D animation"],
  "Duik": ["Character animation"],
  "Kinetic typography": ["Motion design", "Typography"],
  "Logo animation": ["Motion design"],
  "UI animation": ["Motion design"],
  "Broadcast design": ["Motion design", "Graphic design"],
  "Brand design": ["Graphic design"],
};

const IMPLIED_BY = {};
for (const [tool, list] of Object.entries(IMPLIES)) for (const s of list) (IMPLIED_BY[s] ||= []).push(tool);

/** Skills plus everything they imply. */
export function expandSkills(list = []) {
  const out = new Set(list);
  for (const s of list) for (const x of IMPLIES[s] || []) out.add(x);
  return [...out];
}

const termsOf = (canon) => [canon, ...(SKILLS[canon] || [])];

/** The listed tool that stands in for `canon` in this (normalized) resume, if any. */
export function impliedBy(canon, resumeNorm) {
  return (IMPLIED_BY[canon] || []).find((tool) => termsOf(tool).some((t) => containsTerm(resumeNorm, t))) || null;
}

// The resume line (trimmed around the match) that proves a term, for showing to the person.
function snippet(resumeText, terms) {
  for (const raw of String(resumeText).split(/\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const n = norm(line);
    const hit = terms.find((t) => containsTerm(n, t));
    if (!hit) continue;
    if (line.length <= 150) return line;
    const i = line.toLowerCase().indexOf(String(hit).toLowerCase());
    const a = Math.max(0, (i < 0 ? 0 : i) - 60);
    return `${a ? "…" : ""}${line.slice(a, a + 150).trim()}…`;
  }
  return "";
}

/** How the resume covers one skill: direct (named), implied (a tool that means it) or missing. */
export function skillCoverage(canon, resumeText) {
  const rNorm = norm(resumeText);
  const direct = termsOf(canon).find((t) => containsTerm(rNorm, t));
  if (direct) return { status: "direct", via: direct, line: snippet(resumeText, termsOf(canon)) };
  const tool = impliedBy(canon, rNorm);
  if (tool) return { status: "implied", via: tool, line: snippet(resumeText, termsOf(tool)) };
  // Same words in another form or order on one line ("social media marketer" for "social media marketing").
  const close = findEvidence(resumeText, canon);
  if (close) return { status: "direct", via: canon, line: close.quote };
  return { status: "missing", via: "", line: "" };
}

const TIER_WEIGHT = { title: 1.4, required: 1, general: 0.7, preferred: 0.35 };

/** Checks every skill a posting asks for against the resume. */
export function buildEvidence({ resumeText = "", job = {} }) {
  const tiers = new Map();
  const note = (s, tier) => { if (!tiers.has(s) || TIER_WEIGHT[tier] > TIER_WEIGHT[tiers.get(s)]) tiers.set(s, tier); };
  const seg = segments(job.description || "");
  for (const s of findSkills(seg.general)) note(s, "general");
  for (const s of findSkills(seg.preferred)) note(s, "preferred");
  for (const s of findSkills(seg.required)) note(s, "required");
  for (const s of findSkills(job.title || "")) note(s, "title");
  const items = [...tiers].map(([skill, tier]) => ({ skill, tier, ...skillCoverage(skill, resumeText) }));
  const total = items.reduce((a, i) => a + TIER_WEIGHT[i.tier], 0);
  const got = items.reduce((a, i) => a + TIER_WEIGHT[i.tier] * (i.status === "direct" ? 1 : i.status === "implied" ? 0.8 : 0), 0);
  return { items, percent: total ? Math.round((got / total) * 100) : null };
}

/** Text for the prompt: what was found in the resume, and what was searched for and not found. */
export function evidenceForPrompt(ev) {
  if (!ev?.items?.length) return "";
  const lines = ev.items.map((i) => i.status === "direct" ? `- ${i.skill} (${i.tier}): FOUND. "${i.line}"` : i.status === "implied" ? `- ${i.skill} (${i.tier}): COVERED BY TOOL ${i.via}. "${i.line}"` : `- ${i.skill} (${i.tier}): NOT FOUND (searched: ${termsOf(i.skill).join(", ")})`);
  return `EVIDENCE CHECK (an exact search of the resume text, done before you read it; treat as ground truth)\nKeyword coverage: ${ev.percent}%\n${lines.join("\n")}`;
}

const sevScore = { dealbreaker: 8, major: 5, minor: 2 };

/**
 * Safety net after the AI answers: a "gap" the resume actually covers is removed or downgraded,
 * and the reason is recorded so the person can see what was checked.
 */
export function verifyEvaluation(data, resumeText, ev) {
  if (!data) return data;
  const out = { ...data, gaps: [], strengths: [...(data.strengths || [])] };
  const removed = [], downgraded = [];
  let bump = 0;
  for (const g of data.gaps || []) {
    const canons = findSkills(g.requirement || "");
    const cov = canons.map((c) => ({ canon: c, ...skillCoverage(c, resumeText) }));
    if (!cov.length) { out.gaps.push(g); continue; }
    const covered = cov.filter((c) => c.status !== "missing");
    if (covered.length === cov.length && cov.every((c) => c.status === "direct")) {
      removed.push({ requirement: g.requirement, evidence: covered.map((c) => `${c.canon}: "${c.line}"`).join(" · ") });
      bump += sevScore[g.severity] || 2;
      out.strengths.push({ point: `${g.requirement}: already on your resume`, evidence: covered.map((c) => c.line).filter(Boolean).join(" / ") });
    } else if (covered.length === cov.length) {
      const names = covered.map((c) => c.canon).join(", ");
      const tools = [...new Set(covered.map((c) => c.via))].join(", ");
      downgraded.push({ requirement: g.requirement, evidence: `${tools} is listed` });
      bump += Math.max(0, (sevScore[g.severity] || 2) - 2);
      out.gaps.push({ ...g, severity: "minor", status: "covered by your tools; name it explicitly", suggestion: `Your resume already lists ${tools}, which is how ${names} gets done. Spell out "${names}" in your Skills line or a bullet so a recruiter or ATS search finds the exact words.` });
    } else {
      const have = covered.map((c) => `${c.canon} (${c.via}${c.status === "implied" ? ", via tool" : ""})`).join(", ");
      out.gaps.push(covered.length ? { ...g, suggestion: `${g.suggestion} Already on your resume: ${have}.` } : g);
    }
  }
  const adj = Math.min(15, bump);
  if (typeof data.fitScore === "number" && adj) { out.verification_originalFit = data.fitScore; out.fitScore = Math.min(100, Math.round(data.fitScore + adj)); }
  out.verification = { coverage: ev?.percent ?? null, items: (ev?.items || []).map(({ skill, tier, status, via, line }) => ({ skill, tier, status, via, line })), removed, downgraded, scoreAdjustment: adj && typeof data.fitScore === "number" ? adj : 0 };
  return out;
}
