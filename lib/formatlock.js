// Keeps a tailored resume in the shape of the original: see enforceFormat.
import { norm } from "./text.js";

const key = (s) => norm(s || "");
const words = (s) => new Set(String(s || "").toLowerCase().match(/[a-z0-9+#]+/g) || []);
function similarity(a, b) {
  const A = words(a), B = words(b);
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return n / (A.size + B.size - n || 1);
}
const figures = (s) => String(s || "").replace(/(\d),(?=\d{3})/g, "$1").match(/\d+(\.\d+)?/g) || [];
// Only these sections have wording worth tailoring. Skills, education, awards and lists stay exactly as written.
const REWORDABLE = new Set(["summary", "experience", "projects", "other"]);

/**
 * The person's resume is the skeleton: every section, job, bullet slot, skill, date and the format come
 * from the original. The tailored version may only supply new WORDING for summaries and bullets, and only
 * where that wording adds no blank to fill in and no number the person never gave.
 * `facts` is anything else they told us (extra facts, their original text), where numbers may come from.
 * Returns the locked resume and a report of what was kept.
 */
export function enforceFormat(original, tailored, { facts = "", keepLength = true } = {}) {
  const report = { restored: [], warnings: [] };
  if (!original?.sections || !tailored?.sections) {
    report.warnings.push("Original resume isn't structured, so the format lock couldn't be applied.");
    return { resume: tailored, report };
  }
  const out = structuredClone(original);
  const source = `${JSON.stringify(original)}\n${facts}`;
  const knownFigures = new Set(figures(source));
  let blocked = 0;
  // New wording, or "" when it can't be used.
  const wording = (now, was) => {
    const t = String(now || "").trim();
    if (!t || t === was) return "";
    const blank = (t.match(/\[[^\]\n]{1,60}\]/g) || []).some((x) => !source.includes(x));
    const newFigure = figures(t).some((x) => !knownFigures.has(x));
    const bloated = keepLength && t.length > String(was).length * 1.5 + 40;
    if (blank || newFigure || bloated) { blocked++; return ""; }
    return t;
  };

  const pool = [...tailored.sections];
  const take = (list, pred) => {
    const i = list.findIndex(pred);
    return i === -1 ? null : list.splice(i, 1)[0];
  };
  let lost = 0, extra = 0;
  out.sections.forEach((os) => {
    const ts = take(pool, (s) => key(s.heading) === key(os.heading)) || take(pool, (s) => s.kind === os.kind && os.kind !== "other");
    if (!ts || !REWORDABLE.has(os.kind)) return;
    if (os.text) os.text = wording(ts.text, os.text) || os.text;
    const theirs = [...(ts.items || [])];
    const same = (a, b) => key(a) && key(a) === key(b);
    for (const it of os.items || []) {
      const at = os.items.indexOf(it);
      // Small models sometimes rename the job too; then the bullets themselves say which entry this is.
      const alike = (x) => (x.bullets || []).some((b) => (it.bullets || []).some((a) => similarity(a, b) > 0.2));
      const m = take(theirs, (x) => same(x.organization, it.organization) && same(x.title, it.title))
        || take(theirs, (x) => same(x.organization, it.organization))
        || take(theirs, (x) => same(x.title, it.title))
        || (ts.items.length === os.items.length ? take(theirs, (x) => x === ts.items[at] && alike(x)) : null);
      if (!m) { if (it.bullets?.length) lost++; continue; }
      const mine = it.bullets || [];
      if (!mine.length) continue;
      // Each rewrite goes back into the slot of the bullet it came from, so the order never changes.
      const next = [...mine];
      const filled = new Set();
      const unplaced = [];
      const offered = (m.bullets || []).map((b) => String(b).trim()).filter(Boolean);
      const rest = offered.filter((b) => {
        const i = mine.findIndex((x, n) => !filled.has(n) && x.trim() === b);
        if (i >= 0) filled.add(i);
        return i < 0;
      });
      for (const b of rest) {
        let best = -1, score = 0.2;
        mine.forEach((x, n) => { const v = similarity(x, b); if (!filled.has(n) && v > score) { best = n; score = v; } });
        if (best < 0) { unplaced.push(b); continue; }
        filled.add(best);
        next[best] = wording(b, mine[best]) || mine[best];
      }
      // A bullet reworded beyond recognition takes the free slot, as long as the count still matches.
      if (offered.length === mine.length) {
        for (let n = 0; n < mine.length && unplaced.length; n++) if (!filled.has(n)) next[n] = wording(unplaced.shift(), mine[n]) || mine[n];
      } else if (!keepLength) {
        for (const b of unplaced) { const t = wording(b, b + " "); if (t) next.push(t); }
      }
      it.bullets = next;
    }
    extra += theirs.length;
  });
  extra += pool.length;

  if (lost) report.restored.push(`${lost} job${lost > 1 ? "s were" : " was"} left out by the AI; kept as written.`);
  if (extra) report.restored.push("The AI added entries or sections that aren't on your resume; they were left out.");
  if (blocked) report.restored.push(`${blocked} rewrite${blocked > 1 ? "s" : ""} added a blank, a number you didn't give, or far more text; your wording was kept.`);
  return { resume: out, report };
}
