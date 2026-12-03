// Resume hyperlinks: the address behind a clickable "LinkedIn" or "Portfolio" must count in the ATS check.
import test from "node:test";
import assert from "node:assert/strict";
import { Document, Packer, Paragraph, TextRun, ExternalHyperlink } from "docx";
import { parseUpload } from "../lib/files.js";
import { analyze } from "../lib/ats.js";

async function docxWithLinks() {
  const doc = new Document({ sections: [{ children: [
    new Paragraph({ children: [new TextRun("Jordan Example | jordan@example.com | 555 123 4567")] }),
    new Paragraph({ children: [new ExternalHyperlink({ link: "https://www.linkedin.com/in/jordan-example", children: [new TextRun("LinkedIn")] }), new TextRun("  "), new ExternalHyperlink({ link: "https://jordan.design/reel", children: [new TextRun("Portfolio")] })] }),
    new Paragraph("EXPERIENCE"), new Paragraph("Motion Designer | Acme | 2022 - Present"), new Paragraph("SKILLS"), new Paragraph("After Effects"),
  ] }] });
  return Buffer.from(await Packer.toBuffer(doc));
}

// A one-page PDF built by hand, with two clickable words (link annotations).
function pdfWithLinks() {
  const objs = [];
  const add = (s) => objs.push(s);
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  add("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [6 0 R 7 0 R] >>");
  const content = "BT /F1 12 Tf 72 700 Td (Jordan Example  jordan@example.com  555 123 4567) Tj ET BT /F1 12 Tf 72 680 Td (LinkedIn) Tj ET BT /F1 12 Tf 140 680 Td (Portfolio) Tj ET BT /F1 12 Tf 72 640 Td (EXPERIENCE) Tj ET BT /F1 12 Tf 72 620 Td (Motion Designer | Acme | 2022 - Present) Tj ET BT /F1 12 Tf 72 580 Td (SKILLS) Tj ET BT /F1 12 Tf 72 560 Td (After Effects) Tj ET";
  add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  add("<< /Type /Annot /Subtype /Link /Rect [72 676 120 692] /Border [0 0 0] /A << /S /URI /URI (https://www.linkedin.com/in/jordan-example) >> >>");
  add("<< /Type /Annot /Subtype /Link /Rect [140 676 195 692] /Border [0 0 0] /A << /S /URI /URI (https://jordan.design/reel) >> >>");
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

const upload = (name, buf) => parseUpload({ name, data: buf.toString("base64") });

for (const [name, make] of [["DOCX", docxWithLinks], ["PDF", async () => pdfWithLinks()]]) {
  test(`${name}: embedded LinkedIn and portfolio links are read and not reported as missing`, async () => {
    const r = await upload(name === "DOCX" ? "r.docx" : "r.pdf", await make());
    const urls = r.meta.links.map((l) => l.url);
    assert.ok(urls.includes("https://www.linkedin.com/in/jordan-example"));
    assert.ok(urls.includes("https://jordan.design/reel"));
    const rep = analyze({ resumeText: r.text, fileMeta: r.meta });
    assert.equal(rep.contact.linkedin, true);
    assert.equal(rep.contact.portfolio, true);
    assert.equal(rep.contact.linkedinHow, "hyperlink");
    assert.equal(rep.contact.portfolioHow, "hyperlink");
    assert.ok(!rep.issues.some((i) => i.severity === "high" && /portfolio/i.test(i.message)), "no 'missing portfolio' error");
    // It still suggests printing the address, as a low-priority tip.
    assert.ok(rep.issues.some((i) => i.severity === "low" && /hyperlink behind a word/.test(i.message)));
  });
}

test("a word like 'Portfolio' with no readable address is 'word only', not 'missing'", () => {
  const rep = analyze({ resumeText: "Jordan\njordan@example.com 555 123 4567\nLinkedIn | Portfolio\nEXPERIENCE\nSKILLS\nEDUCATION" });
  assert.equal(rep.contact.linkedinHow, "word");
  assert.equal(rep.contact.portfolioHow, "word");
  assert.ok(!rep.issues.some((i) => /No portfolio\/reel link detected/.test(i.message)));
});

test("visible addresses still count as plain text, and nothing at all is still missing", () => {
  const visible = analyze({ resumeText: "Jordan\njordan@example.com 555 123 4567\nlinkedin.com/in/jordan | jordan.design/reel" });
  assert.equal(visible.contact.linkedinHow, "text");
  assert.equal(visible.contact.portfolioHow, "text");
  const none = analyze({ resumeText: "Jordan\njordan@example.com 555 123 4567" });
  assert.equal(none.contact.linkedin, false);
  assert.equal(none.contact.portfolio, false);
});
