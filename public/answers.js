// Part of the "Interests & voice" section: drafts for personal application questions, and facts about you.
// (Writing samples and the voice guide live in the same section, drawn by app.js.)
export function setupAnswers({ $, $$, esc, api, toast, rerender, S, uid, save, today, activeResume, jobPickerHTML, hasJob, jobForAI, fmtDate }) {
  const PROMPTS = [
    "How did you get into this work?",
    "A project you're proud of, and your part in it?",
    "When did something go wrong, and what did you do?",
    "How do you take feedback and revisions?",
    "How do you work with a team or a client?",
    "Which tools do you know best, and how did you learn them?",
    "What are you looking for next?",
    "What do you do outside work?",
    "When can you start, and which hours or places work?",
  ];
  const draft = { question: "", length: "short", useJob: false };
  let busy = "";

  const facts = () => (S.profile.facts ||= []);

  async function ai(label, task, body) {
    busy = label;
    rerender();
    try {
      await save("profile", true);
      return await api("POST", `/api/ai/${task}`, body);
    } catch (e) {
      toast(e.code === "NO_API_KEY" ? "Add an AI key in Settings first (or pick a local Ollama model)." : e.message, "bad");
      return null;
    } finally {
      busy = "";
      if (location.hash.startsWith("#/interests")) rerender();
    }
  }

  /** The two cards: "Ask a question" with the saved answers, and "About me". */
  function cards() {
    const saved = S.answers.items;
    const last = S.ui.answer;
    const asked = new Set(facts().map((f) => f.q));
    // Answers saved under the earlier, longer wording count for the short one.
    if (asked.has("What is a project you're proud of, and what exactly did you do on it?")) asked.add(PROMPTS[1]);
    if (asked.has("When can you start, and what hours or locations work for you?")) asked.add("When can you start, and which hours or places work?");
    if (asked.has("Tell me about a time something went wrong and how you handled it.")) asked.add(PROMPTS[2]);
    const ask = `<div class="card"><h2>Ask a question</h2>
        <p class="small muted">Paste a question from an application, like “Why do you want to work here?”</p>
        <div class="field ask-q"><textarea id="ansQ" style="min-height:70px" placeholder="Why are you a good fit for this role?">${esc(draft.question)}</textarea></div>
        <div class="row ask-row">
          <div class="ask-len"><label for="ansLen">Length</label><select id="ansLen">${[["short", "A few sentences"], ["medium", "One or two paragraphs"], ["long", "Detailed"]].map(([v, t]) => `<option value="${v}" ${draft.length === v ? "selected" : ""}>${t}</option>`).join("")}</select></div>
          <label class="check ask-check"><input type="checkbox" id="ansUseJob" ${draft.useJob ? "checked" : ""}>About a specific job</label>
          <span class="grow"></span>
          <button class="btn primary" id="ansGo" ${busy ? "disabled" : ""}><span class="ai-dot"></span>${busy === "answer" ? "Writing…" : "Draft my answer"}</button>
        </div>
        ${draft.useJob ? `<div style="margin-top:12px">${jobPickerHTML("ans", { compact: true })}</div>` : ""}
        ${last ? `<div class="answer-out"><textarea id="ansText" class="tall">${esc(last.answer)}</textarea>
          <div class="row"><button class="btn small primary" id="ansSave">Save this answer</button><button class="btn small" id="ansCopy">Copy</button></div>
          ${last.missing?.length ? `<div class="notice info small"><div class="grow"><b>To make this more like you, answer:</b><ul>${last.missing.map((q) => `<li><button class="link" data-fact-add="${esc(q)}">${esc(q)}</button></li>`).join("")}</ul></div></div>` : ""}</div>` : ""}
      </div>
      <div class="card"><h2>Saved answers (${saved.length})</h2>
        ${saved.length ? `<input type="search" id="ansFind" placeholder="Search your answers…" aria-label="Search saved answers">${saved.map((a) => `<details class="qa" data-qa="${a.id}"><summary>${esc(a.question)}<span class="small muted">${fmtDate(a.savedAt)}</span></summary><textarea data-ans="${a.id}" class="tall" aria-label="Answer">${esc(a.answer)}</textarea><div class="row end"><button class="btn small" data-ans-copy="${a.id}">Copy</button><button class="btn small ghost danger" data-ans-del="${a.id}">Delete</button></div></details>`).join("")}` : `<p class="small muted">Answers you save are kept here, ready to copy into the next application.</p>`}
      </div>`;
    const about = `<div class="card"><h2>About me</h2>
        <p class="small muted">Short, honest, unpolished answers work best. Your <a href="#/profile">profile</a> and <a href="#/resumes">resume</a> are used too.</p>
        ${facts().map((f) => `<div class="field"><div class="label-row"><label class="q" for="f_${f.id}">${esc(f.q)}</label><button class="link danger" data-fact-del="${f.id}">Remove</button></div><textarea id="f_${f.id}" data-fact="${f.id}" style="min-height:60px">${esc(f.a)}</textarea></div>`).join("")}
        <div class="chips prompts">${PROMPTS.filter((q) => !asked.has(q)).map((q) => `<button class="chip" data-fact-add="${esc(q)}">+ ${esc(q)}</button>`).join("")}</div>
        <div class="row" style="flex-wrap:nowrap;margin-top:10px"><input type="text" id="factOwn" class="grow" placeholder="Or add your own question or topic" aria-label="Your own question or topic"><button class="btn" id="factOwnAdd">Add</button></div>
      </div>`;
    return { ask, about };
  }

  function bind(main) {
    const p = S.profile;
    const saved = S.answers.items;
    const last = S.ui.answer;
    $("#ansQ").addEventListener("input", (e) => { draft.question = e.target.value; });
    $("#ansLen").addEventListener("change", (e) => { draft.length = e.target.value; });
    $("#ansUseJob").addEventListener("change", (e) => { draft.useJob = e.target.checked; rerender(); });
    $("#ansGo").addEventListener("click", async () => {
      const question = draft.question.trim();
      if (!question) return toast("Type or paste the question first.", "bad");
      if (draft.useJob && !hasJob()) return toast("Pick a job or paste its description first.", "bad");
      const r = await ai("answer", "answerQuestion", { question, length: draft.length, job: draft.useJob ? jobForAI() : null, resume: activeResume() || null, previous: saved.slice(0, 12).map(({ question: q, answer }) => ({ question: q, answer })) });
      if (r) { S.ui.answer = { question, ...r.data }; rerender(); }
    });
    $("#ansText")?.addEventListener("input", (e) => { last.answer = e.target.value; });
    $("#ansCopy")?.addEventListener("click", () => copy(last.answer));
    $("#ansSave")?.addEventListener("click", () => {
      saved.unshift({ id: uid(), question: last.question, answer: last.answer, savedAt: today() });
      save("answers");
      S.ui.answer = null;
      draft.question = "";
      toast("Saved");
      rerender();
    });
    $("#ansFind")?.addEventListener("input", (e) => {
      const q = e.target.value.toLowerCase();
      $$("[data-qa]", main).forEach((el) => { const a = saved.find((x) => x.id === el.dataset.qa); el.hidden = !`${a.question} ${a.answer}`.toLowerCase().includes(q); });
    });
    $$("[data-ans]", main).forEach((el) => el.addEventListener("input", () => { saved.find((x) => x.id === el.dataset.ans).answer = el.value; save("answers"); }));
    $$("[data-ans-copy]", main).forEach((b) => b.addEventListener("click", () => copy(saved.find((x) => x.id === b.dataset.ansCopy).answer)));
    $$("[data-ans-del]", main).forEach((b) => b.addEventListener("click", () => {
      if (!confirm("Delete this saved answer?")) return;
      S.answers.items = saved.filter((x) => x.id !== b.dataset.ansDel);
      save("answers");
      rerender();
    }));
    const addFact = (q) => {
      let f = facts().find((x) => x.q === q);
      if (!f) { f = { id: uid(), q, a: "" }; facts().push(f); save("profile"); rerender(); }
      $(`#f_${f.id}`)?.focus();
    };
    $$("[data-fact-add]", main).forEach((b) => b.addEventListener("click", () => addFact(b.dataset.factAdd)));
    $("#factOwnAdd").addEventListener("click", () => { const q = $("#factOwn").value.trim(); if (q) addFact(q); });
    $$("[data-fact]", main).forEach((el) => el.addEventListener("input", () => { facts().find((x) => x.id === el.dataset.fact).a = el.value; save("profile"); }));
    $$("[data-fact-del]", main).forEach((b) => b.addEventListener("click", () => {
      const f = facts().find((x) => x.id === b.dataset.factDel);
      if (f.a.trim() && !confirm("Remove this question and your answer to it?")) return;
      p.facts = facts().filter((x) => x.id !== f.id);
      save("profile");
      rerender();
    }));
  }

  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast("Copied"); } catch { toast("Couldn't copy. Select the text and press Ctrl+C.", "bad"); }
  }

  return { cards, bind };
}
