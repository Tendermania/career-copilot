import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A non-Claude AI (DeepSeek-style API), no search keys: web search is DuckDuckGo only and will be blocked here.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-site-"));
process.env.CC_DATA_DIR = dir;
fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ aiProvider: "deepseek", deepseekApiKey: "sk-test" }));
const { tasks } = await import("../lib/ai.js");
const { readCompanySite } = await import("../lib/sitepage.js");
const { _resetSearchState } = await import("../lib/search.js");

const realFetch = globalThis.fetch;
const html = (t) => new Response(`<html><title>Acme</title><body><p>${t}</p></body></html>`, { status: 200, headers: { "content-type": "text/html" } });
const brief = { company: "Acme", whatTheyDo: "Motion graphics", mission: "Make good things move", values: [{ value: "Craft", evidence: "We sweat details", source: "https://acme.com/" }], recentWork: [], tone: "warm", hooks: [{ angle: "craft", detail: "their craft value", source: "https://acme.com/" }], caution: [], confidence: "From their site only" };

function stub({ searchWorks }) {
  const seen = { ai: [], search: 0 };
  globalThis.fetch = async (url, o = {}) => {
    const u = String(url);
    if (u.includes("deepseek") || u.includes("chat/completions")) {
      const body = JSON.parse(o.body);
      seen.ai.push(body.messages.map((m) => m.content).join("\n"));
      // The app streams answers (server-sent events).
      const sse = [{ model: "m", choices: [{ delta: { content: JSON.stringify(brief) } }] }, { model: "m", choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }].map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if (u.includes("duckduckgo")) { seen.search++; return searchWorks ? new Response('<a class="result__a" href="https://acme.com/x">X</a><a class="result__snippet">snippet</a>', { status: 200 }) : new Response("<html>unusual traffic anomaly</html>", { status: 200 }); }
    return html("x");
  };
  return seen;
}

test("with a company website and a failed search, the brief is built from the site alone", async () => {
  _resetSearchState();
  const seen = stub({ searchWorks: false });
  try {
    const siteText = "--- https://acme.com/about\nOur values: craft and kindness.";
    const r = await tasks.companyBrief({ company: "Acme", role: "Motion Designer", profile: {}, siteText });
    assert.equal(r.data.company, "Acme");
    assert.ok(r.fellBackToSite, "tells the UI it fell back to the site");
    const last = seen.ai.at(-1);
    assert.match(last, /COMPANY WEBSITE/);
    assert.match(last, /craft and kindness/);
  } finally { globalThis.fetch = realFetch; _resetSearchState(); }
});

test("'use only this website' never searches", async () => {
  _resetSearchState();
  const seen = stub({ searchWorks: true });
  try {
    const r = await tasks.companyBrief({ company: "Acme", profile: {}, siteText: "--- https://acme.com/\nWe value craft.", siteOnly: true });
    assert.equal(seen.search, 0);
    assert.equal(r.fellBackToSite, undefined);
    assert.doesNotMatch(seen.ai.at(-1), /Use web search/);
  } finally { globalThis.fetch = realFetch; _resetSearchState(); }
});

test("without a website, a failed search is still an error (nothing to fall back to)", async () => {
  _resetSearchState();
  stub({ searchWorks: false });
  try {
    await assert.rejects(() => tasks.companyBrief({ company: "Acme", profile: {} }), /search|found/i);
  } finally { globalThis.fetch = realFetch; _resetSearchState(); }
});

test("the site reader labels its text so the AI can cite each page", async () => {
  globalThis.fetch = async () => html("We believe in craft. ".repeat(20));
  try {
    const site = await readCompanySite("acme.com");
    assert.match(site.text, /^--- https:\/\/acme\.com\//);
  } finally { globalThis.fetch = realFetch; }
});
