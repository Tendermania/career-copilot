// Reads a company's own website so the cover letter and company check can use what the company says
// about itself (mission, values, culture) even when web search is unavailable or fails.
import { stripHtml } from "./text.js";

const UA = { "User-Agent": "Mozilla/5.0 (compatible; CareerCopilot/1.0; personal job search tool)", Accept: "text/html,application/xhtml+xml" };
const MAX_BYTES = 1_500_000;
const PAGE_CHARS = 5000;
const TOTAL_CHARS = 16000;
// Pages most likely to say what the company values.
const WANTED = /about|mission|values?|culture|story|who-we-are|our-?(team|people|work|approach|principles)|principles|careers?|jobs|team|life-at|manifesto/i;

/** Accepts "acme.com", "www.acme.com/about" or a full URL. Returns a URL object or throws a friendly error. */
export function parseSiteUrl(input) {
  let t = String(input || "").trim();
  if (!t) throw new Error("Enter the company's website address.");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) t = `https://${t}`;
  let u;
  try { u = new URL(t); } catch { throw new Error(`“${String(input).slice(0, 80)}” isn't a web address.`); }
  if (!/^https?:$/.test(u.protocol)) throw new Error("Only http and https addresses can be read.");
  const h = u.hostname.toLowerCase();
  // This app runs on your computer: don't let a pasted address point it at your own machine or network.
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h === "[::1]" || !h.includes(".")) {
    throw new Error("That address points at a private network, not a company website.");
  }
  return u;
}

const LOGO_TYPES = /^image\/(png|jpe?g|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)/i;
const LOGO_BYTES = 200_000;

/** A small image as a data: URL, so a company's logo can be kept with the application. */
export async function readLogo(input, fetchFn = fetch) {
  let url = parseSiteUrl(input);
  for (let hop = 0; hop < 4; hop++) {
    const r = await fetchFn(url, { headers: { "User-Agent": UA["User-Agent"], Accept: "image/*" }, redirect: "manual", signal: AbortSignal.timeout(8000) });
    if (r.status >= 300 && r.status < 400) { url = parseSiteUrl(new URL(r.headers.get("location"), url).href); continue; }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const type = (r.headers.get("content-type") || "").split(";")[0].trim();
    if (!LOGO_TYPES.test(type)) throw new Error("not an image");
    if (Number(r.headers.get("content-length")) > LOGO_BYTES) throw new Error("image too large");
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > LOGO_BYTES) throw new Error("image too large or empty");
    return `data:${type};base64,${buf.toString("base64")}`;
  }
  throw new Error("too many redirects");
}

async function fetchHtml(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers: UA, redirect: "follow", signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const type = r.headers.get("content-type") || "";
    if (type && !/html|xml|text/i.test(type)) throw new Error("not a web page");
    const buf = Buffer.from(await r.arrayBuffer());
    return { html: buf.subarray(0, MAX_BYTES).toString("utf8"), finalUrl: r.url || String(url) };
  } catch (e) {
    if (e.name === "AbortError") throw new Error("the site took too long to answer");
    const cause = e.cause?.code || e.cause?.message;
    throw cause && e.message === "fetch failed" ? new Error(`couldn't reach the site (${String(cause).slice(0, 60)})`) : e;
  } finally {
    clearTimeout(t);
  }
}

const textOf = (html) => stripHtml(html.replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, " ")).replace(/\s+/g, " ").trim();
const titleOf = (html) => stripHtml((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "").trim();

/** Same-site links whose address or link text suggests a mission / values / culture page. */
export function likelyPages(html, base, limit = 3) {
  const out = [];
  const seen = new Set([base.origin + base.pathname.replace(/\/$/, "")]);
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let u;
    try { u = new URL(m[1], base); } catch { continue; }
    if (u.origin !== base.origin || !/^https?:$/.test(u.protocol)) continue;
    const key = u.origin + u.pathname.replace(/\/$/, "");
    if (seen.has(key) || /\.(pdf|jpe?g|png|gif|svg|zip|mp4|mov|css|js)$/i.test(u.pathname)) continue;
    if (!WANTED.test(u.pathname) && !WANTED.test(stripHtml(m[2]).slice(0, 40))) continue;
    seen.add(key);
    out.push(u);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Read the page and up to three of its mission/values/culture pages.
 * @returns {{pages: {url: string, title: string, text: string}[], text: string}}
 */
export async function readCompanySite(input) {
  const start = parseSiteUrl(input);
  const first = await fetchHtml(start);
  const base = new URL(first.finalUrl);
  const pages = [{ url: base.href, title: titleOf(first.html), text: textOf(first.html).slice(0, PAGE_CHARS) }];
  const more = await Promise.allSettled(likelyPages(first.html, base).map(async (u) => {
    const p = await fetchHtml(u);
    return { url: u.href, title: titleOf(p.html), text: textOf(p.html).slice(0, PAGE_CHARS) };
  }));
  for (const m of more) if (m.status === "fulfilled" && m.value.text.length > 120) pages.push(m.value);
  if (pages.every((p) => p.text.length < 120)) throw new Error("that page has almost no readable text (it may need JavaScript to load). Try its About or Values page instead.");
  let text = pages.map((p) => `--- ${p.url}${p.title ? ` (${p.title})` : ""}\n${p.text}`).join("\n\n");
  if (text.length > TOTAL_CHARS) text = text.slice(0, TOTAL_CHARS);
  return { pages: pages.map(({ url, title, text: t }) => ({ url, title, chars: t.length })), text };
}

/** Accepts "linkedin.com/company/acme", "acme" is NOT accepted (too ambiguous). Returns a normalized company page URL. */
export function parseLinkedInUrl(input) {
  let t = String(input || "").trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) t = `https://${t}`;
  let u;
  try { u = new URL(t); } catch { throw new Error(`“${String(input).slice(0, 80)}” isn't a web address.`); }
  if (!/(^|\.)linkedin\.com$/i.test(u.hostname)) throw new Error("That isn't a linkedin.com address.");
  const m = u.pathname.match(/^\/(company|school|showcase)\/([^/]+)/i);
  if (!m) throw new Error("Use the company's LinkedIn page address, like linkedin.com/company/acme.");
  return new URL(`https://www.linkedin.com/${m[1].toLowerCase()}/${m[2]}/about/`);
}

/**
 * LinkedIn shows logged-out visitors only a short public summary (and often a sign-in wall for
 * automated requests), so this reads what is publicly visible: the page's description, tagline,
 * industry and size. If LinkedIn refuses, the error says so plainly.
 */
export async function readLinkedInPage(input) {
  const url = parseLinkedInUrl(input);
  let page;
  try { page = await fetchHtml(url); } catch (e) {
    if (/HTTP (999|401|403|429)/.test(String(e.message))) throw new Error("LinkedIn blocked the request (it only shows company pages to signed-in people). Paste the company's own website instead, or its About text.");
    throw e;
  }
  const html = page.html;
  if (/\/(authwall|login|uas\/login)/i.test(page.finalUrl)) throw new Error("LinkedIn asked for a sign-in, so its page can't be read. Use the company's website instead.");
  const meta = (name) => stripHtml((html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`, "i")) || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, "i")) || [])[1] || "").trim();
  const parts = [];
  const title = meta("og:title") || titleOf(html);
  if (title) parts.push(title);
  const desc = meta("og:description") || meta("description");
  if (desc) parts.push(desc);
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const walk = (n) => { if (!n || typeof n !== "object") return; if (Array.isArray(n)) return n.forEach(walk); if (n["@type"] === "Organization" || n.description) { for (const k of ["name", "description", "slogan", "industry", "numberOfEmployees", "address"]) if (n[k] && typeof n[k] === "string") parts.push(`${k}: ${n[k]}`); } Object.values(n).forEach(walk); };
      walk(JSON.parse(m[1]));
    } catch { /* ignore bad JSON-LD */ }
  }
  const text = [...new Set(parts)].join("\n").slice(0, 6000);
  if (text.length < 80) throw new Error("LinkedIn showed almost nothing public for that page. Use the company's website instead, or leave this blank.");
  return { pages: [{ url: url.href, title: title || "LinkedIn", chars: text.length }], text: `--- ${url.href} (LinkedIn company page, public summary only)\n${text}` };
}

/**
 * Reads a single job posting. Many sites describe it in machine-readable JSON-LD (schema.org JobPosting),
 * which needs no AI; otherwise the visible text is returned for the AI to read.
 */
export async function readJobPage(input) {
  const url = parseSiteUrl(input);
  let page;
  try { page = await fetchHtml(url); } catch (e) {
    if (/HTTP (999|401|403|429)/.test(String(e.message))) throw new Error(`${url.hostname.replace(/^www\./, "")} wouldn't let the page be read without signing in. Take a screenshot of the posting instead and use “From a screenshot”.`);
    throw e;
  }
  if (/\/(authwall|login|signin|uas\/login)/i.test(page.finalUrl)) throw new Error("That site asked for a sign-in, so the posting can't be read. Take a screenshot of it instead.");
  const html = page.html;
  let job = null;
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const walk = (n) => { if (job || !n || typeof n !== "object") return; if (Array.isArray(n)) return n.forEach(walk); if (String([].concat(n["@type"] || [])).includes("JobPosting")) { job = n; return; } Object.values(n).forEach(walk); };
      walk(JSON.parse(m[1]));
    } catch { /* ignore bad JSON-LD */ }
  }
  const meta = (name) => stripHtml((html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`, "i")) || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${name}["']`, "i")) || [])[1] || "").trim();
  const text = [meta("og:title") || titleOf(html), meta("og:description") || meta("description"), job?.description ? stripHtml(String(job.description)) : "", textOf(html)].filter(Boolean).join("\n").slice(0, 9000);
  return { url: page.finalUrl, job, text };
}
