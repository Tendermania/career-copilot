import test from "node:test";
import assert from "node:assert/strict";
import { enforceFormat } from "../lib/formatlock.js";

const item = (organization, bullets, title = "Designer") => ({ title, organization, location: "", dates: "2025", bullets, details: "" });
const original = {
  contact: { name: "A B", headline: "", email: "a@b.co", phone: "", location: "", links: [] },
  format: { bulletChar: "•" },
  sections: [
    { heading: "WORK EXPERIENCE", kind: "experience", text: "", items: [item("One", ["Built logo animations for clients, raising traffic by 20%.", "Consulted on each animation."]), item("Two", ["Tested web apps and reported bugs."]), item("Three", ["Posted videos weekly."])] },
    { heading: "SKILLS", kind: "skills", text: "", items: [item("", [], "Rive"), item("", [], "Blender")] },
  ],
};

test("tailoring can reword bullets but not move, drop or invent anything", () => {
  const tailored = structuredClone(original);
  const exp = tailored.sections[0];
  exp.items = [exp.items[1], exp.items[0]]; // reordered, and "Three" dropped
  exp.items[1].bullets = ["Consulted on every animation with clients.", "Built reusable logo animations for clients, raising traffic by 20% [# videos/month]."];
  exp.items[0].bullets = ["Tested web applications and reported 40 bugs."];
  tailored.sections[1].items = [{ ...item("", ["Proficient in Rive"], "Rive") }];
  const { resume, report } = enforceFormat(original, tailored);
  assert.deepEqual(resume.sections[0].items.map((i) => i.organization), ["One", "Two", "Three"]);
  assert.deepEqual(resume.sections[0].items[0].bullets, [original.sections[0].items[0].bullets[0], "Consulted on every animation with clients."]);
  assert.deepEqual(resume.sections[0].items[1].bullets, original.sections[0].items[1].bullets);
  assert.deepEqual(resume.sections[1], original.sections[1]);
  assert.ok(report.restored.length >= 2);
});
