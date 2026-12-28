// Connected APIs, shown at the top of Settings → AI & data: a tile per service (connected or not, which one is in use);
// picking a tile opens its keys, how much of the allowance is used, and which key goes first.
export function setupApis({ $, esc, api, toast, S, refreshStatus }) {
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
    return (S.settingsProvider || "local") === svc.provider ? '<span class="badge good">Your AI</span>' : `<button class="btn small" data-useai="${svc.provider}">Use as my AI</button>`;
  };

  const card = (svc) => `<div class="card api-card" data-state="${svc.state}">
      <div class="card-head"><h3>${esc(svc.name)}</h3><span class="badge ${STATE[svc.state][0]}">${STATE[svc.state][1]}</span><span class="spacer"></span>${aiChoice(svc)}${svc.help ? `<a class="small" href="${esc(svc.help)}" target="_blank" rel="noopener">Get a key ↗</a>` : ""}</div>
      ${svc.note ? `<p class="small muted" style="margin:0 0 8px">${esc(svc.note)}</p>` : ""}
      ${svc.keys.length ? `${bar(svc.usage)}<ul class="keyrows">${svc.keys.map((k) => keyRow(svc, k)).join("")}</ul>` : ""}
      <form class="row addkeyform" data-add="${svc.field}"><input type="password" autocomplete="off" placeholder="${svc.keys.length ? "Add another key" : "Paste your key"}" aria-label="${esc(svc.name)} key"><button class="btn small">Add</button></form>
    </div>`;

  let services = [];
  let local = null; // { ok, text } from asking the local AI for its models

  async function mount(box, { groups, onChange, onLocal }) {
    const inGroups = (svc) => groups.includes(svc.group);
    const GROUP = { LinkedIn: "Web scraping", Contacts: "Email finding", "Job search": "Job sources" };
    // How much of the allowance is gone: "3 used ........ 97 left of 100".
    const meter = (u) => {
      const { used, total, left, unit } = u || {};
      if (used == null && left == null) return `<span class="usebar unknown"></span><span class="api-num"><span>Plan size not shared</span></span>`;
      const spent = used ?? (total != null ? total - left : null);
      const pct = total && spent != null ? Math.min(100, Math.round((spent / total) * 100)) : null;
      return `<span class="usebar ${pct == null ? "unknown" : pct >= 80 ? "low" : ""}"><span style="width:${pct ? Math.max(3, pct) : 0}%"></span></span>
        <span class="api-num"><span>${spent != null ? `${amount(spent, unit)} used` : ""}</span><span>${left != null ? `${amount(left, unit)} left${total != null ? ` of ${amount(total, unit)}` : ""}` : ""}</span></span>`;
    };
    const tile = ({ id, group, name, inUse, state, status, usage, provider, extra = "" }) => `<div class="api-tile ${S.ui.apiOpen === id ? "open" : ""}" data-tile="${esc(id)}" role="button" tabindex="0" aria-expanded="${S.ui.apiOpen === id}">
        <span class="api-grp">${esc(GROUP[group] || group)}</span>
        <span class="api-head"><span class="api-nm">${state === "ok" || state === "saved" ? '<i class="api-tick">✓</i> ' : ""}${esc(name)}</span>${inUse ? '<span class="api-use">In Use</span>' : ""}</span>
        <span class="api-st ${state}">${esc(status)}</span>${usage === undefined ? extra : meter(usage)}
        ${provider && !inUse ? `<button type="button" class="btn small" data-useai="${esc(provider)}">Mark as active</button>` : ""}</div>`;
    const WORD = { ok: "Connected", warn: "Some keys failing", bad: "Not working", saved: "Key saved", off: "Not connected" };
    const inUse = (svc) => !!svc.provider && S.settingsProvider === svc.provider;

    function draw() {
      // Everything connected is shown; "Add a service" lists the rest of this section's kind.
      const connected = services.filter((s) => s.keys.length || inUse(s));
      const others = services.filter((s) => inGroups(s) && !connected.includes(s));
      const shown = S.ui.apiAll ? [...connected, ...others] : connected;
      const open = services.find((s) => s.field === S.ui.apiOpen);
      const localTile = tile({ id: "local", group: "AI", name: "Local AI", inUse: S.settingsProvider === "local", state: local?.ok ? "ok" : "off", status: local ? (local.ok ? "Connected" : local.text) : "Looking…", provider: local?.ok ? "local" : "", extra: local?.ok ? `<span class="api-model">${esc(local.text)}</span>` : "" });
      box.innerHTML = `<div class="api-row">${localTile}${shown.map((s) => tile({ id: s.field, group: s.group, name: s.name, inUse: inUse(s), state: s.state, status: WORD[s.state], usage: s.keys.length ? s.usage : undefined, provider: s.keys.some((k) => k.on) ? s.provider : "" })).join("")}
          ${others.length || S.ui.apiAll ? `<button type="button" class="api-tile more" data-more>${S.ui.apiAll ? "Show fewer" : `+ Add a service <span class="small muted">${others.length} more</span>`}</button>` : ""}</div>
        ${open ? card(open) : ""}`;
    }
    const load = async (force) => {
      try {
        const [r, s] = await Promise.all([api(force ? "POST" : "GET", force ? "/api/apis/check" : "/api/apis"), api("GET", "/api/state/settings")]);
        S.settingsProvider = s.aiProvider;
        services = r.services;
        if (box.isConnected) draw();
        {
          try {
            const m = await api("POST", "/api/local/models", { baseUrl: s.localBaseUrl });
            local = m.models.length ? { ok: true, text: s.localModel || "Connected" } : { ok: false, text: "No models installed" };
          } catch { local = { ok: false, text: "Not running" }; }
          if (box.isConnected) draw();
        }
      } catch (e) { box.innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; }
    };
    const act = async (fn, done) => {
      try { await fn(); if (done) toast(done); await refreshStatus(); onChange(); } catch (e) { toast(e.message, "bad"); }
    };
    box.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-tile]")) { e.preventDefault(); e.target.click(); } });
    box.addEventListener("click", (e) => {
      const t = !e.target.closest("[data-useai]") && e.target.closest("[data-tile]");
      if (t) {
        if (t.dataset.tile === "local") return onLocal();
        S.ui.apiOpen = S.ui.apiOpen === t.dataset.tile ? "" : t.dataset.tile;
        return draw();
      }
      if (e.target.closest("[data-more]")) { S.ui.apiAll = !S.ui.apiAll; return draw(); }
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
    return { check: () => load(true) };
  }
  return { mount };
}
