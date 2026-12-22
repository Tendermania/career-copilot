// Connected APIs: every service's keys, how much of each allowance is used, and which key is in use.
export function setupApis({ view, $, esc, api, toast, pageHead, rerender, S, refreshStatus }) {
  const money = (n) => `$${Number(n).toFixed(2)}`;
  const amount = (n, unit) => (unit === "usd" ? money(n) : Number(n).toLocaleString());
  const STATE = { ok: ["good", "Working"], warn: ["warn", "Some keys failing"], bad: ["bad", "Not working"], saved: ["", "Saved, not used yet"], off: ["", "Not connected"] };

  function bar(u, label = "") {
    if (!u) return `<div class="usebar unknown" title="This service doesn't share its usage"><span style="width:0"></span></div>`;
    const { used, total, left, unit } = u;
    const pct = total ? Math.min(100, Math.round(((used ?? total - left) / total) * 100)) : null;
    const parts = [];
    if (used != null) parts.push(`<b>${amount(used, unit)}</b> used`);
    if (total != null) parts.push(`of ${amount(total, unit)}`);
    if (left != null) parts.push(`${parts.length ? "· " : ""}<b>${amount(left, unit)}</b> left`);
    if (u.monthCalls != null && !parts.length) parts.push(`${u.monthCalls} requests sent this month. The plan size shows after the next search`);
    return `<div class="usebar ${pct == null ? "unknown" : pct >= 80 ? "low" : ""}"><span style="width:${pct ?? 0}%"></span></div>
      <div class="small muted">${label}${parts.join(" ")}${unit && unit !== "usd" && (used != null || left != null) ? ` ${unit}` : ""}${u.resetAt ? ` · resets ${new Date(u.resetAt).toLocaleDateString()}` : ""}</div>`;
  }

  const keyRow = (svc, k) => `<li class="keyrow ${k.on ? "" : "is-off"}">
      <code>${esc(k.label)}</code>
      ${k.inUse ? '<span class="badge accent">In use</span>' : k.on ? '<span class="badge">Backup</span>' : '<span class="badge">Off</span>'}
      ${k.fromEnv ? '<span class="badge">.env</span>' : ""}
      <span class="small muted">${k.calls ? `${k.calls} calls this month` : ""}</span>
      <span class="grow"></span>
      ${k.inUse ? "" : `<button class="btn small" data-key="use" data-field="${svc.field}" data-id="${k.id}">Use this one</button>`}
      <button class="btn small ghost" data-key="toggle" data-field="${svc.field}" data-id="${k.id}">${k.on ? "Turn off" : "Turn on"}</button>
      ${k.fromEnv ? "" : `<button class="btn small ghost danger" data-key="delete" data-field="${svc.field}" data-id="${k.id}">Remove</button>`}
      ${k.error ? `<div class="small" style="flex-basis:100%;color:var(--bad)">${esc(k.error)}</div>` : ""}
      ${svc.keys.length > 1 && k.usage && (k.usage.used != null || k.usage.left != null) ? `<div style="flex-basis:100%">${bar(k.usage)}</div>` : ""}
    </li>`;

  const aiChoice = (svc) => {
    if (!svc.provider || !svc.keys.some((k) => k.on)) return "";
    return (S.settingsProvider || "claude") === svc.provider ? '<span class="badge good">Your AI</span>' : `<button class="btn small" data-useai="${svc.provider}">Use as my AI</button>`;
  };

  const card = (svc) => `<div class="card api-card" data-state="${svc.state}">
      <div class="card-head"><h3>${esc(svc.name)}</h3><span class="badge ${STATE[svc.state][0]}">${STATE[svc.state][1]}</span><span class="spacer"></span>${aiChoice(svc)}${svc.help ? `<a class="small" href="${esc(svc.help)}" target="_blank" rel="noopener">Get a key ↗</a>` : ""}</div>
      ${svc.note ? `<p class="small muted" style="margin:0 0 8px">${esc(svc.note)}</p>` : ""}
      ${svc.keys.length ? `${bar(svc.usage)}<ul class="keyrows">${svc.keys.map((k) => keyRow(svc, k)).join("")}</ul>` : ""}
      <form class="row addkeyform" data-add="${svc.field}"><input type="password" autocomplete="off" placeholder="${svc.keys.length ? "Add another key" : "Paste your key"}" aria-label="${esc(svc.name)} key"><button class="btn small">Add</button></form>
    </div>`;

  function draw(box, services) {
    const groups = [...new Set(services.map((s) => s.group))];
    const connected = (g) => services.filter((s) => s.group === g && s.keys.length);
    box.innerHTML = groups.map((g) => {
      const on = connected(g), off = services.filter((s) => s.group === g && !s.keys.length);
      return `<h2 class="api-group">${esc(g)}</h2>${on.length ? `<div class="api-grid">${on.map(card).join("")}</div>` : ""}
        ${off.length ? `<details class="api-more" ${on.length ? "" : "open"}><summary>${on.length ? `Add another ${esc(g.toLowerCase())} service` : "Not connected yet"} (${off.length})</summary><div class="api-grid">${off.map(card).join("")}</div></details>` : ""}`;
    }).join("");
  }

  view("apis", "Connected APIs", async (main) => {
    main.innerHTML = `${pageHead("Connected APIs", "Add as many keys as you like to each service. The one marked In use goes first; when it runs out or is refused, the next one takes over.", `<button class="btn" id="apiCheck">Check now</button>`)}<div id="apiBox"><div class="loading"><div class="spinner"></div>Checking your services…</div></div>
      <p class="small muted" style="margin-top:14px">Usage checks here are free and spend no credits. Keys stay in your data folder. Local AI (Ollama) needs no key: choose its model in <a href="#/settings">Settings</a>.</p>`;
    const box = $("#apiBox");
    let services = [];
    const load = async (force) => {
      try {
        const [r, s] = await Promise.all([api(force ? "POST" : "GET", force ? "/api/apis/check" : "/api/apis"), api("GET", "/api/state/settings")]);
        S.settingsProvider = s.aiProvider;
        services = r.services;
        if (box.isConnected) draw(box, services);
      } catch (e) { box.innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; }
    };
    const act = async (fn, done) => {
      try { await fn(); if (done) toast(done); await refreshStatus(); await load(false); } catch (e) { toast(e.message, "bad"); }
    };
    $("#apiCheck").addEventListener("click", async (e) => { e.target.disabled = true; await load(true); e.target.disabled = false; toast("Checked"); });
    box.addEventListener("click", (e) => {
      const k = e.target.closest("[data-key]");
      if (k) {
        if (k.dataset.key === "delete" && !confirm("Remove this key?")) return;
        act(() => api("POST", `/api/keys/${k.dataset.key}`, { field: k.dataset.field, id: k.dataset.id }));
      }
      const ai = e.target.closest("[data-useai]");
      if (ai) act(() => api("PUT", "/api/state/settings", { aiProvider: ai.dataset.useai }), "Switched");
    });
    box.addEventListener("submit", (e) => {
      e.preventDefault();
      const input = $("input", e.target);
      if (input.value.trim()) act(() => api("POST", "/api/keys/add", { field: e.target.dataset.add, value: input.value }), "Key added");
    });
    await load(false);
  });
}
