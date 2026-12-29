"use strict";
(function (root) {
  const states = new Map();
  const domains = { CANDIDATE: ["candidate-workspace-composer", "candidate-conversation-form"], JOB: ["job-workspace-composer", "job-conversation-form"], PERSONAL: ["personal-conversation-form"], JOB_OVERVIEW: ["job-overview-form"] };
  const operations = { CANDIDATE: "candidate_conversation", JOB: "job_conversation", PERSONAL: "personal_understanding", JOB_OVERVIEW: "job_overview" };
  const tr = (zh, en) => root.document.documentElement.lang.startsWith("en") ? en : zh;
  const uuid = () => root.crypto.randomUUID();
  const attachments = () => root.AriadneConversationAttachments;
  const runtime = state => root.AriadneRuntimeSelection?.resolve(operations[state.domain], root.AriadneRuntimeSelection.scopeFor(operations[state.domain]));
  const identity = state => JSON.stringify(runtime(state));
  const stateFor = domain => [...states.values()].find(state => state.domain === domain);
  const hasInput = state => !!state.input.value.trim() || !!attachments()?.draft?.(state.form)?.files.length;
  const addingInput = state => state.sending && [...state.steers.values()].some(pending => !pending.item && pending.edits === state.edits);
  const scopeKey = state => JSON.stringify([root.localStorage.getItem("ariadne-content-workspace-v1"), state.form.id, root.AriadneRuntimeSelection?.scopeFor(operations[state.domain])]);
  const fileIds = new WeakMap(); let fileCounter = 0;
  function snapshot(state) {
    return { draft: draft(state), queue: state.queue.map(item => ({ ...item, editing: false })),
      lastPrompt: state.lastPrompt || "", running: state.active && state.runningDraft ? { ...state.runningDraft } : null };
  }
  function fingerprint(data) {
    return JSON.stringify(data, (_key, value) => {
      if (value instanceof Blob) { if (!fileIds.has(value)) fileIds.set(value, ++fileCounter); return { file: fileIds.get(value), name: value.name, size: value.size }; }
      return value;
    });
  }
  function remember(state) {
    if (!state.loaded || state.restoring || !root.AriadneComposerDraftStore) return;
    const key = state.storageKey;
    const data = snapshot(state), signature = fingerprint(data);
    if (state.savedFingerprint === signature) return;
    state.savedFingerprint = signature;
    clearTimeout(state.saveTimer);
    const save = () => {
      state.saveTimer = null; state.flushSave = null;
      state.savePending = (state.savePending || 0) + 1;
      state.saves = (state.saves || Promise.resolve()).then(() => root.AriadneComposerDraftStore.save(key, data)).then(() => { state.saveError = false; }, () => {
        state.savedFingerprint = null; state.saveError = true; state.status.textContent = tr("草稿或排队消息暂未保存到本机，请保留当前页面后重试。", "Drafts could not be saved. Keep this page open and retry.");
      }).finally(() => { state.savePending -= 1; });
    };
    state.flushSave = save; state.saveTimer = setTimeout(save, 500);
  }
  async function restore(state) {
    const key = scopeKey(state);
    if (state.storageKey === key && (state.loaded || state.restoring)) return;
    const owner = state.restoreOwner = {};
    state.restoring = true;
    state.status.textContent = "";
    if (state.storageKey !== key) {
      // Flush the old scope before switching; no draft crosses a source/workspace boundary.
      if (state.flushSave) { clearTimeout(state.saveTimer); state.flushSave(); }
      state.storageKey = key; state.loaded = false;
      state.queue = []; state.paused = false; state.lastPrompt = ""; state.pendingPrompt = undefined;
      setDraft(state, { text: "", files: { files: [], consent: false }, options: { web_search: false } });
    }
    try {
      // Returning quickly to A via B must observe A's last pending write.
      if (state.saves) await state.saves;
      if (state.restoreOwner !== owner) return;
      const record = await root.AriadneComposerDraftStore?.load(key);
      if (state.restoreOwner !== owner) return;
      if (scopeKey(state) !== key) { void restore(state); return; }
      const entered = !!state.input.value || hasInput(state);
      if (record?.authority === "UNSENT_USER_DRAFT" && Array.isArray(record.queue)) {
        state.queue = record.queue.filter(item => typeof item?.text === "string" && Array.isArray(item.files?.files)).map(retry);
        if (record.running && (record.running.text?.trim() || record.running.files?.files.length)) state.queue.unshift(retry(record.running));
        if (!entered && record.draft) setDraft(state, retry(record.draft));
        else if (record.draft?.text || record.draft?.files?.files?.length) state.queue.unshift(retry(record.draft));
        state.paused = state.queue.length > 0;
        state.lastPrompt = record.lastPrompt || "";
        if (state.queue.length) state.status.textContent = tr("已恢复未发送消息；排队已暂停，请核对后继续。", "Unsent messages restored. Review and resume the paused queue.");
      }
      // A passive view must not advance the revision or conflict with a writer.
      state.savedFingerprint = entered ? null : fingerprint(snapshot(state));
      state.loaded = true;
    } catch (_) {
      if (state.restoreOwner === owner) state.status.textContent = tr("未能读取已保存草稿，请保留当前内容后重试。", "Saved drafts could not be loaded. Keep your current input and retry.");
    } finally { if (state.restoreOwner === owner) { state.restoring = false; render(state); } }
  }
  const retry = item => ({ ...item, files: { ...item.files, files: item.files?.files || [], consent: false } });
  const needsReview = (state, item) => item.identity !== identity(state) || (item.files.files.length && !item.files.consent);
  function render(state) {
    const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    setText(state.stop, tr("停止", "Stop")); setText(state.steer, tr("立即补充", "Add to current turn")); setText(state.resume, tr("继续排队", "Resume queue"));
    state.steer.title = tr("将这条要求补充到正在进行的回复中", "Add this instruction to the response in progress");
    state.stop.hidden = !state.active;
    state.stop.disabled = !state.active || state.phase === "APPLYING" || state.stopping;
    state.steer.hidden = !state.active;
    state.steer.disabled = !state.ready || state.stopping || !state.input.value.trim() || state.sending;
    if (state.active) {
      const disabled = !hasInput(state) || state.stopping || addingInput(state) || scopeKey(state) !== state.storageKey;
      if (state.send.disabled !== disabled) state.send.disabled = disabled;
      state.send.setAttribute("aria-label", tr("排到下一轮", "Queue next message"));
      state.send.title = tr("排到下一轮 · ⌘⇧Enter 立即补充", "Queue next message · ⌘⇧Enter to add to the current turn");
    } else {
      const allowed = root.JobRadarRuntimeGate?.operationGate?.(operations[state.domain])?.allowed;
      const disabled = allowed === false || !root.AriadneRuntimeSelection?.scopeFor(operations[state.domain]) || state.form.dataset.conversationUnavailable === "true" || !hasInput(state) || !state.loaded;
      if (state.send.disabled !== disabled) state.send.disabled = disabled;
    }
    // Retain queue rows and editors while streaming or typing in the composer.
    // Replacing the list on every event used to detach the focused textarea.
    state.rows ||= new Map();
    for (const [item, ui] of state.rows) if (!state.queue.includes(item)) { ui.row.remove(); state.rows.delete(item); }
    state.queue.forEach((item, index) => {
      let ui = state.rows.get(item);
      if (!ui) {
        const row = document.createElement("li"), text = document.createElement("span"), editor = document.createElement("textarea");
        row.append(text);
        const action = (callback, direction = null) => {
          const button = document.createElement("button"); button.type = "button";
          if (direction) { button.className = "v1-followup-move"; button.dataset.direction = direction; }
          button.onclick = callback; row.append(button); return button;
        };
        const edit = action(() => {
          const index = state.queue.indexOf(item);
          if (needsReview(state, item)) {
            if (hasInput(state)) { state.queue.push(draft(state)); state.paused = true; }
            state.queue.splice(index, 1); setDraft(state, retry(item));
            state.status.textContent = tr("已恢复到输入框，请核对当前模型并重新确认附件传输。", "Restored to the composer. Review the model and confirm attachment transfer.");
            render(state); return;
          }
          item.editing = !item.editing; render(state);
          if (item.editing) editor.focus({ preventScroll: true });
        });
        editor.oninput = () => { item.text = editor.value; setText(text, queueText(item)); remember(state); };
        const up = action(() => { const i = state.queue.indexOf(item); if (i > 0) { [state.queue[i - 1], state.queue[i]] = [item, state.queue[i - 1]]; render(state); } }, "up");
        const down = action(() => { const i = state.queue.indexOf(item); if (i < state.queue.length - 1) { [state.queue[i + 1], state.queue[i]] = [item, state.queue[i + 1]]; render(state); } }, "down");
        const send = action(() => {
          if (item.editing || state.stopping || scopeKey(state) !== state.storageKey) return;
          if (state.active) {
            if (item.identity !== identity(state)) { pauseForReview(state); return; }
            if (item.files.files.length) { state.status.textContent = tr("附带文件的消息请排到下一轮，以完成附件校验与传输确认。", "Send files in the next turn with attachment verification and consent."); return; }
            return steer(state, item);
          } else dispatch(state, state.queue.indexOf(item));
        });
        const remove = action(() => { state.queue.splice(state.queue.indexOf(item), 1); render(state); });
        ui = { row, text, editor, edit, up, down, send, remove }; state.rows.set(item, ui);
      }
      setText(ui.text, queueText(item)); setText(ui.edit, item.editing ? tr("完成", "Done") : tr("编辑", "Edit"));
      ui.editor.setAttribute("aria-label", tr("编辑排队消息", "Edit queued message"));
      if (item.editing) {
        if (ui.editor.value !== item.text) ui.editor.value = item.text;
        if (!ui.editor.parentElement) ui.row.insertBefore(ui.editor, ui.up);
      } else ui.editor.remove();
      ui.up.setAttribute("aria-label", tr("上移消息", "Move message up")); ui.up.disabled = index === 0;
      ui.down.setAttribute("aria-label", tr("下移消息", "Move message down")); ui.down.disabled = index === state.queue.length - 1;
      setText(ui.send, state.active ? tr("立即补充", "Add to current turn") : tr("发送", "Send"));
      ui.send.disabled = !!item.editing || (state.active && (!state.ready || state.sending || state.stopping));
      setText(ui.remove, tr("删除", "Delete"));
      if (state.list.children[index] !== ui.row) state.list.insertBefore(ui.row, state.list.children[index] || null);
    });
    state.list.hidden = !state.queue.length;
    state.resume.hidden = !state.queue.length || state.active || !state.paused;
    remember(state);
  }
  function queueText(item) {
    return (item.text || tr("附件", "Attachments")) + (item.files.files.length ? ` · ${item.files.files.length} ${tr("个附件", "files")}` : "");
  }
  function draft(state) {
    return { text: state.input.value, files: attachments()?.draft?.(state.form) || { files: [], consent: false },
      identity: identity(state), options: root.AriadneAIComposer?.captureOptions?.(state.form) || state.draftOptions || { web_search: false } };
  }
  function setDraft(state, item) {
    state.input.value = item.text; state.input.dispatchEvent(new Event("input", { bubbles: true }));
    attachments()?.setDraft?.(state.form, item.files);
    if (item.options) setOptions(state, item.options);
  }
  function setOptions(state, options) {
    state.draftOptions = options; root.AriadneAIComposer?.restoreOptions?.(state.form, options);
  }
  function pauseForReview(state) {
    state.paused = true;
    state.status.textContent = tr("模型设置已变化，排队已暂停。请编辑消息后重新发送。", "Model settings changed. Queue paused; review the message before sending.");
    render(state);
  }
  function enqueue(state) {
    if (!hasInput(state)) return;
    if (state.input.value.length > 64000) { state.status.textContent = tr("每条消息最多 64000 字符，完整草稿已保留，请缩短后发送。", "Messages support 64000 characters. Your full draft is retained; shorten it before sending."); return; }
    if (state.queue.length >= 16) { state.status.textContent = tr("最多排队 16 条；草稿已保留。", "Queue limit: 16 messages. Your draft is retained."); return; }
    const item = draft(state);
    if (item.files.files.length && !item.files.consent) { state.status.textContent = tr("请先确认排队附件的传输。", "Confirm attachment transfer before queuing."); return; }
    state.queue.push(item); if (item.text.trim()) state.lastPrompt = item.text;
    setDraft(state, { text: "", files: { files: [], consent: false } });
    state.status.textContent = tr("已排到下一轮", "Queued for the next turn"); render(state);
  }
  function dispatch(state, index = 0) {
    if (state.active || !state.loaded || !state.queue[index] || scopeKey(state) !== state.storageKey) return;
    const item = state.queue[index];
    if (item.editing) { state.paused = true; state.status.textContent = tr("请先完成排队消息的编辑，再继续发送。", "Finish editing the queued message before sending."); render(state); return; }
    if (item.identity !== identity(state)) { pauseForReview(state); return; }
    if (item.files.files.length && !item.files.consent) {
      state.paused = true; state.status.textContent = tr("请先确认排队附件的传输。", "Confirm attachment transfer before queuing."); render(state); return;
    }
    const saved = draft(state);
    state.queue.splice(index, 1); state.paused = false;
    setDraft(state, item);
    state.form.requestSubmit(state.send);
    // Domain submission synchronously captures text/files before its first await.
    if (state.active && !saved.text && !saved.files.files.length) setOptions(state, saved.options);
    else if (state.active) setDraft(state, saved);
    else { state.queue.splice(index, 0, item); setDraft(state, saved); state.paused = true; }
    render(state);
  }
  async function command(state, action, text, id = uuid()) {
    const body = JSON.stringify({ token: state.token, id, action, text });
    const send = () => (root.AriadneTransport || root).fetch("/api/conversation-control", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    let response = await send(), result = await response.json();
    // Same command ID: poll an acknowledged pending command without injecting twice.
    if (result.error === "CONTROL_PENDING") { response = await send(); result = await response.json(); }
    if (!response.ok || !result.ok || result.id !== id || result.action !== action) throw new Error(result.error || "CONTROL_FAILED");
    return result;
  }
  // Either the command reply or the stream can arrive first. Only the first
  // accepted receipt owns the matching draft or queued row.
  function acceptSteer(state, { id, text }) {
    const pending = state.steers?.get(id);
    if (!pending || pending.text !== text) return;
    state.steers.delete(id);
    state.lastPrompt = text;
    if (state.runningDraft) state.runningDraft.text += `\n\n${text}`;
    if (pending.item) {
      const index = state.queue.indexOf(pending.item);
      if (index >= 0 && pending.item.text === text) state.queue.splice(index, 1);
    } else if (state.input.value === text && state.edits === pending.edits) {
      state.input.value = ""; state.input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (!state.stopping) state.status.textContent = tr("已追加到当前轮", "Added to the current turn");
  }
  async function steer(state, item = null) {
    const text = item ? item.text : state.input.value;
    if (!state.active || !state.ready || state.sending || state.stopping || !text.trim() || scopeKey(state) !== state.storageKey) return;
    if (text.length + (state.runningDraft?.text.length || 0) + 2 > 64000) { state.status.textContent = tr("本轮累计指令超过 64000 字符，内容已保留，可排到下一轮。", "This turn exceeds 64000 characters. Queue this message for the next turn."); return; }
    if (!item && attachments()?.draft?.(state.form)?.files.length) { state.status.textContent = tr("附带文件请排到下一轮。", "Queue attachments for the next turn."); return; }
    const id = uuid(), token = state.token;
    state.steers.set(id, { item, text, edits: state.edits });
    state.sending = true; render(state);
    try {
      await command(state, "steer", text, id);
      acceptSteer(state, { id, text });
    } catch (_) {
      if (state.steers.has(id) && !state.stopping) state.status.textContent = tr("当前轮已结束或追加未确认；消息已保留，可排到下一轮。", "Steer was not confirmed. Your message is retained for the next turn.");
    }
    finally { if (state.token === token) { state.sending = false; render(state); } }
  }
  function mount(form) {
    if (states.has(form) || !form?.querySelector) return;
    const domain = Object.keys(domains).find(key => domains[key].includes(form.id));
    if (!domain) return;
    const input = form.querySelector("textarea"), send = form.querySelector('button[type="submit"]');
    const bar = document.createElement("div"); bar.className = "v1-followup-actions";
    const button = label => { const node = document.createElement("button"); node.type = "button"; node.textContent = label; node.hidden = true; bar.append(node); return node; };
    const stop = button(tr("停止", "Stop")), steerButton = button(tr("立即补充", "Add to current turn")), resume = button(tr("继续排队", "Resume queue"));
    const status = document.createElement("p"); status.className = "v1-followup-status"; status.setAttribute("role", "status");
    const list = document.createElement("ol"); list.className = "v1-followup-queue"; list.setAttribute("aria-label", tr("下一轮消息", "Queued messages")); list.hidden = true;
    form.before(list); form.append(bar, status);
    const state = { form, input, send, domain, stop, steer: steerButton, resume, status, list, queue: [], active: false, ready: false, paused: false, phase: "IDLE" };
    states.set(form, state);
    form.addEventListener("submit", event => {
      if (!state.loaded || state.stopping || addingInput(state) || scopeKey(state) !== state.storageKey) { event.preventDefault(); event.stopImmediatePropagation(); return; }
      if (state.input.value.length > 64000) { event.preventDefault(); event.stopImmediatePropagation(); state.status.textContent = tr("每条消息最多 64000 字符，完整草稿已保留，请缩短后发送。", "Messages support 64000 characters. Your full draft is retained; shorten it before sending."); return; }
      if (!state.active) return;
      event.preventDefault(); event.stopImmediatePropagation(); enqueue(state);
    }, true);
    state.edits = 0;
    input.addEventListener("input", () => { state.edits += 1; render(state); });
    form.addEventListener("ariadne-attachments-change", () => render(state));
    input.addEventListener("keydown", event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && event.shiftKey && state.active) {
        event.preventDefault(); void steer(state);
      }
      if (event.key === "ArrowUp" && !state.active && !input.value && state.lastPrompt && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault(); input.value = state.lastPrompt; input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (event.key.toLowerCase() === "m" && event.ctrlKey && event.shiftKey && !event.metaKey) {
        event.preventDefault(); form.querySelector(".v1-model-trigger")?.click();
      }
    });
    stop.onclick = async () => {
      if (!state.active || state.phase === "APPLYING") return;
      state.stopping = true; state.paused = true; render(state);
      // Abort immediately also stops preparation and disconnects the owner HTTP request.
      if (state.ready) void command(state, "stop", "").catch(() => {});
      state.controller.abort(); state.status.textContent = tr("已停止；排队消息已暂停。", "Stopped. Queued messages are paused.");
    };
    steerButton.onclick = () => { void steer(state); };
    resume.onclick = () => dispatch(state);
    new MutationObserver(() => render(state)).observe(send, { attributes: true, attributeFilter: ["disabled"] });
    root.JobRadarRuntimeGate?.subscribe?.(() => render(state));
    new MutationObserver(() => render(state)).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
    root.addEventListener("ariadne-runtime-selection", () => { if (scopeKey(state) !== state.storageKey && !state.active) void restore(state); else render(state); });
    root.addEventListener("storage", () => { if (!state.active && scopeKey(state) !== state.storageKey) void restore(state); });
    root.addEventListener("focus", () => { if (!state.active && !state.loaded) void restore(state); });
    render(state);
    void restore(state);
  }
  function recoverDraft(form, edited) {
    const state = states.get(form);
    if (!state?.active || !state.runningDraft) return false;
    // Keep each turn's text and files together. Never add failed files to an
    // unrelated draft, whose transmission the user may already have approved.
    const failed = retry(state.runningDraft);
    if (edited || hasInput(state)) {
      state.queue.unshift(failed);
      state.queuedRetry = true;
    } else {
      state.input.value = failed.text;
      state.input.dispatchEvent(new Event("input", { bubbles: true }));
      setOptions(state, failed.options);
    }
    return true;
  }
  function execution(form, active) {
    mount(form); const state = states.get(form); if (!state) return;
    if (active && !state.active) {
      state.active = true; state.ready = false; state.outcome = null; state.phase = "PREPARING"; state.stopping = false;
      state.queuedRetry = false; state.sending = false; state.steers = new Map();
      if (!state.queue.length) state.paused = false;
      state.status.textContent = "";
      state.token = uuid(); state.controller = new AbortController();
      state.runningDraft = state.pendingPrompt === undefined ? null : { ...draft(state), text: state.pendingPrompt };
      state.pendingPrompt = undefined;
      state.settings = root.AriadneAIComposer?.captureOptions?.(form) || state.draftOptions || { web_search: false };
      if (state.runningDraft) attachments()?.reserve?.(form);
    } else if (!active && state.active) {
      state.active = false; state.ready = false; state.phase = "IDLE";
      state.runningDraft = null;
      if (state.outcome !== true || state.stopping || state.steers.size) {
        state.paused = true;
        if (state.queue.length) state.status.textContent = tr("本轮未完成，排队已暂停；核对后可继续。", "This turn did not finish. Review and resume the paused queue.");
      }
      state.steers.clear();
      state.stopping = false;
      attachments()?.release?.(form, { queued: state.queuedRetry });
      state.send.setAttribute("aria-label", tr("发送", "Send")); state.send.title = tr("发送", "Send");
      if (scopeKey(state) !== state.storageKey) { remember(state); void restore(state); return; }
      const token = state.token;
      setTimeout(() => {
        if (state.active || state.token !== token) return;
        if (state.queue.length && !state.paused) dispatch(state);
        render(state);
      }, 0);
    }
    render(state);
  }
  root.AriadneConversationControl = {
    mount, execution, recoverDraft,
    composerReady(form) { const state = states.get(form); if (!state) return; if (state.draftOptions) root.AriadneAIComposer?.restoreOptions?.(form, state.draftOptions); render(state); },
    optionsChanged(form) { const state = states.get(form); if (!state) return; state.draftOptions = root.AriadneAIComposer?.captureOptions?.(form) || { web_search: false }; remember(state); },
    takenDraft(form, text) { const state = states.get(form); if (state && text.trim()) { state.lastPrompt = text; state.pendingPrompt = text; } },
    outcome(form, ok) { const state = states.get(form); if (state && state.outcome !== false) state.outcome = ok; },
    session(domain) { return stateFor(domain); },
    event(domain, event) {
      if (!["preparing", "model_started", "control_ready", "steer_accepted", "checking", "applying"].includes(event.type)) return;
      const state = stateFor(domain); if (!state) return;
      if (event.type === "preparing") { state.ready = false; state.phase = "PREPARING"; }
      if (event.type === "model_started") state.phase = "RUNNING";
      if (event.type === "control_ready") { state.ready = true; state.phase = "RUNNING"; }
      if (event.type === "steer_accepted") acceptSteer(state, event);
      if (event.type === "checking") { state.ready = false; state.phase = "CHECKING"; }
      if (event.type === "applying") { state.ready = false; state.phase = "APPLYING"; }
      render(state);
    },
  };
  root.addEventListener("beforeunload", event => {
    if ([...states.values()].some(state => state.savePending || state.saveError || state.saveTimer || (!state.loaded && hasInput(state)))) { event.preventDefault(); event.returnValue = ""; }
  });
}(globalThis));
