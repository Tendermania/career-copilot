// The Inbox view: job alerts and application replies found in your email (read-only).
export function setupInbox({ view, $, $$, esc, api, toast, pageHead, rerender, renderNav, S, save, today, trackJob, fmtDate, ls, STATUS_LABEL }) {
  const count = () => (S.inbox ? S.inbox.jobs.length + S.inbox.updates.length : 0);
  const show = (data) => { S.inbox = data; renderNav(); };
  const load = async () => { try { show(await api("GET", "/api/mail")); } catch { /* the page says so when opened */ } };
  const when = (iso) => fmtDate(String(iso || "").slice(0, 10));
  const WORDS = { applied: "Application received", interviewing: "Interview or next step", offer: "Offer", rejected: "Not moving forward" };
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  const tracked = (u) => {
    const same = S.tracker.items.filter((t) => !t.archived && norm(t.company) === norm(u.company));
    return same.find((t) => u.role && norm(t.role) === norm(u.role)) || same[0];
  };

  async function done(id) {
    try { show(await api("POST", "/api/mail/done", { id })); rerender(); } catch (e) { toast(e.message, "bad"); }
  }

  function applyUpdate(u) {
    let t = tracked(u);
    if (!t) t = trackJob({ id: u.id, company: u.company, title: u.role || "Role not named", url: "", location: "", type: "", salary: "", description: "", source: u.platform || "Email" }, "applied", { platform: u.platform || "", appliedAt: u.kind === "applied" ? u.at.slice(0, 10) : "" });
    // A "we got it" note never moves a later stage back.
    if (u.kind !== "applied" || t.status === "saved") {
      t.status = u.kind;
      (t.history ||= []).push({ status: u.kind, at: u.at });
      t.appliedAt ||= today();
    }
    save("tracker");
    toast(`${t.company}: ${STATUS_LABEL[t.status]}`);
    done(u.id);
  }

  const form = (a, presets) => {
    const id = a?.preset || "gmail";
    const p = presets.find((x) => x.id === id) || presets[0];
    return `<form id="mailForm" autocomplete="off">
      <div class="grid cols-2">
        <div class="field"><label>Email provider</label><select name="preset">${presets.map((x) => `<option value="${x.id}" ${x.id === id ? "selected" : ""}>${esc(x.label)}</option>`).join("")}</select></div>
        <div class="field"><label>Email address</label><input type="email" name="user" value="${esc(a?.user || S.profile.email || "")}" required></div>
        <div class="field"><label id="passLabel">${esc(p.pass)}</label><input type="password" name="pass" placeholder="${a ? "Saved. Leave blank to keep it" : ""}" autocomplete="new-password"></div>
        <div class="field"><label>Check for new mail</label><select name="auto">${[[15, "Every 15 minutes"], [30, "Every 30 minutes"], [120, "Every 2 hours"], [0, "Only when I press Check"]].map(([v, t]) => `<option value="${v}" ${v === (a?.auto ?? 30) ? "selected" : ""}>${t}</option>`).join("")}</select></div>
        <div class="field" id="hostField" ${id === "other" ? "" : "hidden"}><label>IMAP server</label><input type="text" name="host" value="${esc(a?.host || "")}" placeholder="imap.yourprovider.com"></div>
      </div>
      <p class="small muted" id="provNote">${esc(p.note)} ${p.help ? `<a href="${esc(p.help)}" target="_blank" rel="noopener">Open that page ↗</a>` : ""}</p>
      <p class="small muted">The app only reads your inbox: it never sends, moves, deletes or marks anything. Your password is stored in the app's data folder on this computer.</p>
      <div class="row"><button class="btn primary" type="submit">${a ? "Save and check" : "Connect and check"}</button>${a ? `<button class="btn ghost" type="button" id="mailForget">Disconnect</button>` : ""}</div>
    </form>`;
  };

  view("inbox", "Email inbox", (main) => {
    const d = S.inbox;
    main.innerHTML = pageHead("Email inbox", "New openings from the job alerts you subscribe to, and replies about your applications.", d?.account ? `<button class="btn primary" id="mailCheck">${S.ui.mailBusy ? "Checking…" : "Check now"}</button>` : "") + `<div id="mailBody"></div>`;
    const body = $("#mailBody");
    if (!d) { body.innerHTML = `<div class="card empty">Loading…</div>`; load().then(() => S.inbox && rerender()); return; }
    const a = d.account;
    const filter = S.ui.mailFrom || "";
    const sources = [...new Set(d.jobs.map((j) => j.platform))];
    const jobs = sources.includes(filter) ? d.jobs.filter((j) => j.platform === filter) : d.jobs;
    body.innerHTML = `
      ${a ? `<p class="small muted">${esc(a.user)} · ${a.lastCheck ? `last checked ${esc(new Date(a.lastCheck).toLocaleString())}` : "not checked yet"}</p>` : ""}
      ${a?.lastError ? `<div class="notice warn" style="margin-bottom:14px"><div class="grow">${esc(a.lastError)}</div></div>` : ""}
      ${d.updates.length ? `<div class="card" style="margin-bottom:14px"><h2>About your applications</h2>${d.updates.map((u) => `<div class="li-row"><div class="grow"><b>${esc(u.company)}</b> <span class="badge st-chip st-${u.kind}">${WORDS[u.kind]}</span><div class="small">${esc(u.subject)}</div><div class="small muted">${esc(u.from)} · ${when(u.at)}${tracked(u) ? ` · in your tracker as ${esc(STATUS_LABEL[tracked(u).status])}` : " · not in your tracker yet"}</div></div><div class="row"><button class="btn small primary" data-use="${u.id}">${tracked(u) ? "Update tracker" : "Add to tracker"}</button><button class="btn small ghost" data-skip="${u.id}">Dismiss</button></div></div>`).join("")}</div>` : ""}
      ${d.jobs.length ? `<div class="card" style="margin-bottom:14px"><h2>Openings from your alerts (${d.jobs.length})</h2>
        ${sources.length > 1 ? `<div class="pf-filter">${["", ...sources].map((s) => `<button class="pf-chip" data-from="${esc(s)}" aria-pressed="${s === (sources.includes(filter) ? filter : "")}">${esc(s || "All")}</button>`).join("")}</div>` : ""}
        ${jobs.map((j) => `<div class="li-row"><span class="co-icon">${esc((j.company || j.title).charAt(0).toUpperCase())}</span><div class="grow"><b>${esc(j.title)}</b><div class="small muted">${[j.company, j.location, j.platform, when(j.at)].filter(Boolean).map(esc).join(" · ")}</div></div><div class="row"><a class="btn small ghost" href="${esc(j.url)}" target="_blank" rel="noopener">Open ↗</a><button class="btn small" data-job="${j.id}" data-as="saved">Save</button><button class="btn small primary" data-job="${j.id}" data-as="applied">I applied</button><button class="btn small ghost" data-skip="${j.id}" aria-label="Dismiss ${esc(j.title)}">✕</button></div></div>`).join("")}</div>` : ""}
      ${a && !d.jobs.length && !d.updates.length ? `<div class="card empty">Nothing new. Job alerts from LinkedIn, Indeed, Glassdoor and others show up here as they arrive.</div>` : ""}
      ${a ? `<details class="card"><summary>Email connection</summary>${form(a, d.presets)}</details>` : `<div class="card"><h2>Connect your email</h2>${form(null, d.presets)}</div>`}`;

    $("#mailCheck")?.addEventListener("click", check);
    $$("[data-from]", body).forEach((b) => b.addEventListener("click", () => { S.ui.mailFrom = b.dataset.from; rerender(); }));
    $$("[data-skip]", body).forEach((b) => b.addEventListener("click", () => done(b.dataset.skip)));
    $$("[data-use]", body).forEach((b) => b.addEventListener("click", () => applyUpdate(d.updates.find((u) => u.id === b.dataset.use))));
    $$("[data-job]", body).forEach((b) => b.addEventListener("click", () => {
      const j = d.jobs.find((x) => x.id === b.dataset.job);
      trackJob({ id: j.id, company: j.company || "Unknown company", title: j.title, url: j.url, location: j.location, type: "", salary: "", description: "", source: j.platform }, b.dataset.as, { platform: j.platform });
      toast(b.dataset.as === "saved" ? "Saved to your tracker" : "Added to your tracker as applied");
      done(j.id);
    }));
    const f = $("#mailForm");
    f.preset.addEventListener("change", () => {
      const p = d.presets.find((x) => x.id === f.preset.value);
      $("#passLabel").textContent = p.pass;
      $("#provNote").innerHTML = `${esc(p.note)} ${p.help ? `<a href="${esc(p.help)}" target="_blank" rel="noopener">Open that page ↗</a>` : ""}`;
      $("#hostField").hidden = p.id !== "other";
      f.host.value = "";
    });
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(f));
      try { show(await api("POST", "/api/mail/account", { ...v, auto: Number(v.auto) })); } catch (err) { return toast(err.message, "bad"); }
      check();
    });
    $("#mailForget")?.addEventListener("click", async () => {
      if (!confirm("Disconnect this email? The saved password and the list of finds are deleted. Your mail itself is untouched.")) return;
      show(await api("DELETE", "/api/mail/account"));
      rerender();
    });
  });

  async function check() {
    if (S.ui.mailBusy) return;
    S.ui.mailBusy = true;
    rerender();
    try {
      const r = await api("POST", "/api/mail/check");
      show(r);
      toast(r.added ? `${r.added} new find${r.added === 1 ? "" : "s"} in ${r.checked} emails` : `Nothing job-related in ${r.checked} new emails`);
    } catch (e) {
      toast(e.message, "bad");
      await load();
    }
    S.ui.mailBusy = false;
    rerender();
  }

  setInterval(async () => {
    if (!S.inbox?.account?.auto) return;
    const before = count();
    await load();
    if (count() > before) { toast(`${count() - before} new from your email`); if (location.hash.startsWith("#/inbox")) rerender(); }
  }, 60_000);
  return { load, count };
}
