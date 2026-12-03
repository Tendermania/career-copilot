// Web search with several providers: failover when one is out of requests, cooldowns, order and custom sites.
import test from "node:test";
import assert from "node:assert/strict";
import { searchWeb, searchOrder, searchStatus, searchHealth, siteDomains, _resetSearchState } from "../lib/search.js";

const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; _resetSearchState(); });

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
function mockFetch(handlers) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const id = u.includes("brave") ? "brave" : u.includes("tavily") ? "tavily" : u.includes("serper") ? "serper" : u.includes("duckduckgo") ? "duckduckgo" : "other";
    calls.push(id);
    return handlers[id](u, opts);
  };
  return calls;
}
const ok = (title) => () => json({ web: { results: [{ title, url: `https://example.com/${title}`, description: "x" }] }, results: [{ title, url: `https://example.com/${title}`, content: "x" }], organic: [{ title, link: `https://example.com/${title}`, snippet: "x" }] });

test("providers are tried in order: keyed ones first, DuckDuckGo last, unkeyed ones skipped", () => {
  assert.deepEqual(searchOrder({}), ["duckduckgo"]);
  assert.deepEqual(searchOrder({ tavilyApiKey: "t", braveApiKey: "b" }), ["brave", "tavily", "duckduckgo"]);
  // An explicit order wins; a provider without a key is skipped even if listed.
  assert.deepEqual(searchOrder({ searchProviders: ["tavily", "serper", "brave", "duckduckgo"], braveApiKey: "b", tavilyApiKey: "t" }), ["tavily", "brave", "duckduckgo"]);
  assert.deepEqual(searchOrder({ searchProviders: ["duckduckgo", "brave"], braveApiKey: "b" }), ["duckduckgo", "brave"]);
  assert.equal(searchStatus({ braveApiKey: "b" }).ready, true);
});

test("when the first provider is out of quota the next one answers, and the first is skipped afterwards", async () => {
  const calls = mockFetch({
    brave: () => json({ message: "Monthly quota exceeded" }, 429),
    tavily: ok("tav"),
    duckduckgo: () => { throw new Error("should not be reached"); },
  });
  const s = { braveApiKey: "b", tavilyApiKey: "t" };
  const r = await searchWeb(["motion designer jobs"], s);
  assert.equal(r.results[0].title, "tav");
  assert.deepEqual(r.used, ["tavily"]);
  assert.ok(r.errors[0].startsWith("Brave Search API: HTTP 429"));
  assert.deepEqual(calls, ["brave", "tavily"]);
  assert.match(searchHealth().brave.why, /monthly limit/);
  // The next search doesn't even call Brave.
  calls.length = 0;
  await searchWeb(["another query"], s);
  assert.deepEqual(calls, ["tavily"]);
});

test("a plain rate limit pauses a provider briefly; a rejected key pauses it as 'key rejected'", async () => {
  mockFetch({ brave: () => json({}, 429, { "retry-after": "5" }), tavily: () => json({ detail: "bad key" }, 401), serper: ok("ser"), duckduckgo: ok("ddg") });
  const r = await searchWeb(["q"], { braveApiKey: "b", tavilyApiKey: "t", serperApiKey: "s" });
  assert.equal(r.results[0].title, "ser");
  const h = searchHealth();
  assert.equal(h.brave.why, "rate limited");
  assert.equal(h.tavily.why, "key rejected");
});

test("a silent empty answer from DuckDuckGo moves on to the next provider", async () => {
  const calls = mockFetch({ duckduckgo: () => new Response("<html></html>", { status: 200 }), brave: ok("b1") });
  const r = await searchWeb(["q"], { searchProviders: ["duckduckgo", "brave"], braveApiKey: "b" });
  assert.equal(r.results[0].title, "b1");
  assert.deepEqual(calls, ["duckduckgo", "brave"]);
});

test("when every provider fails the error says why and which are paused", async () => {
  mockFetch({ brave: () => json({ message: "quota exceeded" }, 429), duckduckgo: () => new Response("<html>Unfortunately, bots use DuckDuckGo too. unusual traffic anomaly</html>", { status: 200 }) });
  await assert.rejects(searchWeb(["q"], { braveApiKey: "b" }), (e) => /Web search failed/.test(e.message) && /Brave/.test(e.message) && /DuckDuckGo/.test(e.message) && /Paused/.test(e.message));
});

test("several queries are merged and de-duplicated across providers", async () => {
  mockFetch({ brave: (u) => json({ web: { results: [{ title: "same", url: "https://example.com/same", description: "x" }, { title: decodeURIComponent(u.split("q=")[1].split("&")[0]), url: `https://example.com/${u.split("q=")[1].split("&")[0]}`, description: "y" }] } }) });
  const r = await searchWeb(["one", "two"], { braveApiKey: "b" });
  assert.equal(r.results.filter((x) => x.url === "https://example.com/same").length, 1);
  assert.equal(r.results.length, 3);
});

test("custom sites are cleaned into domains", () => {
  assert.deepEqual(siteDomains(["https://www.Motionographer.com/jobs/", "workingnotworking.com", "studio.com/careers?x=1", "not a site", "", "motionographer.com"]), ["motionographer.com", "workingnotworking.com", "studio.com"]);
});
