// Measures how a resume is actually laid out (page size, margins, fonts, which
// lines are bold, where dates sit, whether skills are an inline list...) so the
// preview and exports can reproduce it instead of guessing from flattened text.
//
// Pipeline: file -> lines (docxLines / pdfLines / textLines) -> analyzeLayout()
//           -> describeLayout() for the AI prompt, and reconcileLayout() to make
//           the AI's structured JSON agree with what was measured.

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DATE_ONE = `(?:(?:${MONTH}\\s+)?(?:19|20)\\d{2}|present|current|now|ongoing|\\d{1,2}/(?:19|20)?\\d{2})`;
const DATE_RANGE_SRC = `${DATE_ONE}(?:\\s*(?:-|–|—|to|until)\\s*${DATE_ONE})?`;
const DATE_ONLY = new RegExp(`^\\(?\\s*${DATE_RANGE_SRC}\\s*\\)?$`, "i");
const DATE_AT_END = new RegExp(`(?:^|[\\s|,·•–—-])\\(?(${DATE_RANGE_SRC})\\)?\\s*$`, "i");
const BULLET_GLYPH = /^\s*([•●▪■◦○◆◇▸►▶‣⁃·*]|[-–—])\s+/;
const KNOWN_HEADING = /^(professional\s+)?(summary|profile|objective|about( me)?|experience|work( history| experience)?|employment( history)?|education|skills?|technical skills|core (skills|competencies)|software|tools|projects?|selected work|awards?|honou?rs|certifications?|licenses?|clients?|publications?|volunteer(ing)?|languages?|interests?|references?|exhibitions?|achievements?|training|professional development|coursework)(\s*(&|and)\s*\w+)?$/i;
const SKILL_HEADING = /skill|software|tools|technolog|competenc|proficienc|expertise/i;

const median = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
const round1 = (n) => Math.round(n * 10) / 10;
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const FONT_ALIASES = [
  [/carlito|calibri/i, "Calibri"], [/arimo|liberation ?sans|helvetica|arial/i, "Arial"], [/tinos|liberation ?serif|times/i, "Times New Roman"],
  [/cambria|caladea/i, "Cambria"], [/georgia/i, "Georgia"], [/garamond/i, "Garamond"], [/verdana/i, "Verdana"], [/tahoma/i, "Tahoma"],
  [/segoe/i, "Segoe UI"], [/open ?sans/i, "Open Sans"], [/roboto/i, "Roboto"], [/lato/i, "Lato"], [/montserrat/i, "Montserrat"],
  [/inter\b/i, "Inter"], [/source ?sans/i, "Source Sans Pro"], [/helvetica ?neue/i, "Helvetica Neue"], [/palatino|book antiqua/i, "Palatino Linotype"],
];
export function cleanFontName(raw = "") {
  const n = String(raw).replace(/^[A-Z]{6}\+/, "").replace(/[-,](bold|regular|italic|medium|semibold|light|black|oblique|roman|book)+.*$/i, "").replace(/MT$|PS$/i, "").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  for (const [re, name] of FONT_ALIASES) if (re.test(raw) || re.test(n)) return name;
  return n || "";
}
const SERIF = /times|georgia|garamond|cambria|palatino|serif/i;
export function fontStack(name = "") {
  const n = name || "Calibri";
  const alt = { Calibri: "Carlito, Calibri", Arial: "Arimo, Arial, Helvetica", "Times New Roman": "Tinos, 'Times New Roman'", Cambria: "Caladea, Cambria" }[n] || `'${n}'`;
  return `${alt}, ${SERIF.test(n) ? "Georgia, serif" : "'Segoe UI', Arial, sans-serif"}`;
}

// ---------------------------------------------------------------- DOCX

const unesc = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const attr = (xml, tag, a) => xml.match(new RegExp(`<${tag}\\b[^>]*\\b${a}="([^"]*)"`))?.[1];
const onFlag = (xml, tag) => {
  const m = xml.match(new RegExp(`<${tag}\\b([^>]*?)/?>`));
  if (!m) return undefined;
  return !/w:val="(0|false|off|none)"/.test(m[1]);
};

function bulletGlyph(raw = "") {
  if (!raw) return "•";
  const c = raw.trim();
  if (/^[-]$/.test(c)) return { "": "•", "": "▪", "": "➢", "": "❖", "": "✓" }[c] || "•";
  if (c === "o") return "○";
  return c.slice(0, 2);
}

/** @param {Record<string,string>} xml raw strings: document, styles, numbering */
export function docxLines({ document = "", styles = "", numbering = "" }) {
  const styleMap = {};
  for (const m of styles.matchAll(/<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
    const rpr = m[2].match(/<w:rPr>([\s\S]*?)<\/w:rPr>/)?.[1] || "";
    const ppr = m[2].match(/<w:pPr>([\s\S]*?)<\/w:pPr>/)?.[1] || "";
    styleMap[m[1]] = { based: attr(m[2], "w:basedOn", "w:val"), bold: onFlag(rpr, "w:b"), caps: onFlag(rpr, "w:caps"), sz: Number(attr(rpr, "w:sz", "w:val")) || undefined, jc: attr(ppr, "w:jc", "w:val"), border: /<w:pBdr>[\s\S]*?<w:bottom\b/.test(ppr), font: attr(rpr, "w:rFonts", "w:ascii") };
  }
  const dd = styles.match(/<w:docDefaults>([\s\S]*?)<\/w:docDefaults>/)?.[1] || "";
  const defSize = (Number(attr(dd, "w:sz", "w:val")) || 22) / 2;
  const defFont = attr(dd, "w:rFonts", "w:ascii") || (attr(dd, "w:rFonts", "w:asciiTheme") ? "" : "") || "";
  const normalStyle = styleMap.Normal || {};
  const resolve = (id, key) => {
    for (let s = styleMap[id], n = 0; s && n < 6; s = styleMap[s.based], n++) if (s[key] !== undefined) return s[key];
    return normalStyle[key];
  };
  // bullet glyph per numId
  const absGlyph = {};
  for (const m of numbering.matchAll(/<w:abstractNum\b[^>]*w:abstractNumId="(\d+)"[^>]*>([\s\S]*?)<\/w:abstractNum>/g)) {
    const lvl0 = m[2].match(/<w:lvl\b[^>]*w:ilvl="0"[^>]*>([\s\S]*?)<\/w:lvl>/)?.[1] || "";
    absGlyph[m[1]] = { fmt: attr(lvl0, "w:numFmt", "w:val"), text: attr(lvl0, "w:lvlText", "w:val") };
  }
  const numGlyph = {};
  for (const m of numbering.matchAll(/<w:num\b[^>]*w:numId="(\d+)"[^>]*>([\s\S]*?)<\/w:num>/g)) numGlyph[m[1]] = absGlyph[attr(m[2], "w:abstractNumId", "w:val")];

  const lines = [];
  for (const pm of document.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)) {
    const body = pm[1] || "";
    const ppr = body.match(/<w:pPr>([\s\S]*?)<\/w:pPr>/)?.[1] || "";
    const pStyle = attr(ppr, "w:pStyle", "w:val");
    const pRpr = ppr.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/)?.[1] || "";
    const segs = [];
    let hasTab = false, size = 0, sizeChars = 0;
    for (const rm of body.matchAll(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g)) {
      const r = rm[1];
      const rpr = r.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/)?.[1] || "";
      const rStyle = attr(rpr, "w:rStyle", "w:val");
      const bold = onFlag(rpr, "w:b") ?? (rStyle ? resolve(rStyle, "bold") : undefined) ?? onFlag(pRpr, "w:b") ?? resolve(pStyle, "bold") ?? false;
      const italic = onFlag(rpr, "w:i") ?? false;
      const caps = onFlag(rpr, "w:caps") ?? onFlag(pRpr, "w:caps") ?? resolve(pStyle, "caps") ?? false;
      const sz = (Number(attr(rpr, "w:sz", "w:val")) || Number(attr(pRpr, "w:sz", "w:val")) || resolve(pStyle, "sz") || 0) / 2 || defSize;
      const font = attr(rpr, "w:rFonts", "w:ascii") || attr(pRpr, "w:rFonts", "w:ascii") || resolve(pStyle, "font");
      let t = "";
      for (const tm of r.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>|<w:noBreakHyphen\s*\/>/g)) {
        if (tm[0].startsWith("<w:tab")) { t += "\t"; hasTab = true; } else if (tm[0].startsWith("<w:br")) t += "\n"; else if (tm[0].startsWith("<w:noBreak")) t += "-"; else t += unesc(tm[1] || "");
      }
      if (!t) continue;
      const vis = t.replace(/\s/g, "").length;
      size += sz * vis; sizeChars += vis;
      segs.push({ t, bold: !!bold, italic: !!italic, caps: !!caps, font });
    }
    const text = segs.map((s) => s.t).join("");
    hasTab ||= text.includes("\t");
    if (!text.trim()) { lines.push({ blank: true, before: Number(attr(ppr, "w:spacing", "w:before")) / 20 || 0, after: Number(attr(ppr, "w:spacing", "w:after")) / 20 || 0 }); continue; }
    const numId = attr(ppr, "w:numId", "w:val");
    const num = numId && numId !== "0" ? numGlyph[numId] : null;
    const jc = attr(ppr, "w:jc", "w:val") || resolve(pStyle, "jc");
    const spacingLine = Number(attr(ppr, "w:spacing", "w:line")) || 0;
    const parts = text.split("\t");
    const before = Number(attr(ppr, "w:spacing", "w:before")) / 20 || 0;
    const after = Number(attr(ppr, "w:spacing", "w:after")) / 20 || 0;
    lines.push({
      text: segs.map((s) => s.t.replace(/\t+/g, "   ")).join("").replace(/\n/g, " ").trim(),
      segs: segs.map((s) => ({ ...s, t: s.t.replace(/\t+/g, "\t") })),
      size: sizeChars ? round1(size / sizeChars) : defSize,
      align: jc === "center" ? "center" : jc === "right" || jc === "end" ? "right" : "left",
      bullet: num ? (num.fmt === "bullet" || !num.fmt ? "glyph" : "number") : BULLET_GLYPH.test(text) ? "glyph" : "",
      glyph: num ? (num.fmt === "bullet" ? bulletGlyph(num.text) : "") : BULLET_GLYPH.exec(text)?.[1] || "",
      rule: /<w:pBdr>[\s\S]*?<w:bottom\b/.test(ppr) || !!resolve(pStyle, "border"),
      right: hasTab && parts.length > 1 ? parts.slice(1).join(" ").trim() : "",
      leftText: hasTab && parts.length > 1 ? parts[0].trim() : "",
      indent: Number(attr(ppr, "w:ind", "w:left")) / 20 || 0,
      before, after, lineMult: spacingLine && /w:lineRule="auto"|^(?!.*lineRule)/.test(ppr) ? spacingLine / 240 : 0,
      font: segs.find((s) => s.font)?.font || resolve(pStyle, "font") || defFont,
    });
  }
  const sect = [...document.matchAll(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/g)].pop()?.[0] || "";
  const pg = (a) => Number(attr(sect, "w:pgMar", a));
  const w = Number(attr(sect, "w:pgSz", "w:w")), h = Number(attr(sect, "w:pgSz", "w:h"));
  const page = {
    widthPt: w ? w / 20 : 612, heightPt: h ? h / 20 : 792,
    margins: { top: pg("w:top") ? pg("w:top") / 20 : 72, right: pg("w:right") ? pg("w:right") / 20 : 72, bottom: pg("w:bottom") ? pg("w:bottom") / 20 : 72, left: pg("w:left") ? pg("w:left") / 20 : 72 },
  };
  return { source: "docx", lines, page, defSize, defFont: defFont || lines.find((l) => l.font)?.font || "Calibri" };
}

// ---------------------------------------------------------------- PDF

/**
 * Is a run on this row? Besides an (almost) equal baseline, a date set to the right of a title often sits a few
 * points higher or lower (flex layouts, text boxes, mixed sizes), so a run that overlaps nothing on the row may
 * be further off. Without this the date becomes its own line and the title looks like a section heading.
 */
export function sameRow(row, y, x, w, size) {
  const dy = Math.abs(row.y - y);
  if (dy < Math.max(2, size * 0.3)) return true;
  if (dy > size * 0.75) return false;
  const runs = row.runs.filter((q) => String(q.str).trim());
  return !!runs.length && runs.every((q) => x >= q.x + (q.w ?? q.width) + size * 2 || q.x >= x + w + size * 2);
}

const BOLD_FONT = /bold|black|heavy|semibold|demi|extrabold/i;
const ITALIC_FONT = /italic|oblique/i;

/** @param pdf a pdf.js document proxy opened with fontExtraProperties: true */
export async function pdfLines(pdf) {
  const lines = [];
  let pageBox = [0, 0, 612, 792];
  const fontNames = {};
  let ruleCount = 0;
  const OPS = await import("unpdf/pdfjs").then((m) => m.OPS).catch(() => null);
  for (let p = 1; p <= Math.min(pdf.numPages, 6); p++) {
    const page = await pdf.getPage(p);
    if (p === 1) pageBox = page.view;
    const tc = await page.getTextContent();
    try {
      const ol = await page.getOperatorList();
      // Thin, wide filled/stroked paths are the lines drawn under section headings.
      if (OPS) ol.fnArray.forEach((f, i) => {
        if (f !== OPS.constructPath) return;
        const bb = ol.argsArray[i]?.[2];
        if (bb && bb[1] != null && bb[3] - bb[1] <= 3 && bb[2] - bb[0] >= 150) ruleCount++;
      });
    } catch { /* fonts and rules are best-effort */ }
    const info = (name) => {
      if (fontNames[name] !== undefined) return fontNames[name];
      let real = "";
      try { real = page.commonObjs.get(name)?.name || ""; } catch { /* not loaded */ }
      return (fontNames[name] = real);
    };
    const runs = [];
    for (const it of tc.items) {
      if (!it.str) continue;
      const size = Math.hypot(it.transform[2], it.transform[3]) || it.height;
      const real = info(it.fontName);
      runs.push({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, size, bold: BOLD_FONT.test(real), italic: ITALIC_FONT.test(real), font: real });
    }
    const rows = [];
    for (const r of runs) {
      let row = rows.find((q) => sameRow(q, r.y, r.x, r.w, r.size));
      if (!row) rows.push((row = { y: r.y, runs: [] }));
      row.runs.push(r);
    }
    rows.sort((a, b) => b.y - a.y);
    for (const row of rows) {
      row.runs.sort((a, b) => a.x - b.x);
      let text = "", end = null;
      const segs = [];
      let right = "", leftText = "", splitAt = -1;
      for (const r of row.runs) {
        if (end != null) {
          const gap = r.x - end;
          if (gap > r.size * 2.2 && end > 0) { if (splitAt < 0) splitAt = text.length; text += "\t"; }
          else if (gap > r.size * 0.12 && !text.endsWith(" ") && !r.str.startsWith(" ")) { text += " "; segs.push({ t: " ", bold: segs.at(-1)?.bold }); }
        }
        text += r.str;
        segs.push({ t: r.str, bold: r.bold, italic: r.italic, size: round1(r.size) });
        end = r.x + r.w;
      }
      if (splitAt >= 0) { leftText = text.slice(0, splitAt).trim(); right = text.slice(splitAt).replace(/\t+/g, " ").trim(); }
      const clean = text.replace(/\t+/g, "   ").trim();
      if (!clean) continue;
      const first = row.runs[0], last = row.runs.at(-1);
      const size = median(row.runs.map((r) => r.size));
      lines.push({
        text: clean, segs, size: round1(size), page: p, y: row.y, x: first.x, xr: last.x + last.w,
        font: row.runs.find((r) => r.font)?.font || "", right, leftText,
        bullet: BULLET_GLYPH.test(clean) ? "glyph" : "", glyph: BULLET_GLYPH.exec(clean)?.[1] || "",
        rule: false,
      });
    }
  }
  const [x0, y0, x1, y1] = pageBox;
  const pageW = x1 - x0, pageH = y1 - y0;
  const left = Math.min(...lines.map((l) => l.x));
  const rightEdge = Math.max(...lines.map((l) => l.xr));
  const margins = { left: round1(left - x0), right: round1(x1 - rightEdge), top: 0, bottom: 0 };
  // Vertical margins: top of page-1 text and bottom-most text.
  const p1 = lines.filter((l) => l.page === 1);
  if (p1.length) margins.top = round1(y1 - Math.max(...p1.map((l) => l.y + l.size * 0.8)));
  // The bottom margin can't be measured from short content; assume it mirrors the top.
  margins.bottom = margins.top;
  const page = { widthPt: pageW, heightPt: pageH, margins };
  // alignment + paragraph spacing from geometry
  const center = (left + rightEdge) / 2;
  const pitches = [];
  lines.forEach((l, i) => {
    const prev = lines[i - 1];
    l.align = Math.abs((l.x + l.xr) / 2 - center) < 6 && l.x - left > 18 && !l.right ? "center" : "left";
    l.indent = round1(l.x - left);
    if (prev && prev.page === l.page) { l.gapAbove = round1(prev.y - l.y); if (l.gapAbove < l.size * 1.9) pitches.push(l.gapAbove / l.size); }
  });
  const lineMult = median(pitches) || 1.2;
  // Hanging-indent text with no bullet glyph (the bullet is drawn as a shape) is an implied bullet;
  // when the line above ran to the right margin, the indented line is just its wrapped tail.
  const merged = [];
  for (const l of lines) {
    const prev = merged.at(-1);
    if (!l.bullet && l.indent >= 12 && !l.right && l.align === "left") {
      const prevRan = prev && prev.page === l.page && prev.xr > rightEdge - pageW * 0.07 && (prev.bullet || prev.implied) && l.indent >= prev.indent - 1;
      if (prevRan) { prev.text += ` ${l.text}`; prev.segs.push({ t: ` ${l.text}`, bold: false }); prev.xr = l.xr; continue; }
      l.bullet = "glyph"; l.implied = true; l.glyph = "";
    }
    merged.push(l);
  }
  const sizes = merged.map((l) => l.size);
  return { source: "pdf", ruleCount, lines: merged, page, defSize: median(sizes), defFont: merged.find((l) => l.font)?.font || "", lineMult, pitch: lineMult };
}

// ---------------------------------------------------------------- plain text

export function textLines(text = "") {
  const lines = [];
  for (const raw of String(text).split(/\n/)) {
    if (!raw.trim()) { lines.push({ blank: true }); continue; }
    const t = raw.trim();
    const gapSplit = t.split(/\s{3,}/);
    lines.push({
      text: gapSplit.join("   "), segs: [{ t: gapSplit.join("   "), bold: false }], size: 0, align: "left",
      bullet: BULLET_GLYPH.test(raw) ? "glyph" : "", glyph: BULLET_GLYPH.exec(raw)?.[1] || "", rule: false,
      right: gapSplit.length > 1 && DATE_ONLY.test(gapSplit.at(-1)) ? gapSplit.at(-1) : "", leftText: gapSplit.length > 1 && DATE_ONLY.test(gapSplit.at(-1)) ? gapSplit.slice(0, -1).join("   ") : "",
      indent: raw.match(/^\s*/)[0].length,
    });
  }
  return { source: "text", lines, page: null, defSize: 0, defFont: "" };
}

// ---------------------------------------------------------------- analysis

const stripBullet = (t) => t.replace(BULLET_GLYPH, "").trim();
const boldShare = (l) => {
  const all = (l.segs || []).filter((s) => s.t.trim());
  const tot = all.reduce((n, s) => n + s.t.length, 0);
  return tot ? all.filter((s) => s.bold).reduce((n, s) => n + s.t.length, 0) / tot : 0;
};
const boldPrefix = (l) => {
  let out = "";
  for (const s of l.segs || []) { if (!s.t.trim() && out) { out += s.t; continue; } if (!s.bold) break; out += s.t; }
  return out.trim();
};

function splitDates(l) {
  // Returns {head, dates, placement}
  if (l.right && DATE_ONLY.test(l.right)) return { head: l.leftText, dates: l.right, placement: "right" };
  if (DATE_ONLY.test(l.text)) return { head: "", dates: l.text, placement: "own" };
  const m = l.text.match(DATE_AT_END);
  if (m && m.index > 0) return { head: l.text.slice(0, m.index).replace(/[\s|,·•–—-]+$/, "").trim(), dates: m[1], placement: "inline" };
  return { head: l.text, dates: "", placement: "" };
}

function detectSeparator(texts) {
  const cands = [[" | ", /\s\|\s/g], [" • ", /\s[•●▪·]\s/g], [" / ", /\s\/\s/g], [" – ", /\s[–—]\s/g], [" - ", /\s-\s/g]];
  let best = null;
  for (const [s, re] of cands) {
    const n = texts.reduce((c, t) => c + (t.match(re) || []).length, 0);
    if (n && (!best || n > best.n)) best = { sep: s, n };
  }
  return best;
}

export function analyzeLayout(raw) {
  const L = raw.lines;
  const content = L.filter((l) => !l.blank);
  const base = raw.defSize ? median(content.filter((l) => !l.bullet).map((l) => l.size).filter(Boolean)) || raw.defSize : 0;
  const hasStyle = raw.source !== "text";

  // ---- headings
  const isShort = (l) => l.text.length <= 45 && l.text.split(/\s+/).length <= 6 && !l.bullet && !l.right && !/[.:;]$/.test(l.text) && !/\d{4}/.test(l.text);
  const looksCaps = (t) => /[A-Z]/.test(t) && t === t.toUpperCase();
  const strong = (l) => hasStyle && (boldShare(l) > 0.9 || l.segs?.every((s) => s.caps) || looksCaps(l.text) || (base && l.size > base + 0.6));
  let cands = content.filter((l) => isShort(l) && (KNOWN_HEADING.test(l.text.replace(/[:]/g, "").trim()) || (hasStyle && l.rule) || (hasStyle && looksCaps(l.text) && boldShare(l) > 0.9)));
  if (!hasStyle) cands = content.filter((l) => isShort(l) && (KNOWN_HEADING.test(l.text.replace(/:$/, "")) || looksCaps(l.text)));
  // Keep only candidates that share the typical heading signature (when we have styling).
  if (hasStyle && cands.length > 2) {
    const sigOf = (l) => `${boldShare(l) > 0.9 ? "b" : "r"}${looksCaps(l.text) ? "U" : "m"}${l.rule ? "_" : ""}${base && l.size > base + 0.6 ? "L" : "n"}`;
    const counts = {};
    cands.forEach((l) => (counts[sigOf(l)] = (counts[sigOf(l)] || 0) + 1));
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
    // When the headings are ALL CAPS, a mixed-case "Professional Development" is an entry title, not a section.
    const capsStyle = top[1] === "U";
    cands = cands.filter((l) => sigOf(l) === top || (KNOWN_HEADING.test(l.text.replace(/:$/, "")) && (!capsStyle || looksCaps(l.text) || l.rule)));
  }
  // Content before the first heading is the contact block, unless the name itself matched a heading.
  const headSet = new Set(cands);
  const sections = [];
  let cur = null;
  const header = [];
  for (const l of L) {
    if (headSet.has(l)) { cur = { heading: l.text.replace(/:$/, "").trim(), headingLine: l, lines: [] }; sections.push(cur); continue; }
    if (cur) cur.lines.push(l); else header.push(l);
  }

  const headingLines = sections.map((s) => s.headingLine);
  const heading = headingLines.length
    ? {
      bold: headingLines.filter((l) => boldShare(l) > 0.9).length >= headingLines.length / 2,
      caps: headingLines.filter((l) => looksCaps(l.text) || l.segs?.some((s) => s.caps)).length >= headingLines.length / 2,
      rule: raw.source === "pdf" ? (raw.ruleCount || 0) >= Math.max(1, headingLines.length * 0.5) : headingLines.filter((l) => l.rule).length >= headingLines.length / 2,
      sizePt: base ? round1(median(headingLines.map((l) => l.size))) : 0,
      align: headingLines.filter((l) => l.align === "center").length > headingLines.length / 2 ? "center" : "left",
    }
    : null;

  // ---- header block (name / headline / contact)
  const hl = header.filter((l) => !l.blank);
  const nameLine = hl.length ? hl.reduce((a, b) => ((b.size || 0) > (a.size || 0) ? b : a), hl[0]) : null;
  const head = nameLine ? {
    name: nameLine.text, nameSizePt: nameLine.size || 0, align: nameLine.align, bold: boldShare(nameLine) > 0.6,
    contactSizePt: round1(median(hl.filter((l) => l !== nameLine).map((l) => l.size).filter(Boolean))) || 0,
    contactLines: hl.filter((l) => l !== nameLine).map((l) => l.text),
  } : null;

  // ---- sections
  const outSections = sections.map((s) => analyzeSection(s, { hasStyle }));

  // ---- spacing (pt)
  const spacing = {};
  if (raw.source === "docx") {
    spacing.lineHeight = round1(median(content.map((l) => l.lineMult).filter(Boolean)) || 1.08);
    spacing.sectionBefore = round1(median(headingLines.map((l) => l.before).filter((x) => x >= 0)) || 8);
    spacing.headingAfter = round1(median(headingLines.map((l) => l.after)) || 3);
  } else if (raw.source === "pdf") {
    spacing.lineHeight = round1(raw.lineMult || 1.2);
    const pitch = (raw.lineMult || 1.2) * (base || 10.5);
    const hg = headingLines.map((l) => l.gapAbove).filter(Boolean);
    spacing.sectionBefore = hg.length ? round1(Math.max(2, median(hg) - pitch)) : 8;
  }

  // Page facts + how long the document is.
  const page = raw.page ? {
    size: Math.abs(raw.page.widthPt - 595) < 8 ? "A4" : Math.abs(raw.page.widthPt - 612) < 8 ? "Letter" : "Custom",
    widthPt: round1(raw.page.widthPt), heightPt: round1(raw.page.heightPt),
    margins: Object.fromEntries(Object.entries(raw.page.margins).map(([k, v]) => [k, round1(Math.max(18, v))])),
  } : null;
  const fontName = cleanFontName(raw.defFont) || cleanFontName(content.find((l) => l.font)?.font) || "";

  return {
    source: raw.source,
    pages: raw.source === "pdf" ? Math.max(1, ...content.map((l) => l.page || 1)) : 0,
    page, font: fontName, fontSizePt: base ? round1(base) : 0,
    lineCount: content.length,
    head, heading, spacing, sections: outSections,
  };
}

const allItalic = (l) => { const s = (l.segs || []).filter((x) => x.t.trim()); return !!s.length && s.every((x) => x.italic); };

function analyzeSection(sec, { hasStyle }) {
  const body = sec.lines;
  const real = body.filter((l) => !l.blank);
  const out = { heading: sec.heading, mode: "entries", sep: "", datesPlacement: "", order: [], boldFields: [], bulletGlyph: "", lines: real.length, entries: [] };
  const bullets = real.filter((l) => l.bullet);
  out.bulletGlyph = bullets.find((l) => l.glyph)?.glyph || "";
  const plain = real.filter((l) => !l.bullet);
  if (!real.length) return out;

  const skillish = SKILL_HEADING.test(sec.heading);
  const pipeSep = detectSeparator(plain.map((l) => l.text));
  const hasDates = plain.some((l) => splitDates(l).dates);
  const labelled = plain.filter((l) => /^[A-Z][\w &/+'’-]{1,32}:\s+\S/.test(l.text));

  // Inline list: every plain line is several short items joined by one separator, and no dates.
  if (!bullets.length && plain.length && !hasDates) {
    const bar = detectSeparator(plain.map((l) => l.text));
    const joined = (l) => bar && l.text.split(bar.sep.trim()).length >= 2;
    if (bar && (bar.sep === " | " || bar.sep === " • " || skillish) && plain.every((l) => joined(l) || plain.length === 1) && plain.filter(joined).length >= Math.ceil(plain.length / 2) && plain.every((l) => l.text.length < 400)) {
      out.mode = "inline"; out.sep = bar.sep;
      out.tokens = plain.flatMap((l) => l.text.split(bar.sep.trim()).map((x) => x.trim()).filter(Boolean));
      out.lineBreaks = plain.map((l) => l.text.split(bar.sep.trim()).filter((x) => x.trim()).length);
      return out;
    }
    if (labelled.length >= Math.max(2, plain.length * 0.6)) {
      out.mode = "labelled";
      out.entries = plain.map((l) => ({ label: l.text.split(":")[0].trim(), value: l.text.slice(l.text.indexOf(":") + 1).trim() }));
      return out;
    }
    if (skillish && plain.length && plain.every((l) => l.text.includes(",") && l.text.length < 220)) {
      out.mode = "inline"; out.sep = ", ";
      out.tokens = plain.flatMap((l) => l.text.split(/,\s*/).map((x) => x.trim()).filter(Boolean));
      out.lineBreaks = plain.map((l) => l.text.split(/,\s*/).filter(Boolean).length);
      return out;
    }
    if (plain.length <= 6 && plain.every((l) => l.text.length > 50 || !pipeSep) && !labelled.length && plain.some((l) => l.text.split(/\s+/).length > 12)) {
      out.mode = "paragraph";
      return out;
    }
  }

  // Entries: a header line, optional date line, then bullets / detail lines.
  const entries = [];
  let e = null;
  for (let i = 0; i < real.length; i++) {
    const l = real[i];
    if (l.bullet) { if (e) e.bullets.push(stripBullet(l.text)); continue; }
    const sd = splitDates(l);
    const bold = boldShare(l) > 0 || !!boldPrefix(l);
    const prev = real[i - 1];
    const afterBullet = prev?.bullet;
    const dateOnly = sd.placement === "own";
    const looksHeader = (sd.dates && sd.placement !== "own") || (hasStyle && bold && !afterBullet) || !e || afterBullet;
    if (dateOnly && e && !e.dates && !e.bullets.length && !e.details.length) { e.dates = sd.dates; e.datesPlacement = "below"; e.dateLine = l.text; continue; }
    // An italic "Company | Location" line right under a title belongs to that entry, even when it carries a date.
    const subLine = e && prev === e.header && !e.italicHeader && allItalic(l);
    if (subLine) { e.detailItalic = true; e.subSizePt = l.size || 0; e.details.push(l.text); continue; }
    if (looksHeader) {
      const dateSegs = sd.dates ? (l.segs || []).filter((x) => x.t.trim() && sd.dates.includes(x.t.trim())) : [];
      const headSegs = (l.segs || []).filter((x) => x.t.trim() && !dateSegs.includes(x));
      e = { italicHeader: allItalic(l), dateItalic: dateSegs.length ? dateSegs.every((x) => x.italic) : null, dateSizePt: dateSegs[0]?.size || 0, titleSizePt: Math.max(0, ...headSegs.map((x) => x.size || 0)), header: l, headerText: sd.head || l.text, dates: sd.dates, datesPlacement: sd.placement === "own" ? "own" : sd.placement, bullets: [], details: [], boldPrefix: boldPrefix(l), boldShare: boldShare(l) };
      entries.push(e);
    } else if (e) {
      if (afterBullet && e.bullets.length) e.bullets[e.bullets.length - 1] += ` ${l.text}`; else { if (!e.details.length) e.detailItalic = l.segs?.some((x) => "italic" in x) ? l.segs.filter((x) => x.t.trim()).every((x) => x.italic) : null; e.details.push(l.text); }
    }
  }
  out.mode = "entries";
  // Plain-text entries without any structure collapse into a paragraph.
  if (entries.length && entries.every((x) => !x.dates && !x.bullets.length && !x.boldPrefix) && entries.length > 1 && plain.length === real.length) {
    out.mode = "paragraph";
    return out;
  }
  // Placement + header composition votes.
  const votes = {};
  entries.forEach((x) => { if (x.datesPlacement) votes[x.datesPlacement] = (votes[x.datesPlacement] || 0) + 1; });
  const win = Object.entries(votes).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
  out.datesPlacement = win === "own" ? "below" : win;
  const hdrTexts = entries.map((x) => x.headerText);
  out.sep = (detectSeparator(hdrTexts)?.sep) || (hdrTexts.some((t) => t.includes(", ")) ? ", " : " | ");
  out.entries = entries.map((x) => ({
    headerText: x.headerText, dates: x.dates, datesPlacement: x.datesPlacement === "own" ? "below" : x.datesPlacement,
    bullets: x.bullets, details: x.details, detailItalic: x.detailItalic ?? null, boldPrefix: x.boldPrefix, boldShare: x.boldShare,
  }));
  const dated = entries.filter((x) => x.dateItalic != null);
  out.dateItalic = dated.length ? dated.filter((x) => x.dateItalic).length > dated.length / 2 : false;
  for (const f of ["titleSizePt", "dateSizePt", "subSizePt"]) out[f] = round1(median(entries.map((x) => x[f]).filter(Boolean))) || 0;
  // Vertical gap between entries (pt), when we know geometry.
  const gaps = [];
  for (let i = 1; i < entries.length; i++) if (entries[i].header.gapAbove != null && entries[i].header.size) gaps.push(entries[i].header.gapAbove - entries[i].header.size * 1.2);
  const docxGap = median(entries.map((x) => x.header.before).filter((n) => n != null && n >= 0));
  out.itemGapPt = gaps.length ? round1(Math.max(0, median(gaps))) : docxGap != null && !isNaN(docxGap) ? round1(docxGap) : 4;
  return out;
}
// ---------------------------------------------------------------- AI prompt text

export function describeLayout(a) {
  if (!a) return "";
  const out = [];
  if (a.page) out.push(`- Page: ${a.page.size} (${a.page.widthPt}x${a.page.heightPt}pt), margins T${a.page.margins.top} R${a.page.margins.right} B${a.page.margins.bottom} L${a.page.margins.left}pt${a.font ? `, font ${a.font}` : ""}${a.fontSizePt ? ` ${a.fontSizePt}pt` : ""}.`);
  if (a.head) out.push(`- Header: name is ${a.head.align}-aligned${a.head.bold ? " and bold" : ""}.`);
  if (a.heading) out.push(`- Section headings: ${a.heading.caps ? "ALL CAPS" : "mixed case"}${a.heading.bold ? ", bold" : ""}${a.heading.rule ? ", underlined by a rule line" : ""}.`);
  for (const s of a.sections) {
    let d;
    if (s.mode === "inline") d = `a single inline list of ${s.tokens.length} short items separated by "${s.sep.trim()}" (wrapping over ${s.lineBreaks.length} line${s.lineBreaks.length > 1 ? "s" : ""}). Return ONE item per entry in the list with only "title" filled in; no bullets, no organization, no text.`;
    else if (s.mode === "labelled") d = `label lines like "Label: values" (${s.entries.length} of them). One item per line: title = the label, details = the values.`;
    else if (s.mode === "paragraph") d = "free text; put it in \"text\" with no items.";
    else {
      const e = s.entries[0];
      d = `${s.entries.length} entr${s.entries.length === 1 ? "y" : "ies"}. Header lines read like "${e?.headerText || ""}" (parts joined by "${s.sep.trim()}"${e?.boldPrefix ? `, first part bold` : ""}). Dates ${s.datesPlacement === "right" ? "are right-aligned on the header line" : s.datesPlacement === "below" ? "sit on their OWN line directly BELOW the header (put them in \"dates\", never in \"details\")" : s.datesPlacement === "inline" ? "follow the header on the same line" : "are absent"}. ${s.bulletGlyph ? `Bullets use "${s.bulletGlyph}".` : "Bullets: none detected."}`;
    }
    out.push(`- "${s.heading}": ${d}`);
  }
  return out.join("\n");
}

// ---------------------------------------------------------------- reconcile

const SKIP_SEC = /^(contact|header)$/i;

/**
 * The order of the contact details as printed, the separator between them, and the words shown for links
 * ("Linkedin" hiding an address). Keys are "email", "phone", "location" or a link's site name, so the header still
 * follows later edits to the values.
 */
export const linkKey = (u) => bare(u).toLowerCase().split("/")[0];
function headerFormat(contactLines = [], contact = {}) {
  if (!contactLines.length) return null;
  const sep = detectSeparator(contactLines)?.sep;
  const lines = [], labels = {};
  const links = (contact.links || []).filter(Boolean);
  for (const line of contactLines) {
    const tokens = sep ? line.split(sep.trim()) : line.split(/\s{3,}/);
    const keys = [];
    for (const raw of tokens.map((t) => t.trim()).filter(Boolean)) {
      const t = raw.toLowerCase();
      let k = ["email", "phone", "location"].find((f) => contact[f] && (norm(t) === norm(contact[f]) || t.includes(String(contact[f]).toLowerCase())));
      if (!k) {
        const word = t.replace(/[^a-z]/g, "");
        const link = links.find((u) => bare(u).toLowerCase() === bare(t).toLowerCase()) || links.find((u) => word.length > 3 && linkKey(u).replace(/[^a-z]/g, "").includes(word)) || (/portfolio|website|reel/.test(word) ? links.find((u) => !SOCIAL.some(([, re]) => re.test(u))) : null);
        if (link) { k = linkKey(link); if (!/\.[a-z]{2,}/.test(t)) labels[k] = raw; }
      }
      if (k && !keys.includes(k)) keys.push(k);
    }
    if (keys.length) lines.push(keys);
  }
  return lines.length ? { lines, sep: sep || " | ", labels } : null;
}

/**
 * Make the AI's structured resume agree with measured layout. Content stays the
 * AI's; layout facts (inline lists, date placement, header order, page and
 * heading style) come from the file. Returns a new object.
 */
export function reconcileLayout(structured, a) {
  if (!structured || !a) return structured;
  const out = structuredClone(structured);
  out.format ||= {};
  if (a.page && a.source !== "text") out.format.page = { ...a.page, font: a.font, fontSizePt: a.fontSizePt, lineHeight: a.spacing?.lineHeight, sectionBeforePt: a.spacing?.sectionBefore, headingAfterPt: a.spacing?.headingAfter, nameSizePt: a.head?.nameSizePt, contactSizePt: a.head?.contactSizePt, headerAlign: a.head?.align };
  if (a.heading && a.source !== "text") {
    out.format.heading = { ...a.heading };
    out.format.headingCase = a.heading.caps ? "UPPERCASE" : out.format.headingCase || "Title Case";
  }
  if (a.pages) out.format.pages = a.pages;
  if (a.head && out.contact) {
    if (out.contact.name && norm(out.contact.name) === norm(a.head.name)) out.contact.name = a.head.name; // keep "JANE DOE" as printed
    const header = headerFormat(a.head.contactLines, out.contact);
    if (header) out.format.header = header;
  }
  const glyph = a.sections.find((s) => s.bulletGlyph)?.bulletGlyph;
  if (glyph) out.format.bulletChar = glyph;
  const used = new Set();
  for (const sec of out.sections || []) {
    if (SKIP_SEC.test(sec.heading)) continue;
    const m = a.sections.find((x, i) => !used.has(i) && norm(x.heading) === norm(sec.heading)) || a.sections.find((x, i) => !used.has(i) && SKILL_HEADING.test(x.heading) && sec.kind === "skills");
    if (!m) continue;
    used.add(a.sections.indexOf(m));
    const layout = { mode: m.mode, sep: m.sep, datesPlacement: m.datesPlacement, order: [], boldFields: [], itemGapPt: m.itemGapPt, bulletGlyph: m.bulletGlyph, dateItalic: !!m.dateItalic, titleSizePt: m.titleSizePt || 0, dateSizePt: m.dateSizePt || 0, subSizePt: m.subSizePt || 0 };
    sec.layout = layout;
    if (m.mode === "inline") {
      // One item per token, exactly as written; the renderer re-wraps them.
      const have = (sec.items || []).flatMap((it) => [it.title, ...(it.bullets || [])]).filter(Boolean);
      const sameWords = norm(have.join(" ")) === norm(m.tokens.join(" "));
      if (!sameWords || (sec.items || []).some((it) => it.bullets?.length || it.organization || it.dates)) {
        sec.items = m.tokens.map((t) => ({ title: t, organization: "", location: "", dates: "", bullets: [], details: "" }));
        sec.text = "";
      }
      layout.lineBreaks = m.lineBreaks;
      continue;
    }
    if (m.mode === "labelled") {
      sec.items = m.entries.map((e) => ({ title: e.label, organization: "", location: "", dates: "", bullets: [], details: e.value }));
      sec.text = "";
      continue;
    }
    if (m.mode === "paragraph") {
      if (!sec.text && (sec.items || []).length) { sec.text = sec.items.flatMap((it) => [it.title, it.details, ...(it.bullets || [])]).filter(Boolean).join("\n"); sec.items = []; }
      continue;
    }
    // entries
    liftEntryTitles({ sections: [sec] });
    const items = sec.items || [];
    if (items.length === m.entries.length) {
      const orderVotes = {};
      items.forEach((it, i) => {
        const e = m.entries[i];
        const H = norm(e.headerText);
        const fields = ["title", "organization", "location"].map((f) => [f, it[f] ? H.indexOf(norm(it[f])) : -1, it[f]]).filter((x) => x[1] >= 0 && x[2]);
        const ord = fields.sort((p, q) => p[1] - q[1]).map((x) => x[0]);
        if (ord.length) orderVotes[ord.join(",")] = (orderVotes[ord.join(",")] || 0) + 1;
        // Dates: trust the file.
        if (e.dates) {
          if (it.dates !== e.dates && norm(it.dates) !== norm(e.dates)) it.dates = e.dates;
          if (it.details) it.details = it.details.split(/\n/).filter((ln) => norm(ln) !== norm(e.dates) && !DATE_ONLY.test(ln.trim())).join("\n").trim();
        }
        if (e.datesPlacement === "below" || m.datesPlacement === "below") it.dates = it.dates || e.dates;
        // Bold fields from the first bold prefix.
        if (e.boldPrefix) {
          const bp = norm(e.boldPrefix);
          for (const f of ["title", "organization", "location"]) if (it[f] && bp.includes(norm(it[f]))) layout.boldFields.includes(f) || layout.boldFields.push(f);
        }
      });
      const best = Object.entries(orderVotes).sort((p, q) => q[1] - p[1])[0]?.[0];
      if (best) layout.order = best.split(",");
      // Company / location on their own row under the title, dates right-aligned on the title row:
      // either the file really has that second line, or everything would otherwise be squeezed into one row.
      const present = (f) => items.some((it) => it[f]);
      let sub = ["organization", "location"].filter((f) => present(f) && !layout.order.includes(f));
      const squeezed = layout.order.filter((f) => f !== "title" && present(f));
      if (!sub.length && squeezed.length && (m.datesPlacement === "inline" || !m.datesPlacement) && items.some((it) => it.dates)) sub = squeezed;
      if (sub.length && items.some((it) => it.title)) {
        layout.subFields = ["organization", "location"].filter((f) => sub.includes(f) || layout.order.includes(f) && f !== "title");
        layout.order = ["title"];
        layout.boldFields = ["title"];
        if (items.some((it) => it.dates) && m.datesPlacement !== "below") layout.datesPlacement = "right";
        const known = m.entries.filter((e) => e.details?.length && e.detailItalic != null);
        layout.subItalic = known.length ? known.filter((e) => e.detailItalic).length >= known.length / 2 : true;
        // The second row is rendered from the fields, so don't also print it as a detail line.
        items.forEach((it, i) => { const e = m.entries[i]; if (it.details && e?.details?.length) { const D = norm(e.details[0]); if (layout.subFields.every((f) => !it[f] || D.includes(norm(it[f])))) it.details = it.details.split(/\n/).filter((ln) => norm(ln) !== D && !layout.subFields.every((f) => !it[f] || norm(ln).includes(norm(it[f])))).join("\n").trim(); } });
      }
      if (!layout.boldFields.length && m.entries.some((e) => e.boldPrefix)) layout.boldFields = [layout.order[0] || "title"];
      // Bullets the model dropped or merged.
      items.forEach((it, i) => {
        const e = m.entries[i];
        if (e.bullets.length > (it.bullets || []).length && !(it.bullets || []).length) it.bullets = e.bullets;
      });
    } else {
      layout.order = ["title", "organization", "location"];
    }
  }
  return out;
}

/**
 * A list that sits on ONE line in the original ("Courses Taken: A, B, C") must stay one
 * line. If the structured copy split it into separate bullets/items, put it back using
 * the original line (prefix included). Only touches items whose pieces all appear, in
 * order, on a single original line.
 */
export function rejoinInlineLists(data, originalText = "") {
  if (!data?.sections || !originalText) return data;
  const lines = String(originalText).split(/\n/).map((l) => l.replace(/^\s*[•●▪■◦○◆◇▸►▶‣⁃·*–—-]\s+/, "").trim()).filter(Boolean);
  const findLine = (pieces) => lines.find((ln) => {
    let at = 0;
    for (const p of pieces) { const i = ln.indexOf(p, at); if (i < 0) return false; at = i + p.length; }
    return ln.length > pieces.join("").length; // the line holds more than the pieces alone (separators)
  });
  for (const sec of data.sections) {
    for (const it of sec.items || []) {
      const b = (it.bullets || []).map((x) => String(x).trim()).filter(Boolean);
      if (b.length < 2 || b.some((x) => x.split(/\s+/).length > 8 || /[.!?]$/.test(x))) continue;
      const ln = findLine(b);
      if (ln) it.bullets = [ln];
    }
  }
  return data;
}

const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const flexRe = (x) => x.split(/\s+/).map(escRe).join("\\s+"); // the same words, however they wrapped
const LABEL = /^([A-Za-z][A-Za-z&/' -]{1,38}?)\s*:/;

/**
 * Two facts that share one line in the original ("GPA: 3.9 | Relevant Courses: …") stay on one line. If the
 * structured copy made them separate bullets (or detail lines), they are joined again with the original separator.
 * Matched by the exact words, or by the two labels when the wording after them was changed (tailoring).
 */
export function joinSharedLines(data, originalText = "") {
  const text = String(originalText);
  if (!data?.sections || !/[|¦]/.test(text)) return data;
  const separator = (a, b) => {
    const x = a.trim(), y = b.trim();
    let m = text.match(new RegExp(`${flexRe(x)}[ \\t]*([|¦])\\s*${flexRe(y)}`));
    if (m) return m[1];
    const la = x.match(LABEL)?.[1], lb = y.match(LABEL)?.[1];
    if (la && lb) m = text.match(new RegExp(`(?:^|[\\s•●▪*-])${flexRe(la)}\\s*:[^\\n|¦]*([|¦])\\s*${flexRe(lb)}\\s*:`, "im"));
    return m ? m[1] : "";
  };
  const join = (list) => list.reduce((out, cur) => {
    const prev = out.at(-1);
    const sep = prev ? separator(prev.split(/\s[|¦]\s/).at(-1), cur) : "";
    if (sep) out[out.length - 1] = `${prev.trim()} ${sep} ${cur.trim()}`;
    else out.push(cur);
    return out;
  }, []);
  for (const sec of data.sections) {
    for (const it of sec.items || []) {
      if (it.bullets?.length > 1) it.bullets = join(it.bullets.map(String));
      if (/\n/.test(it.details || "")) it.details = join(it.details.split(/\n/)).join("\n");
    }
  }
  return data;
}

/** A headline/tagline under the name must come from the resume itself, never be invented. Clears one that isn't in the original text. */
export function dropInventedHeadline(data, originalText = "") {
  const h = data?.contact?.headline;
  if (!h || !originalText) return data;
  const n = (x) => String(x).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!n(originalText).includes(n(h))) data.contact.headline = "";
  return data;
}

/**
 * An entry with no title whose text opens "Coursework in Studio Art. GPA: 3.9 ..." (or Major / Minor /
 * Concentration ...) is really a titled entry: lift that opening phrase into the title so it prints as
 * its own bold line, like "Professional Development" does for a section. Wording is copied, never invented.
 */
export const COURSE_LEAD = /^((?:coursework|course work|major|minor|concentration|studies|certificate|specialization|focus)\b[^.\n]{0,70}?)\s*[.:]\s+(?=\S)/i;
export function liftEntryTitles(data) {
  for (const sec of data?.sections || []) {
    for (const it of sec.items || []) {
      if (it.title || !it.details) continue;
      const m = String(it.details).match(COURSE_LEAD);
      if (!m || m[1].split(/\s+/).length > 9) continue;
      it.title = m[1].trim();
      it.details = it.details.slice(m[0].length).trim();
    }
  }
  return data;
}

const SOCIAL = [["linkedin", /linkedin\.com/i], ["github", /github\.com/i], ["behance", /behance\.net/i], ["dribbble", /dribbble\.com/i], ["vimeo", /vimeo\.com/i], ["youtube", /youtu\.?be/i], ["instagram", /instagram\.com/i], ["twitter", /(twitter|x)\.com/i], ["artstation", /artstation\.com/i]];
const bare = (u) => String(u).replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
/**
 * A resume often shows just the word "LinkedIn" (or "Portfolio") with the address hidden behind it. The visible
 * text can't carry that, so the address read from the file's hyperlinks is put in contact.links: a bare word is
 * replaced by its address, and a hidden LinkedIn / site link the text never showed is added.
 */
export function resolveContactLinks(data, links = []) {
  const urls = (links || []).map((l) => ({ url: String(l?.url || l || ""), text: String(l?.text || "") })).filter((l) => /^https?:\/\//i.test(l.url) && !/^https?:\/\/(www\.)?(mailto|tel)/i.test(l.url));
  if (!data?.contact || !urls.length) return data;
  const have = [...(data.contact.links || [])].filter(Boolean);
  const isUrl = (x) => /[\w-]+\.[a-z]{2,}(\/|$)/i.test(x) && !/\s/.test(x);
  const out = [];
  const used = new Set();
  for (const l of have) {
    if (isUrl(l)) { out.push(l); used.add(bare(l).toLowerCase()); continue; }
    const word = l.toLowerCase().replace(/[^a-z]/g, "");
    const hit = urls.find((u) => u.text && u.text.toLowerCase().replace(/[^a-z]/g, "") === word) || SOCIAL.map(([k, re]) => (word.includes(k) ? urls.find((u) => re.test(u.url)) : null)).find(Boolean)
      || (/portfolio|website|site|reel|work/.test(word) ? urls.find((u) => !SOCIAL.some(([, re]) => re.test(u.url)) && !used.has(bare(u.url).toLowerCase())) : null);
    if (hit) { out.push(bare(hit.url)); used.add(bare(hit.url).toLowerCase()); } else out.push(l);
  }
  // Hidden behind some other word, or never shown: LinkedIn and personal-site links still belong on the resume.
  const known = new Set(out.map((x) => bare(x).toLowerCase()));
  const text = JSON.stringify(data.sections || "").toLowerCase();
  for (const u of urls) {
    const b = bare(u.url).toLowerCase();
    if (known.has(b) || text.includes(b)) continue;
    if (/linkedin\.com\/in\//i.test(u.url) || (u.text && /portfolio|website|reel|linkedin/i.test(u.text))) { out.push(bare(u.url)); known.add(b); }
  }
  data.contact.links = out;
  return data;
}
