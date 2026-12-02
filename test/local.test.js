// The Local AI provider against a fake OpenAI-compatible server (what Ollama / LM Studio expose).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.CC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cc-local-"));
const { write } = await import("../lib/store.js");
const { tasks, aiStatus, listLocalModels } = await import("../lib/ai.js");

let behavior = "ok";
const seen = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.url === "/v1/models") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ data: [{ id: "llama3.1:8b" }, { id: "qwen2.5:7b" }] })); }
    const j = JSON.parse(body || "{}");
    seen.push({ url: req.url, auth: req.headers.authorization, json: j });
    if (behavior === "strict-format" && j.response_format?.type === "json_object") { res.statusCode = 400; return res.end(JSON.stringify({ error: { message: "'response_format.type' must be 'json_schema' or 'text'" } })); }
    if (behavior === "no-model") { res.statusCode = 404; return res.end(JSON.stringify({ error: { message: "model 'x' not found" } })); }
    const answer = behavior === "think" ? '<think>let me reason about this {not json}</think>{"text":"hello","notes":[]}' : '{"text":"hello","notes":[]}';
    res.setHeader("content-type", "text/event-stream");
    // Split mid-way to prove chunks are reassembled.
    const mid = Math.floor(answer.length / 2);
    for (const piece of [answer.slice(0, mid), answer.slice(mid)]) res.write(`data: ${JSON.stringify({ model: "m", choices: [{ delta: { content: piece } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`);
    res.end();
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/v1`;
test.after(() => server.close());

const configure = (extra = {}) => write("settings", { aiProvider: "local", localBaseUrl: base, localModel: "llama3.1:8b", ...extra });

test("local provider is ready once an address and model are set, and has no web search", () => {
  write("settings", { aiProvider: "local", localBaseUrl: base });
  assert.equal(aiStatus().ready, false);
  configure();
  const st = aiStatus();
  assert.deepEqual([st.ready, st.local, st.webSearch, st.model], [true, true, false, "llama3.1:8b"]);
});

test("runs a task through the local server without a key", async () => {
  configure();
  const r = await tasks.humanize({ text: "hi", profile: {} });
  assert.equal(r.data.text, "hello");
  const call = seen.at(-1);
  assert.equal(call.url, "/v1/chat/completions");
  assert.equal(call.auth, undefined);
  assert.equal(call.json.model, "llama3.1:8b");
});

test("sends a key only when one is set", async () => {
  configure({ localApiKey: "secret" });
  await tasks.humanize({ text: "hi", profile: {} });
  assert.equal(seen.at(-1).auth, "Bearer secret");
});

test("retries without JSON mode for servers that only take json_schema", async () => {
  configure();
  behavior = "strict-format";
  const before = seen.length;
  const r = await tasks.humanize({ text: "hi", profile: {} });
  assert.equal(r.data.text, "hello");
  assert.equal(seen.length - before, 2);
  assert.equal(seen.at(-1).json.response_format, undefined);
  behavior = "ok";
});

test("ignores <think> reasoning before the JSON answer", async () => {
  configure();
  behavior = "think";
  assert.equal((await tasks.humanize({ text: "hi", profile: {} })).data.text, "hello");
  behavior = "ok";
});

test("explains a missing model and an unreachable server", async () => {
  configure();
  behavior = "no-model";
  await assert.rejects(tasks.humanize({ text: "hi", profile: {} }), (e) => e.code === "BAD_MODEL" && /ollama pull/.test(e.message));
  behavior = "ok";
  configure({ localBaseUrl: "http://127.0.0.1:1/v1" });
  await assert.rejects(tasks.humanize({ text: "hi", profile: {} }), (e) => e.code === "NETWORK" && /Ollama/.test(e.message));
});

test("web-search tasks explain that local AI can't do them", async () => {
  configure();
  await assert.rejects(tasks.companyResearch({ company: "Acme", profile: {} }), (e) => e.code === "NO_WEB_SEARCH" && /Local AI/.test(e.message));
});

test("lists installed models, and rejects bad addresses", async () => {
  assert.deepEqual((await listLocalModels(base)).models, ["llama3.1:8b", "qwen2.5:7b"]);
  await assert.rejects(listLocalModels("localhost:11434"), (e) => e.code === "BAD_URL");
  await assert.rejects(listLocalModels("http://127.0.0.1:1/v1"), (e) => e.code === "NETWORK");
});
