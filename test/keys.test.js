import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.CC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cc-keys-"));
const { keysFor } = await import("../lib/store.js");
const { searchJobs } = await import("../lib/jobs.js");
const { searchWeb, searchOrder, withSearchChoice, _resetSearchState } = await import("../lib/search.js");
const { parseSiteUrl, likelyPages, readCompanySite } = await import("../lib/sitepage.js");

const realFetch = globalThis.fetch;
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

test("keysFor lists the main key first, then extras, without blanks or duplicates", () => {
  assert.deepEqual(keysFor({ rapidApiKey: "a", extraKeys: { rapidApiKey: ["b", "a", " ", "c"] } }, "rapidApiKey"), ["a", "b", "c"]);
  assert.deepEqual(keysFor({ extraKeys: { rapidApiKey: ["b"] } }, "rapidApiKey"), ["b"]);
  assert.deepEqual(keysFor({}, "rapidApiKey"), []);
});

test("JSearch tries the next RapidAPI key when the first is refused", async () => {
  const seen = [];
  globalThis.fetch = async (url, o) => {
    const k = o?.headers?.["x-rapidapi-key"];
    if (!k) return new Response("<html>job</html>", { status: 200 }); // the app also opens postings to check they're live
    seen.push(k);
    if (k === "first") return json({ message: "limit" }, 429, { "x-ratelimit-requests-limit": "200", "x-ratelimit-requests-remaining": "0", "x-ratelimit-requests-reset": "86400" });
    return json({ data: [{ job_id: "1", job_title: "Motion Designer", employer_name: "Acme", job_apply_link: "https://example.com/a", job_description: "motion designer", job_posted_at_datetime_utc: new Date().toISOString() }] }, 200, { "x-ratelimit-requests-limit": "200", "x-ratelimit-requests-remaining": "199", "x-ratelimit-requests-reset": "86400" });
  };
  try {
    const s = { rapidApiKey: "first", extraKeys: { rapidApiKey: ["second"] }, disabledSources: [] };
    const r = await searchJobs({ queries: ["motion designer"], sources: ["jsearch"], maxAgeDays: 7 }, s, {});
    assert.equal(r.status.jsearch.ok, true);
    assert.deepEqual(seen, ["first", "second"]);
    // Next time the empty key is skipped without a request.
    seen.length = 0;
    await searchJobs({ queries: ["motion designer"], sources: ["jsearch"], maxAgeDays: 7 }, s, {});
    assert.deepEqual(seen, ["second"]);
  } finally { globalThis.fetch = realFetch; }
});

test("a search choice for one request beats the saved order, and unready providers are ignored", () => {
  const s = { braveApiKey: "b", tavilyApiKey: "t" };
  assert.deepEqual(searchOrder(s), ["brave", "tavily", "duckduckgo"]);
  withSearchChoice(["tavily", "duckduckgo"], () => assert.deepEqual(searchOrder(s), ["tavily", "duckduckgo"]));
  withSearchChoice(["serper"], () => assert.deepEqual(searchOrder(s), ["brave", "tavily", "duckduckgo"])); // serper has no key: ignored, back to default
  assert.deepEqual(searchOrder(s), ["brave", "tavily", "duckduckgo"]);
});

test("a RapidAPI key makes RapidAPI Web Search available, and it fails over to the next provider", async () => {
  _resetSearchState();
  const s = { rapidApiKey: "rk", braveApiKey: "bk" };
  assert.ok(searchOrder(s).includes("rapidweb"));
  const hits = [];
  globalThis.fetch = async (url, o) => {
    hits.push(String(url).split("?")[0]);
    if (String(url).includes("real-time-web-search")) return json({ data: [{ title: "Acme values", url: "https://acme.com/values", snippet: "We value craft" }] });
    return json({ web: { results: [] } });
  };
  try {
    const out = await withSearchChoice(["rapidweb", "duckduckgo"], () => searchWeb(["acme values"], s));
    assert.equal(out.results[0].url, "https://acme.com/values");
    assert.deepEqual(out.used, ["rapidweb"]);
    // Rapid fails (not subscribed): the next provider in the choice is used instead.
    _resetSearchState();
    globalThis.fetch = async (url) => String(url).includes("real-time-web-search") ? json({ message: "You are not subscribed to this API." }, 403) : new Response('<a class="result__a" href="https://acme.com/about">About</a><a class="result__snippet">About Acme</a>', { status: 200 });
    const out2 = await withSearchChoice(["rapidweb", "duckduckgo"], () => searchWeb(["acme about"], s));
    assert.deepEqual(out2.used, ["duckduckgo"]);
    assert.match(out2.errors[0], /RapidAPI Web Search/);
  } finally { globalThis.fetch = realFetch; _resetSearchState(); }
});

test("a search provider with two keys moves to its second key when the first is out of quota", async () => {
  _resetSearchState();
  const tokens = [];
  globalThis.fetch = async (url, o) => {
    const t = o.headers["X-Subscription-Token"];
    tokens.push(t);
    return t === "k1" ? json({ message: "quota" }, 429) : json({ web: { results: [{ title: "T", url: "https://x.com", description: "d" }] } });
  };
  try {
    const out = await withSearchChoice(["brave"], () => searchWeb(["q"], { braveApiKey: "k1", extraKeys: { braveApiKey: ["k2"] } }));
    assert.equal(out.results.length, 1);
    assert.deepEqual(tokens, ["k1", "k2"]);
  } finally { globalThis.fetch = realFetch; _resetSearchState(); }
});

test("company website addresses are validated and private networks are refused", () => {
  assert.equal(parseSiteUrl("acme.com/about").href, "https://acme.com/about");
  assert.throws(() => parseSiteUrl("http://localhost:3000"), /private network/);
  assert.throws(() => parseSiteUrl("192.168.1.5"), /private network/);
  assert.throws(() => parseSiteUrl("file:///etc/passwd"), /http/);
  assert.throws(() => parseSiteUrl(""), /Enter/);
});

test("likelyPages picks same-site about/values/culture links only", () => {
  const html = '<a href="/about">About us</a><a href="/blog/post">Blog</a><a href="https://other.com/about">Other</a><a href="/our-values">Values</a><a href="/logo.png">x</a><a href="/careers">Careers</a>';
  const got = likelyPages(html, new URL("https://acme.com/")).map((u) => u.pathname);
  assert.deepEqual(got, ["/about", "/our-values", "/careers"]);
});

test("readCompanySite reads the home page plus its values pages and labels each with its URL", async () => {
  const pages = {
    "https://acme.com/": '<html><title>Acme</title><body><nav>menu</nav><p>' + "We make motion graphics for good. ".repeat(10) + '</p><a href="/about">About</a></body></html>',
    "https://acme.com/about": "<html><title>About Acme</title><body><p>" + "Our values: craft, kindness, curiosity. ".repeat(10) + "</p></body></html>",
  };
  globalThis.fetch = async (url) => pages[String(url)] ? new Response(pages[String(url)], { status: 200, headers: { "content-type": "text/html" } }) : new Response("nope", { status: 404 });
  try {
    const site = await readCompanySite("acme.com");
    assert.equal(site.pages.length, 2);
    assert.match(site.text, /--- https:\/\/acme\.com\/about/);
    assert.match(site.text, /craft, kindness, curiosity/);
    assert.doesNotMatch(site.text, /menu/);
    globalThis.fetch = async () => new Response("<html><body></body></html>", { status: 200, headers: { "content-type": "text/html" } });
    await assert.rejects(() => readCompanySite("empty.com"), /almost no readable text/);
  } finally { globalThis.fetch = realFetch; }
});
