"use strict";

// The detail pages share one projection. Nothing here invokes a model, modifies
// a Candidate, or treats an analysis as a saved decision.
window.AriadneJobEvidenceUI = (() => {
  const Domain = window.AriadneJobEvidence;
  const byId = id => document.getElementById(id);
  const names = {
    CAPABILITY_GAP: "能力差距", EVIDENCE_GAP: "缺少证明", PRESENTATION_GAP: "表达不清",
    RELEVANCE_GAP: "关联性不足", UNKNOWN: "尚不明确", NEEDS_CLARIFICATION: "需要澄清",
    SUPPORTED: "已有依据", PARTIALLY_SUPPORTED: "部分有依据", UNSUPPORTED: "尚无依据",
    EXISTING_EVIDENCE: "已有依据", POSSIBLE_RELEVANCE: "可能相关", MISSING_EVIDENCE: "缺少证明",
  };
  const tr = text => window.AriadneI18n?.t(text) || text;
  const number = i => String(i).padStart(2, "0");
  function element(tag, label, cls = "") {
    const el = document.createElement(tag);
    if (label != null) el.textContent = label;
    if (cls) el.className = cls;
    return el;
  }
  function literal(tag, text, cls) {
    const el = element(tag, text, cls);
    el.dataset.i18n = "off";
    return el;
  }
  function button(text, click) {
    const el = element("button", text, "v1-edit-text-action");
    el.type = "button";
    el.addEventListener("click", click);
    return el;
  }
  function line(...items) {
    const el = element("div", null, "v1-edit-actions evidence-tools");
    el.append(...items);
    return el;
  }
  function link(text, page, params) {
    const a = literal("a", text, "evidence-link");
    a.target = "_top";
    a.href = "/" + page + "-detail.html?" + new URLSearchParams(params);
    return a;
  }
  function field(label, control) {
    const el = element("label", label, "v1-edit-field");
    el.append(control);
    return el;
  }
  function option(value, label, userContent = false) {
    const el = (userContent ? literal : element)("option", label);
    el.value = value;
    return el;
  }
  function reveal(node) {
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: "nearest" });
  }
  const small = text => element("small", text, "evidence-caption");
  const prompt = "请逐条对照任职要求，指出哪些经历和原件能提供依据，区分能力、证明、表达和相关性问题。列出不确定之处，并给出可执行的下一步。";
  const target = new URLSearchParams(location.search).get("requirement");
  const plan = byId("job-plan"), reverse = byId("candidate-related-jobs");
  const host = byId("job-requirements"), notice = byId("job-plan-message");
  let revision = null, current = null, card = null, epoch = 0, pending = false, targeted = false;
  let form, text, gap, requirement, editing, opener, actionDraft, draftNotice;
  let actionBase = null, staleDraft = false;
  const expanded = new Set();

  function inform(message, error = false) {
    if (!notice) return;
    notice.textContent = message;
    notice.classList.toggle("error", error);
    notice.hidden = !message;
    if (error) notice.scrollIntoView({ block: "nearest" });
  }

  function drawReverse(state) {
    const rows = Domain.related(state, card.context, card.item);
    reverse.hidden = !rows.length;
    const host = byId("candidate-requirements");
    host.replaceChildren();
    for (const { job, row, evidence } of rows) {
      const entry = element("div", null, "evidence-entry");
      const title = [job.payload.company, job.payload.title].filter(Boolean).join(" · ");
      const destination = link(title, "job", { job: job.context_id, requirement: row.requirement.requirement_id });
      entry.append(destination, small(evidence.changed ? "资料有更新，待核对" : evidence.link ? "手动关联" : "AI 建议"),
        literal("p", number(row.number) + "  " + row.requirement.detail));
      host.append(entry);
    }
  }

  function drawEvidence(row, evidence, files) {
    const { record, changed, link: saved, suggested } = evidence;
    const { content, card } = record;
    const item = element("div", null, "evidence-entry");
    const title = [content.title, content.subtitle, content.time].filter(Boolean).join(" · ") || tr("个人资料");
    const tools = line();
    const label = changed ? "资料有更新，待核对" : saved && suggested ? "手动关联 · AI 引用" : saved ? "手动关联" : "AI 建议";
    item.append(card ? link(title, "candidate", { ...card, from: "requirement" }) : literal("strong", title), small(label));
    if (record.layer === "working") item.append(small("未确认的资料"));
    if (content.item_type === "PERSONAL_MEMORY") item.append(small("个人记忆"));
    if (content.summary && content.summary !== content.title) item.append(literal("p", content.summary));
    for (const fact of content.facts || []) if (fact.value) item.append(literal("p", fact.value));
    for (const id of record.source_ids) {
      const file = files.get(id);
      if (!file || file.material_type !== "CANDIDATE") continue;
      const open = button(file.filename, () => window.AriadneCardFiles.preview(file, { viewOnly: true }));
      open.dataset.i18n = "off";
      open.classList.add("evidence-file");
      tools.append(open);
    }
    if (record.source_ids.length && !tools.childElementCount) item.append(small("原件暂不可用"));
    if (card && (changed || !saved)) tools.append(button(changed ? "确认新版本" : "保存关联",
      () => mutate({ type: "link", identity: record.identity, requirement_id: row.requirement.requirement_id })));
    if (saved) tools.append(button("解除关联", () => mutate({ type: "unlink", id: saved.link_id })));
    if (tools.childElementCount) item.append(tools);
    return item;
  }

  function drawRequirement(row, state, files) {
    const { label, detail, requirement_id: id } = row.requirement;
    const block = element("details", null, "evidence-requirement");
    const summary = element("summary");
    const title = element("span", null, "evidence-title");
    if (label !== detail && !(label.endsWith("…") && detail.startsWith(label.slice(0, -1)))) title.append(literal("small", label));
    title.append(literal("span", detail));
    const count = element("span", null, "evidence-count");
    count.append(element("span", "关联资料"), element("span", String(row.evidence.size)));
    summary.append(element("span", number(row.number), "evidence-number"), title, count);
    block.append(summary);
    const body = element("div", null, "evidence-body");
    for (const finding of row.findings) {
      const item = element("div", null, "evidence-entry");
      item.append(small("AI 建议"), element("strong", names[finding.gap_type || finding.assessment]), literal("p", finding.explanation));
      if (finding.uncertainty) item.append(literal("p", finding.uncertainty, "evidence-caption"));
      if (finding.gap_type) item.append(line(button("为此添加行动", event => openForm(event, row, finding.gap_type))));
      body.append(item);
    }
    for (const evidence of row.evidence.values()) body.append(drawEvidence(row, evidence, files));
    const choices = state.candidates.choices.filter(record => !row.evidence.has(record.identity));
    const tools = line();
    if (choices.length) {
      const select = element("select");
      select.setAttribute("aria-label", "选择个人资料");
      select.append(option("", "选择个人资料"));
      for (const { identity, content } of choices) {
        select.append(option(identity, [content.title, content.subtitle, content.time].filter(Boolean).join(" · "), true));
      }
      const add = button("关联", () => mutate({ type: "link", identity: select.value, requirement_id: id }));
      add.disabled = true;
      select.onchange = () => { add.disabled = !select.value; };
      tools.append(select, add);
    } else if (!row.evidence.size) {
      const add = element("a", "前往整理个人资料", "evidence-link");
      add.href = "/personal-information.html";
      add.target = "_top";
      tools.append(add);
    }
    if (!row.findings.some(f => f.gap_type)) tools.append(button("添加行动", event => openForm(event, row)));
    body.append(tools);
    block.append(body);
    block.dataset.requirement = id;
    if (target === id && !targeted) expanded.add(id);
    block.open = expanded.has(id);
    block.ontoggle = () => {
      if (!block.isConnected) return;
      if (block.open) expanded.add(id);
      else expanded.delete(id);
    };
    return block;
  }

  // A half-written action uses the same unsent, versioned repository as the
  // card editor. Its base is just this action and job, never a list position.
  function actionStamp(id) {
    const item = current.jobs[0].plan?.actions.find(a => a.action_id === id);
    return JSON.stringify([revision.revision_id, id || null, item?.updated_at || null]);
  }

  function captureAction() {
    if (!actionDraft || form.hidden || staleDraft) return;
    actionDraft.send(text.value || editing ? { id: editing, base: actionBase, text: text.value,
      gap_type: gap.value, requirement_id: requirement.value } : null);
  }

  async function restoreAction() {
    const edit = window.AriadneDetailEdit, status = byId("job-action-draft");
    draftNotice = edit.notifier(status);
    try {
      actionDraft = await edit.openDraft("action", [revision.context_id], draftNotice);
      const draft = actionDraft.data;
      if (!draft || !form.hidden) return;
      if (typeof draft.text !== "string" || !Domain.gaps.includes(draft.gap_type)) throw Error("WORKSPACE_DRAFT_INVALID");
      if (draft.base !== actionStamp(draft.id)) {
        staleDraft = true;
        draftNotice("stale");
        const detail = element("details");
        detail.append(element("summary", "查看旧草稿"), literal("p", draft.text),
          line(button("放弃旧草稿", () => {
            staleDraft = false;
            actionDraft.send(null);
            if (!form.hidden) captureAction();
          })));
        status.append(detail);
        return;
      }
      editing = draft.id;
      actionBase = draft.base;
      text.value = draft.text;
      gap.value = draft.gap_type;
      requirement.value = draft.requirement_id;
      form.hidden = false;
      draftNotice("restored");
    } catch {
      actionDraft = null;
      draftNotice("unavailable");
    }
  }

  function initializeForm() {
    form = byId("job-action-form");
    text = byId("job-action-text");
    text.maxLength = Domain.MAX_TEXT;
    gap = byId("job-action-gap");
    requirement = byId("job-action-requirement");
    for (const key of Domain.gaps) gap.append(option(key, names[key]));
    form.addEventListener("input", captureAction);
    form.addEventListener("change", event => { if (event.target.tagName === "SELECT") captureAction(); });
    byId("job-action-add").onclick = event => openForm(event);
    byId("job-action-cancel").onclick = () => closeForm();
    byId("job-plan-ask").onclick = () => {
      const input = byId("job-conversation-input");
      const consent = byId("job-ai-pane").querySelector(".v1-conversation-entry:not([hidden]) button");
      if (consent) { reveal(consent); return; }
      if (!input.value && !input.disabled && !input.readOnly) {
        input.value = tr(prompt);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      } else inform("请先处理对话框中的内容。");
      reveal(input);
    };
    form.onsubmit = event => {
      event.preventDefault();
      if (!text.value.trim()) { text.focus(); return; }
      if (actionBase !== actionStamp(editing) || (actionDraft && !actionDraft.isCurrent())) {
        inform("未保存，职位或关联资料可能已更新，请重新打开。", true);
        return;
      }
      mutate({ type: "action", id: editing, text: text.value, gap_type: gap.value, requirement_id: requirement.value });
    };
  }

  function openForm(event, row = null, type = "UNKNOWN", initial = "", id = null) {
    if (!form.hidden && text.value.trim()) {
      inform("请先保存或取消正在编辑的行动。");
      reveal(text);
      return;
    }
    inform("");
    opener = event.currentTarget;
    editing = id;
    actionBase = actionStamp(id);
    text.value = initial;
    gap.value = type;
    requirement.value = row?.requirement.requirement_id || "";
    form.hidden = false;
    text.focus({ preventScroll: true });
    form.scrollIntoView({ block: "center" });
  }

  function closeForm() {
    if (actionDraft && !staleDraft) actionDraft.send(null);
    actionBase = null;
    form.hidden = true;
    form.reset();
    editing = null;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    else byId("job-action-add").focus({ preventScroll: true });
    opener = null;
  }

  function drawActions(job) {
    const actions = byId("job-actions"), suggestions = byId("job-suggestions");
    byId("job-action-count").textContent = job.actions.filter(a => a.done).length + " / " + job.actions.length;
    actions.replaceChildren();
    for (const action of job.actions) {
      const row = element("div", null, "evidence-action");
      row.dataset.action = action.action_id;
      const check = element("input");
      check.type = "checkbox";
      check.checked = action.done;
      check.onchange = async () => {
        if (!await mutate({ type: "check", id: action.action_id, done: check.checked })) check.checked = action.done;
      };
      const label = element("label");
      label.append(check, literal("span", action.text));
      row.append(label);
      const tools = line(small(names[action.gap_type]));
      if (action.row) {
        const ref = button(number(action.row.number) + "  " + action.row.requirement.detail, () => goTo(action.row.requirement.requirement_id));
        ref.classList.add("evidence-ref");
        ref.dataset.i18n = "off";
        tools.append(ref);
      } else if (action.requirement) tools.append(small("原要求已变更"));
      tools.append(button("编辑", event => openForm(event, action.row, action.gap_type, action.text, action.action_id)),
        button("移除", () => mutate({ type: "remove", id: action.action_id })));
      row.append(tools);
      actions.append(row);
    }
    suggestions.replaceChildren();
    if (job.outdated) suggestions.append(small("职位或资料已更新，请重新分析。"));
    for (const item of job.recommendations) {
      if (job.actions.some(action => action.text === item.text.trim())) continue;
      const entry = element("div", null, "evidence-entry");
      entry.append(small("AI 建议"), small(names[item.evidence_state]), literal("p", item.text),
        line(button("加入清单", event => openForm(event, null, "UNKNOWN", item.text))));
      suggestions.append(entry);
    }
    for (const link of job.orphaned) {
      const entry = element("div", null, "evidence-entry");
      entry.append(small("要求或资料已移除，关联失效"), literal("p", link.requirement.detail),
        line(button("解除关联", () => mutate({ type: "unlink", id: link.link_id }))));
      suggestions.append(entry);
    }
    const previous = requirement.value;
    requirement.replaceChildren(option("", "整个职位"));
    for (const row of job.rows) requirement.append(option(row.requirement.requirement_id, number(row.number) + "  " + row.requirement.detail, true));
    if (job.rows.some(r => r.requirement.requirement_id === previous)) requirement.value = previous;
  }

  function goTo(id) {
    const block = [...host.children].find(child => child.dataset.requirement === id);
    if (!block) { inform("原要求已变更"); return; }
    block.open = true;
    expanded.add(id);
    const heading = block.querySelector("summary");
    heading.focus({ preventScroll: true });
    block.scrollIntoView({ block: "start" });
  }

  function runtimeChanged() {
    if (plan) byId("job-plan-ask").hidden = window.AriadneProduct?.agent_ready === false || byId("job-ai-pane").classList.contains("hidden") || byId("job-conversation-input").disabled;
  }

  async function withDatabase(fn) {
    const db = await window.AriadneTruthPersistence.openDatabase();
    try { return await fn(db); } finally { db.close(); }
  }

  async function refresh() {
    const token = ++epoch;
    if (!revision && !card) return;
    try {
      const state = await withDatabase(db => Domain.read(db, revision?.context_id));
      if (token !== epoch) return;
      if (card) { drawReverse(state); return; }
      const job = state.jobs[0];
      if (job?.revision.revision_id !== revision.revision_id) throw Error("JOB_PLAN_CONFLICT");
      const first = !form;
      if (first) initializeForm();
      const files = new Map(window.AriadneFileLibrary.entries(state.sources).map(file => [file.id, file]));
      const blocks = job.rows.map(row => drawRequirement(row, state, files));
      host.classList.remove("v1-requirement-list");
      host.classList.add("evidence-list");
      host.replaceChildren(...blocks);
      drawActions(job);
      current = state;
      if (first) await restoreAction();
      if (token !== epoch) return;
      byId("job-action-add").disabled = false;
      plan.hidden = false;
      runtimeChanged();
      if (target && !targeted) { targeted = true; goTo(target); }
    } catch (error) {
      if (token !== epoch) return;
      if (card) {
        reverse.hidden = false;
        byId("candidate-requirements").replaceChildren(small("关联资料读取失败，请重新打开。"));
      } else {
        current = null;
        plan.hidden = false;
        byId("job-suggestions").replaceChildren();
        byId("job-actions").replaceChildren();
        byId("job-action-add").disabled = true;
        byId("job-plan-ask").hidden = true;
        if (host.classList.contains("evidence-list")) host.replaceChildren(...revision.payload.requirements.map(r => literal("p", r.detail)));
        inform(error.message === "JOB_PLAN_CONFLICT" ? "职位有更新，请重新打开。" : "关联资料读取失败，请重新打开。", true);
      }
    }
  }

  async function mutate(change) {
    if (!current || pending) return false;
    if (editing && change.id === editing && ["remove", "check"].includes(change.type)) {
      inform("请先保存或取消正在编辑的行动。");
      reveal(text);
      return false;
    }
    pending = true;
    const active = document.activeElement;
    const expandedId = active?.closest("[data-requirement]")?.dataset.requirement;
    const task = active?.closest("[data-action]")?.dataset.action;
    const wasCheck = active?.type === "checkbox";
    try {
      await withDatabase(db => Domain.save(db, current, change));
      inform("");
      if (change.type === "action") {
        closeForm();
        await actionDraft?.flush();
      }
      await refresh();
      if (expandedId) [...host.children].find(node => node.dataset.requirement === expandedId)?.querySelector("summary")?.focus({ preventScroll: true });
      if (task) {
        const row = [...byId("job-actions").children].find(node => node.dataset.action === task);
        (row?.querySelector(wasCheck ? "input" : "button") || byId("job-action-add")).focus({ preventScroll: true });
      }
      return true;
    } catch (error) {
      const message = error.message === "JOB_PLAN_DUPLICATE" ? "清单中已有相同内容。" : error.message === "JOB_PLAN_TEXT_INVALID"
        ? "请填写不超过 2000 字的行动。" : "未保存，职位或关联资料可能已更新，请重新打开。";
      inform(message, true);
      return false;
    } finally { pending = false; }
  }

  window.addEventListener("pageshow", event => { if (event.persisted) refresh(); });
  return Object.freeze({
    job(value) { revision = value; refresh(); },
    candidate(context, item) { card = { context, item }; refresh(); },
    refresh, runtimeChanged,
  });
})();
