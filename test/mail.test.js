import test from "node:test";
import assert from "node:assert/strict";
import { findJobs, findUpdate, tidyUrl } from "../lib/mail.js";

test("job alert: one entry per posting, with company and location", () => {
  const html = `<table><tr><td><a href="https://www.linkedin.com/comm/jobs/view/123?trk=x"><img src="a.png"></a></td>
    <td><a href="https://www.linkedin.com/comm/jobs/view/123?trk=y">Motion Designer</a><p>Northwind &middot; Denver, CO</p></td></tr></table>
    <a href="https://www.linkedin.com/comm/jobs/search?q=a">See all jobs</a>`;
  const jobs = findJobs({ html, from: "jobalerts-noreply@linkedin.com", subject: "Motion designer jobs for you" });
  assert.deepEqual(jobs, [{ title: "Motion Designer", company: "Northwind", location: "Denver, CO", url: "https://www.linkedin.com/jobs/view/123", platform: "LinkedIn" }]);
});

test("job alert in plain text", () => {
  const text = "Animator\nContoso\nRemote\nView job: https://www.indeed.com/viewjob?jk=abc&utm_source=x";
  const [job] = findJobs({ text, from: "alert@indeed.com", subject: "New jobs" });
  assert.equal(job.title, "Animator");
  assert.equal(job.company, "Contoso");
  assert.equal(job.url, "https://www.indeed.com/viewjob?jk=abc");
});

test("ordinary mail with a link is ignored", () => {
  assert.deepEqual(findJobs({ html: '<a href="https://shop.example.com/careers/our-story-2026">Our story</a>', from: "news@shop.example.com", subject: "Weekend sale" }), []);
  assert.equal(tidyUrl("not a url"), "");
});

test("replies about applications are recognised", () => {
  const companies = ["Contoso", "Fabrikam Inc"];
  const no = findUpdate({ from: "talent@contoso.com", fromName: "Contoso Talent", subject: "Your application", text: "Unfortunately we will not be moving forward." }, companies);
  assert.equal(no.kind, "rejected");
  assert.equal(no.company, "Contoso");
  const yes = findUpdate({ from: "sam@fabrikam.com", fromName: "Sam", subject: "Next steps", text: "Could we schedule a call about your availability?" }, companies);
  assert.equal(yes.kind, "interviewing");
  const sent = findUpdate({ from: "jobs-noreply@linkedin.com", fromName: "LinkedIn", subject: "Alex, your application was sent to Tailspin", text: "" }, companies);
  assert.deepEqual([sent.kind, sent.company, sent.known, sent.platform], ["applied", "Tailspin", false, "LinkedIn"]);
  assert.equal(findUpdate({ from: "news@blog.example.com", fromName: "Blog", subject: "How to nail an interview", text: "Tips" }, companies), null);
});
