// LinkedIn search tools (through Apify), and a search box over everything already saved in the app.
export function setupLinkedIn({ view, $, $$, esc, api, toast, pageHead, rerender, S, uid, save, today, trackJob, activeFocus, tailorFor }) {
  const TOOLS = [
    ["jobs", "Jobs", "Search LinkedIn job posts.", [["query", "Job title or keywords", "motion designer"], ["location", "Location", "United States"], ["days", "Posted within", [["7", "Past week"], ["1", "Past 24 hours"], ["30", "Past month"], ["", "Any time"]]], ["remote", "Remote only", "checkbox"]]],
    ["people", "People", "Find recruiters, art directors or anyone else by title.", [["query", "Keywords", "motion design"], ["titles", "Job titles (comma separated)", "Creative Director, Recruiter"], ["location", "Location", ""]]],
    ["employees", "Who works there", "List people at one company, to find who to contact.", [["url", "Company LinkedIn link", "https://www.linkedin.com/company/…"], ["titles", "Only these titles (optional)", "Recruiter, Design Lead"]]],
    ["company", "Company", "Read a company's page: what they do, size, website.", [["url", "Company LinkedIn link", "https://www.linkedin.com/company/…"]]],
    ["posts", "Posts", "Recent posts from a company or a person, handy before reaching out.", [["url", "Company or profile link", "https://www.linkedin.com/…"]]],
    ["profile", "Profile", "Read one person's profile.", [["url", "Profile link", "https://www.linkedin.com/in/…"]]],
  ];
  const results = {}; // kept per tool while the app is open

  const avatar = (name, img) => `<span class="co-icon" style="--hue:${hue(name)}">${esc((name || "?").trim().charAt(0).toUpperCase())}${img && /^https:\/\//.test(img) ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}</span>`;
  const hue = (s) => [...String(s || "")].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const link = (url, text = "Open ↗") => (/^https?:\/\//.test(url || "") ? `<a class="btn small ghost" href="${esc(url)}" target="_blank" rel="noopener">${text}</a>` : "");

  const RENDER = {
    jobs: (j, i) => `<div class="li-row">${avatar(j.company, j.logo)}<div class="grow"><b>${esc(j.title)}</b><div class="small muted">${[j.company, j.location, j.salary, j.postedAt && String(j.postedAt).slice(0, 10), j.applicants && `${j.applicants} applicants`].filter(Boolean).map(esc).join(" · ")}</div>${j.description ? `<details class="small"><summary>Description</summary><p style="white-space:pre-wrap">${esc(j.description)}</p></details>` : ""}</div><div class="row">${link(j.url)}<button class="btn small primary" data-tailor="${i}">Tailor resume</button><button class="btn small" data-save="${i}">Save</button><button class="btn small" data-applied="${i}">I applied</button></div></div>`,
    people: (p, i) => `<div class="li-row">${avatar(p.name, p.photo)}<div class="grow"><b>${esc(p.name)}</b><div class="small muted">${[p.headline, p.location].filter(Boolean).map(esc).join(" · ")}</div></div><div class="row">${link(p.url, "Profile ↗")}<button class="btn small" data-lead="${i}">Add to contacts</button></div></div>`,
    company: (c) => `<div class="li-row">${avatar(c.name, c.logo)}<div class="grow"><b>${esc(c.name)}</b> <span class="small muted">${[c.industry, c.location, c.size && `${c.size}+ people`, c.followers && `${c.followers.toLocaleString()} followers`].filter(Boolean).map(esc).join(" · ")}</span>${c.tagline ? `<div>${esc(c.tagline)}</div>` : ""}<p class="small" style="white-space:pre-wrap">${esc(c.about)}</p></div><div class="row">${link(c.website, "Website ↗")}${link(c.url, "LinkedIn ↗")}</div></div>`,
    posts: (p) => `<div class="li-row"><div class="grow"><div class="small muted">${[p.author, p.at && String(p.at).slice(0, 10), p.likes && `${p.likes} likes`].filter(Boolean).map(esc).join(" · ")}</div><div style="white-space:pre-wrap">${esc(p.text)}</div></div><div class="row">${link(p.url)}</div></div>`,
    profile: (p) => `<div class="li-row">${avatar(p.name, p.photo)}<div class="grow"><b>${esc(p.name)}</b><div class="small muted">${[p.headline, p.location].filter(Boolean).map(esc).join(" · ")}</div><p class="small" style="white-space:pre-wrap">${esc(p.about)}</p>${p.experience?.length ? `<ul class="small">${p.experience.map((x) => `<li>${[x.title, x.company, x.period].filter(Boolean).map(esc).join(" · ")}</li>`).join("")}</ul>` : ""}${p.skills?.length ? `<div class="small muted">${p.skills.map(esc).join(", ")}</div>` : ""}</div><div class="row">${link(p.url, "Profile ↗")}<button class="btn small" data-lead="0">Add to contacts</button></div></div>`,
  };
  RENDER.employees = RENDER.people;

  function addContact(p) {
    const key = (u) => String(u || "").replace(/\/+$/, "").toLowerCase();
    if (S.leads.items.some((l) => p.url && key(l.profileUrl) === key(p.url))) return toast("Already in your contacts");
    S.leads.items.unshift({ id: uid(), name: p.name, title: p.title || p.headline, company: p.company, profileUrl: p.url, location: p.location, relationship: "", status: "new", notes: "", source: "LinkedIn search", createdAt: today() });
    save("leads");
    toast("Added to contacts (Networking)");
  }

  view("linkedin", "LinkedIn", (main) => {
    const tool = S.ui.liTool || "jobs";
    const [, , blurb, fields] = TOOLS.find((t) => t[0] === tool);
    const last = results[tool];
    const preset = { query: tool === "jobs" ? activeFocus().roles?.[0] || "" : "" };
    const field = ([name, label, ph]) => {
      const value = last?.params?.[name] ?? preset[name] ?? (Array.isArray(ph) ? ph[0][0] : "");
      if (ph === "checkbox") return `<label class="check"><input type="checkbox" name="${name}" ${value ? "checked" : ""}>${label}</label>`;
      if (Array.isArray(ph)) return `<div class="field"><label>${label}</label><select name="${name}">${ph.map(([v, t]) => `<option value="${v}" ${value === v ? "selected" : ""}>${t}</option>`).join("")}</select></div>`;
      return `<div class="field"><label>${label}</label><input type="text" name="${name}" value="${esc(value)}" placeholder="${esc(ph)}"></div>`;
    };
    main.innerHTML = `${pageHead("LinkedIn", `Searches public LinkedIn pages through Apify, without signing in to your account. Each search spends a little of your Apify credit (<a href="#/settings?sub=scraping">see usage</a>).`)}
      <div class="tabs" role="tablist">${TOOLS.map(([id, label]) => `<button role="tab" aria-selected="${id === tool}" data-tool="${id}">${label}</button>`).join("")}</div>
      <form class="card" id="liForm"><p class="small muted" style="margin-top:0">${blurb}</p><div class="grid cols-2">${fields.map(field).join("")}
        ${["jobs", "people", "employees", "posts"].includes(tool) ? `<div class="field"><label>How many</label><select name="limit">${[10, 20, 30, 50].map((n) => `<option ${n === (last?.params?.limit || 20) ? "selected" : ""}>${n}</option>`).join("")}</select></div>` : ""}</div>
        <button class="btn primary">Search</button></form>
      <div id="liOut" style="margin-top:14px"></div>`;
    const out = $("#liOut");
    const show = () => {
      const r = results[tool];
      if (!r) return;
      out.innerHTML = r.loading ? `<div class="loading"><div class="spinner"></div>Asking LinkedIn through Apify. This can take a minute or two…</div>`
        : r.error ? `<div class="notice bad"><div class="grow">${esc(r.error)}</div></div>`
        : `<p class="small muted">${r.list.length} result${r.list.length === 1 ? "" : "s"}${r.cached ? ` · saved from ${new Date(r.at).toLocaleDateString()} so no credit was spent <button class="linkbtn" id="liFresh">Search again</button>` : ""}</p>${r.list.length ? `<div class="card li-list">${r.list.map(RENDER[tool]).join("")}</div>` : `<div class="empty">Nothing found. Try broader words.</div>`}`;
    };
    const search = async (params) => {
      results[tool] = { params, loading: true };
      show();
      try {
        const r = await api("POST", `/api/linkedin/${tool}`, params);
        results[tool] = { params, list: r.results, cached: r.cached, at: r.at };
      } catch (e) { results[tool] = { params, error: e.message }; }
      if (out.isConnected) show();
      else if ((S.ui.liTool || "jobs") === tool && location.hash.startsWith("#/linkedin")) rerender();
      else toast("LinkedIn search finished");
    };
    $("#liForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const params = Object.fromEntries(f.entries());
      params.remote = !!params.remote;
      if (params.limit) params.limit = Number(params.limit);
      search(params);
    });
    $$("[data-tool]", main).forEach((b) => b.addEventListener("click", () => { S.ui.liTool = b.dataset.tool; location.hash = `#/linkedin/${b.dataset.tool}`; }));
    out.addEventListener("click", (e) => {
      const r = results[tool];
      if (e.target.id === "liFresh") return search({ ...r.params, fresh: true });
      const b = e.target.closest("[data-save],[data-applied],[data-lead],[data-tailor]");
      if (!b) return;
      if (b.dataset.lead != null) return addContact(r.list[Number(b.dataset.lead)]);
      if (b.dataset.tailor != null) { const x = r.list[Number(b.dataset.tailor)]; return tailorFor({ ...x, applyUrl: x.url }); }
      const j = r.list[Number(b.dataset.save ?? b.dataset.applied)];
      const status = b.dataset.save != null ? "saved" : "applied";
      trackJob({ ...j, id: `li:${j.url || `${j.company}|${j.title}`}`, applyUrl: j.url }, status, { platform: "LinkedIn", logo: j.logo || "" });
      b.textContent = status === "saved" ? "Saved ✓" : "Tracked ✓";
      b.disabled = true;
    });
    show();
  });

  // ---------- Search everything saved in the app (Ctrl+K) ----------
  function matches(query) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (...parts) => { const hay = parts.filter(Boolean).join(" ").toLowerCase(); return words.every((w) => hay.includes(w)); };
    const out = [];
    for (const t of S.tracker.items) if (hit(t.company, t.role, t.location, t.status, t.notes, t.contacts, t.platform, t.source)) out.push({ type: "Application", title: `${t.role} · ${t.company}`, sub: t.status, hash: "#/tracker", q: t.company || t.role });
    for (const r of S.resumes.items) if (hit(r.name, r.text)) out.push({ type: "Resume", title: r.name, sub: "", hash: "#/resumes", resume: r.id });
    for (const l of S.leads.items) if (hit(l.name, l.title, l.company, l.notes)) out.push({ type: "Contact", title: l.name, sub: [l.title, l.company].filter(Boolean).join(" at "), hash: "#/networking" });
    for (const d of S.documents?.items || []) if (hit(d.title, d.name, d.company, d.text, d.content)) out.push({ type: "Document", title: d.title || d.name || "Document", sub: d.company || "", hash: "#/library" });
    for (const a of S.answers?.items || []) if (hit(a.question, a.answer)) out.push({ type: "Answer", title: a.question, sub: "", hash: "#/interests" });
    return out.slice(0, 30);
  }

  function openSearch() {
    if ($("#findAll")) return;
    const dlg = document.createElement("dialog");
    dlg.id = "findAll";
    dlg.innerHTML = `<input type="search" placeholder="Search applications, resumes, contacts, documents, answers…" aria-label="Search everything" autocomplete="off"><div class="find-results"></div>`;
    document.body.appendChild(dlg);
    const input = $("input", dlg), box = $(".find-results", dlg);
    let found = [];
    const go = (m) => {
      dlg.close();
      if (m.resume) { S.ui.resumeSel = m.resume; S.ui.resumeTab = null; S.ui.resTab = "my"; }
      if (m.q) { S.ui.trackerSearch = m.q; S.ui.trackerTab = "all"; S.ui.trackerMonth = ""; S.ui.trackerPlatform = ""; }
      if (location.hash === m.hash) rerender();
      else location.hash = m.hash;
    };
    input.addEventListener("input", () => {
      const q = input.value.trim();
      found = q ? matches(q) : [];
      box.innerHTML = found.map((m, i) => `<button data-i="${i}"><span class="badge">${m.type}</span><b>${esc(m.title)}</b><span class="small muted">${esc(m.sub)}</span></button>`).join("") || (q ? `<p class="muted small">Nothing saved matches.</p>` : `<p class="muted small">Looking for new jobs? Use <a href="#/jobs">Jobs</a> or <a href="#/linkedin">LinkedIn</a>.</p>`);
    });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && found[0]) { e.preventDefault(); go(found[0]); } });
    dlg.addEventListener("click", (e) => { const b = e.target.closest("[data-i]"); if (b) go(found[Number(b.dataset.i)]); else if (e.target === dlg || e.target.closest("a")) dlg.close(); });
    dlg.addEventListener("close", () => dlg.remove());
    dlg.showModal();
    input.dispatchEvent(new Event("input"));
    input.focus();
  }
  $("#findBtn").addEventListener("click", openSearch);
  document.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openSearch(); } });
}
