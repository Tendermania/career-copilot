import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Keep the test's data away from the real data folder. Must be set before the store is imported.
process.env.CC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cc-usage-"));
const { recordCall, usageFor, outOfQuota, keyId } = await import("../lib/usage.js");
const JS = `jsearch:${keyId("test-key")}`;
const { searchJobs } = await import("../lib/jobs.js");

test("quota headers from RapidAPI are kept and reported", () => {
  recordCall("t1", new Headers({ "x-ratelimit-requests-limit": "200", "x-ratelimit-requests-remaining": "150", "x-ratelimit-requests-reset": "86400" }));
  const u = usageFor("t1");
  assert.equal(u.known, true);
  assert.equal(u.limit, 200);
  assert.equal(u.remaining, 150);
  assert.equal(u.used, 50);
  assert.equal(u.monthCalls, 1);
  assert.equal(outOfQuota("t1"), false);
});

test("the free-plan hard limit headers are used when the plain ones are missing", () => {
  recordCall("t2", new Headers({ "x-ratelimit-rapid-free-plan-hard-limit-limit": "100", "x-ratelimit-rapid-free-plan-hard-limit-remaining": "0", "x-ratelimit-rapid-free-plan-hard-limit-reset": "3600" }));
  assert.equal(usageFor("t2").remaining, 0);
  assert.equal(outOfQuota("t2"), true);
});

test("a call with no quota headers only counts locally and never invents numbers", () => {
  recordCall("t3", new Headers({ "content-type": "application/json" }));
  const u = usageFor("t3");
  assert.equal(u.known, false);
  assert.equal(u.remaining ?? null, null);
  assert.equal(u.monthCalls, 1);
});

test("a quota whose reset time has passed is treated as unknown, not as empty", async () => {
  recordCall("t4", new Headers({ "x-ratelimit-requests-limit": "10", "x-ratelimit-requests-remaining": "0", "x-ratelimit-requests-reset": "0" }));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(usageFor("t4").known, false);
  assert.equal(outOfQuota("t4"), false);
});

test("JSearch searches record the headers, and stop calling once the plan is empty", async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ data: [{ job_id: "1", job_title: "Motion Designer", employer_name: "Acme", job_city: "Chicago", job_apply_link: "https://example.com/a", job_description: "motion designer role", job_posted_at_datetime_utc: new Date().toISOString(), apply_options: [{ publisher: "LinkedIn", apply_link: "https://linkedin.com/jobs/1", is_direct: false }] }] }), {
      status: 200,
      headers: { "content-type": "application/json", "x-ratelimit-requests-limit": "200", "x-ratelimit-requests-remaining": "1", "x-ratelimit-requests-reset": "86400" },
    });
  };
  try {
    const s = { rapidApiKey: "test-key", disabledSources: [] };
    const r1 = await searchJobs({ queries: ["motion designer"], sources: ["jsearch"], maxAgeDays: 7 }, s, {});
    assert.equal(r1.status.jsearch.ok, true);
    assert.equal(r1.jobs[0].applyOptions[0].publisher, "LinkedIn");
    assert.equal(usageFor(JS).remaining, 1);

    // The provider then says 0 left: the next search must not spend a request.
    globalThis.fetch = async () => { calls++; return new Response("{}", { status: 429, headers: { "x-ratelimit-requests-limit": "200", "x-ratelimit-requests-remaining": "0", "x-ratelimit-requests-reset": "86400" } }); };
    const r2 = await searchJobs({ queries: ["motion designer"], sources: ["jsearch"], maxAgeDays: 7 }, s, {});
    assert.equal(r2.status.jsearch.ok, false);
    assert.equal(usageFor(JS).remaining, 0);
    const before = calls;
    const r3 = await searchJobs({ queries: ["motion designer"], sources: ["jsearch"], maxAgeDays: 7 }, s, {});
    assert.equal(calls, before, "no request is sent when the plan is out");
    assert.match(r3.status.jsearch.error, /out of requests/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Adzuna is gone and the new free-key sources are listed only as keyed", async () => {
  const { SOURCE_INFO } = await import("../lib/jobs.js");
  assert.equal(SOURCE_INFO.some((x) => x.id === "adzuna"), false);
  for (const id of ["jsearch", "jooble", "findwork", "usajobs"]) assert.equal(SOURCE_INFO.find((x) => x.id === id)?.keyed, true, id);
});
