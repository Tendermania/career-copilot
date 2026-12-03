import test from "node:test";
import assert from "node:assert/strict";
import { liftEntryTitles, resolveContactLinks } from "../lib/layout.js";

test("a titleless 'Coursework in …' entry gets that phrase as its title; other detail lines stay put", () => {
  const d = liftEntryTitles({ sections: [{ items: [
    { title: "", details: "Coursework in Studio Art. GPA: 3.9. Relevant Courses: A, B" },
    { title: "", details: "Courses Taken: Design Kickstart, X" },
    { title: "Designer", details: "Coursework in nothing. x" },
  ] }] });
  const [a, b, c] = d.sections[0].items;
  assert.equal(a.title, "Coursework in Studio Art");
  assert.equal(a.details, "GPA: 3.9. Relevant Courses: A, B");
  assert.equal(b.title, "");
  assert.equal(c.details, "Coursework in nothing. x");
});

test("a hyperlink hidden behind the word 'LinkedIn' becomes a real address in the contact line", () => {
  const d = resolveContactLinks({ contact: { links: ["LinkedIn", "Portfolio"] }, sections: [] }, [
    { url: "https://www.linkedin.com/in/jack-r/", text: "LinkedIn" }, { url: "https://jack.framer.website/", text: "" },
  ]);
  assert.deepEqual(d.contact.links, ["linkedin.com/in/jack-r", "jack.framer.website"]);
  const e = resolveContactLinks({ contact: { links: [] }, sections: [] }, [{ url: "https://www.linkedin.com/in/jack-r/", text: "" }]);
  assert.deepEqual(e.contact.links, ["linkedin.com/in/jack-r"]);
});
