"use strict";
(function (root) {
  const CONTRACT = "ariadne-conversation-attachments-v1", MAX_BYTES = 30000000;
  const TYPES = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", txt: "text/plain", md: "text/markdown", markdown: "text/markdown" };
  const FORMS = { "candidate-workspace-composer": "CANDIDATE", "candidate-conversation-form": "CANDIDATE", "job-workspace-composer": "JOB", "job-conversation-form": "JOB", "personal-conversation-form": "PERSONAL", "job-overview-form": "JOB_OVERVIEW" };
  const controllers = new Map(), pending = new Map();
  const history = new WeakMap(), metadata = new Map();
  const tr = (zh, en) => root.document?.documentElement.lang?.startsWith("en") ? en : zh;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const requestId = (r) => r.turn?.execution_id || r.request_id;
  const providerName = (runtime) => runtime?.provider === "codex" ? "Codex" : runtime?.provider || "当前模型";
  const attachmentLabel = (files) => files.every((file) => /\.(png|jpe?g)$/i.test(file.name)) ? `${files.length} 张图片` : `${files.length} 个附件`;
  function setStatus(state, stage, copy) {
    state.status.dataset.stage = stage;
    state.status.textContent = copy;
  }
  function errorCopy(error) {
    const code = String(error?.code || error?.message || error);
    if (/docx_complex/.test(code)) return "这个 Word 文件含暂不能完整读取的图表或嵌入对象，请导出为 PDF 后重试。";
    if (/docx_/.test(code)) return "Word 文件无法完整读取，请确认是未加密的 DOCX，或导出为 PDF 后重试。";
    if (/attachment_content_limit/.test(code)) return "附件展开后内容过多（合计最多 48 张图片或 PDF 页、12 万字），请分批发送；没有截断发送。";
    if (/attachment_image_invalid_or_too_large/.test(code)) return "图片无法读取，或超过模型单张图片 20 MB 的传输限制，请压缩图片后重试。";
    if (/attachment_pdf/.test(code)) return "PDF 无法完整转为页面图片，请确认文件未加密且可以打开，再重试。";
    if (/attachment_/.test(code)) return "附件未发送成功，请检查格式、总大小与传输确认后重试；已选附件保留。";
    return null;
  }
  function validateFiles(files) {
    if (files.length > 4 || files.reduce((n, f) => n + f.size, 0) > MAX_BYTES) throw Error("每轮最多 4 个附件，单个及合计最大 30 MB。");
    for (const file of files) if (!file.size || !TYPES[file.name.split('.').pop().toLowerCase()] || file.name.length > 240) throw Error("支持 PDF、DOCX、PNG、JPG、TXT、Markdown；文件不能为空。");
    return files;
  }
  async function recordFor(file, inline = true) {
    const raw = await file.arrayBuffer(), mime = TYPES[file.name.split('.').pop().toLowerCase()];
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", raw))].map((x) => x.toString(16).padStart(2, "0")).join("");
    const metadata = { name: file.name, mime_type: mime, size: raw.byteLength, content_hash: `sha256:${digest}` };
    if (!inline) return metadata;
    const blob = new Blob([raw], { type: mime });
    const dataUrl = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(blob); });
    return { ...metadata, data_url: dataUrl };
  }
  async function openDatabase() {
    const nativeOpen = () => new Promise((resolve, reject) => { const open = indexedDB.open(CONTRACT, 1); open.onupgradeneeded = () => open.result.createObjectStore("turns", { keyPath: "request_id" }); open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
    return root.AriadneContentDatabase ? root.AriadneContentDatabase.open(CONTRACT, nativeOpen) : nativeOpen();
  }
  const cacheKey = (id) => `${root.localStorage?.getItem("ariadne-content-workspace-v1") || "browser"}:${id}`;
  const publicRecord = (record) => record ? { request_id: record.request_id, domain: record.domain, conversation_id: record.conversation_id,
    authority: record.authority, files: record.files.map(({ name, mime_type, size, content_hash }) => ({ name, mime_type, size, content_hash })) } : null;
  async function persist(request, files, records, domain) {
    const db = await openDatabase();
    try {
      await new Promise((resolve, reject) => { const tx = db.transaction("turns", "readwrite");
        tx.objectStore("turns").add({ request_id: requestId(request), domain, conversation_id: request.conversation?.conversation_id || domain,
          created_at: new Date().toISOString(), authority: "SOURCE_INPUT_ONLY", files: files.map((file, i) => ({ file, ...Object.fromEntries(Object.entries(records[i]).filter(([k]) => k !== "data_url")) })) });
        tx.oncomplete = resolve; tx.onabort = () => reject(tx.error || Error("attachment_persistence_failed")); tx.onerror = () => reject(tx.error); });
    } finally { db.close(); }
    metadata.set(cacheKey(requestId(request)), { request_id: requestId(request), domain, conversation_id: request.conversation?.conversation_id || domain,
      authority: "SOURCE_INPUT_ONLY", files: records.map(({ name, mime_type, size, content_hash }) => ({ name, mime_type, size, content_hash })) });
  }
  async function historyRecords(ids) {
    const missing = [...new Set(ids)].filter(id => !metadata.has(cacheKey(id)));
    if (missing.length) {
      const keys = missing.map(cacheKey);
      const db = await openDatabase();
      try {
        const records = db.batchGet ? await db.batchGet("turns", missing) : await Promise.all(missing.map(id => new Promise((resolve, reject) => {
          const request = db.transaction("turns").objectStore("turns").get(id); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
        })));
        records.forEach((record, i) => metadata.set(keys[i], publicRecord(record)));
      } finally { db.close(); }
    }
    return ids.map(id => metadata.get(cacheKey(id)));
  }
  async function readOriginal(id, index, expected, scope) {
    const current = root.localStorage?.getItem("ariadne-content-workspace-v1") || `browser:${root.location?.origin || "isolated"}`;
    if (scope.workspace !== current) throw Error("RESUME_TEMPLATE_SCOPE_CHANGED");
    const db = await openDatabase();
    let record;
    try {
      record = db.getRecord ? await db.getRecord("turns", id) : await new Promise((resolve, reject) => {
        const read = db.transaction("turns").objectStore("turns").get(id); read.onsuccess = () => resolve(read.result); read.onerror = () => reject(read.error);
      });
    } finally { db.close(); }
    const entry = record?.files?.[index];
    if (record?.domain !== scope.domain || record?.conversation_id !== scope.conversation_id || record?.authority !== "SOURCE_INPUT_ONLY"
        || !(entry?.file instanceof Blob) || entry.file.size !== expected.size || ["name", "mime_type", "size", "content_hash"].some(key => entry[key] !== expected[key])) throw Error("RESUME_TEMPLATE_INVALID");
    const checked = await recordFor(new File([entry.file], entry.name), false);
    if (checked.content_hash !== expected.content_hash || current !== (root.localStorage?.getItem("ariadne-content-workspace-v1") || `browser:${root.location?.origin || "isolated"}`)) throw Error("RESUME_TEMPLATE_INTEGRITY_INVALID");
    return entry.file;
  }
  async function downloadOriginal(id, index, expected, workspace) {
    if (workspace !== cacheKey("")) throw Error("attachment_workspace_changed");
    const db = await openDatabase();
    let record;
    try {
      record = db.getRecord ? await db.getRecord("turns", id) : await new Promise((resolve, reject) => {
        const read = db.transaction("turns").objectStore("turns").get(id); read.onsuccess = () => resolve(read.result); read.onerror = () => reject(read.error);
      });
    } finally { db.close(); }
    if (workspace !== cacheKey("")) throw Error("attachment_workspace_changed");
    const entry = record?.files?.[index];
    if (!(entry?.file instanceof Blob) || entry.size !== expected.size || entry.file.size !== expected.size
        || entry.name !== expected.name || entry.content_hash !== expected.content_hash) throw Error("attachment_original_invalid");
    const checked = await recordFor(new File([entry.file], entry.name), false);
    if (checked.content_hash !== expected.content_hash) throw Error("attachment_original_invalid");
    const url = URL.createObjectURL(entry.file), link = document.createElement("a");
    link.href = url; link.download = entry.name; link.click();
    root.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function decorate(target, messages) {
    const pane = target?.closest?.(".v1-conversation-pane, .v1-ariadne-pane"), form = pane?.querySelector(".v1-conversation-form");
    const domain = FORMS[form?.id];
    if (!domain || !target.isConnected) return;
    const state = { messages, workspace: cacheKey("") }; history.set(target, state);
    const active = [...pending.values()].find(entry => entry.state.form === form && entry.dispatched);
    const entries = messages.map((message, index) => ({ message, index, id: message.role === "USER" ? message.turn_id ||
      (!message.id && !message.message_id && index === messages.length - 1 && active?.request.human_message === (message.text ?? message.content) ? requestId(active.request) : null) : null })).filter(entry => entry.id);
    if (!entries.length) return;
    try {
      const records = await historyRecords(entries.map(entry => entry.id));
      if (history.get(target) !== state || state.workspace !== cacheKey("") || !target.isConnected) return;
      const bubbles = [...target.querySelectorAll(".v1-conversation-message")];
      const scroll = target.closest(".v1-conversation-scroll, .v1-workspace-history"), following = scroll && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 32;
      entries.forEach(({ message, index, id }, i) => {
        const record = records[i], bubble = bubbles[index];
        if (!bubble || record?.domain !== domain || record.authority !== "SOURCE_INPUT_ONLY" || record.request_id !== id
            || message.conversation_id && record.conversation_id !== message.conversation_id || !record.files?.length) return;
        bubble.querySelectorAll(".v1-message-attachments").forEach(node => node.remove());
        const area = document.createElement("span"); area.className = "v1-message-attachments"; area.setAttribute("aria-label", tr("本轮附件", "Attachments for this message"));
        record.files.forEach((file, fileIndex) => {
          const button = document.createElement("button"); button.type = "button";
          const size = file.size >= 1000000 ? `${(file.size / 1000000).toFixed(2)} MB` : `${Math.ceil(file.size / 1000)} KB`;
          button.textContent = `${file.name} · ${size}`;
          button.title = tr("下载本机原件", "Download local original");
          button.addEventListener("click", async () => {
            button.disabled = true;
            try { await downloadOriginal(id, fileIndex, file, state.workspace); button.removeAttribute("aria-invalid"); }
            catch (_) { button.title = tr("原件无法读取或校验失败，请保留文件并重试。", "The original could not be read or verified. Keep the file and retry."); button.setAttribute("aria-invalid", "true"); }
            finally { button.disabled = false; }
          }); area.append(button);
        }); bubble.append(area);
      });
      if (following) scroll.scrollTop = scroll.scrollHeight;
    } catch (_) { /* A storage failure must not erase conversation text or substitute a different turn. */ }
  }
  function mount(form, domain) {
    const field = form.querySelector(".v1-composer-field"), text = form.querySelector("textarea");
    if (!field || !text) return;
    field.classList.add("has-attachment-input");
    const panel = document.createElement("div"); panel.className = "v1-conversation-attachments hidden";
    panel.innerHTML = '<ul data-attachment-list aria-label="本轮待发送附件"></ul>';
    field.prepend(panel);
    const addButton = document.createElement("button");
    addButton.type = "button"; addButton.className = "v1-attachment-add";
    addButton.setAttribute("data-attachment-add", "");
    addButton.setAttribute("aria-label", "添加图片或文件");
    addButton.title = "添加图片或文件，也可直接粘贴图片或拖入文件";
    const tools = field.querySelector('.v1-composer-tools') || field;
    tools.insertBefore(addButton, tools.querySelector('.v1-model-trigger, button[type="submit"]'));
    const feedback = document.createElement("div"); feedback.className = "v1-attachment-feedback";
    feedback.innerHTML = '<input type="file" hidden multiple accept=".pdf,.docx,.png,.jpg,.jpeg,.txt,.md,.markdown"><label class="v1-attachment-consent hidden"><input type="checkbox"><span></span></label><p class="v1-attachment-status" role="status"></p>';
    form.append(feedback);
    const input = feedback.querySelector('input[type="file"]'), consent = feedback.querySelector('input[type="checkbox"]'), list = panel.querySelector("ul"), status = feedback.querySelector('[role="status"]');
    const state = { form, domain, panel, files: [], consent, status, busy: false, urls: new Map(), runtime: null };
    state.identityFor = (r) => root.AriadneModelSettings ? root.AriadneModelSettings.identity(r) : `${r?.mode}/${r?.provider}/${r?.model}`;
    controllers.set(form.id, state);
    const runtime = () => root.JobRadarRuntimeGate?.authority?.()?.runtime || root.JobRadarRuntimeGate?.operationGate?.(domain === "PERSONAL" ? "personal_understanding" : domain === "JOB_OVERVIEW" ? "job_overview" : domain === "JOB" ? "job_conversation" : "candidate_conversation")?.authority?.runtime;
    const runtimeIdentity = (r) => root.AriadneModelSettings ? root.AriadneModelSettings.identity(r) : `${r?.mode}/${r?.provider}/${r?.model}`;
    const identity = () => runtimeIdentity(runtime());
    state.currentIdentity = identity;
    const locked = () => state.busy && !state.reserved;
    const render = () => {
      const r = runtime();
      panel.classList.toggle("hidden", !state.files.length);
      field.setAttribute("aria-busy", String(state.busy));
      addButton.disabled = locked();
      list.innerHTML = state.files.map((file, i) => {
        const isImage = /\.(png|jpe?g)$/i.test(file.name);
        let preview = `<span class="v1-attachment-file-type">${esc(file.name.split('.').pop().toUpperCase())}</span>`;
        if (isImage) { const url = state.urls.get(file) || URL.createObjectURL(file); state.urls.set(file, url); preview = `<img src="${url}" alt="${esc(file.name)} 的缩略图">`; }
        return `<li class="${isImage ? "is-image" : "is-document"}" title="${esc(file.name)} · ${(file.size / 1000000).toFixed(2)} MB">${preview}<span class="v1-attachment-name">${esc(file.name)}</span><button type="button" class="v1-attachment-remove" data-attachment-remove="${i}" aria-label="移除 ${esc(file.name)}" ${locked() ? "disabled" : ""}></button></li>`;
      }).join("");
      // Busy/consent updates reuse previews; revoke only removed files, after detaching their images.
      for (const [file, url] of state.urls) if (!state.files.includes(file)) { URL.revokeObjectURL(url); state.urls.delete(file); }
      consent.parentElement.classList.toggle("hidden", !state.files.length);
      consent.nextElementSibling.textContent = `同意将所选附件发送给 ${r?.provider === "codex" ? "Codex / OpenAI" : r?.provider || "当前模型"} / ${r?.model || "未选择"} 用于本轮对话，可能消耗额度。附件不会自动保存到个人资料或职位。`;
      form.dispatchEvent(new Event("ariadne-attachments-change"));
    };
    const add = (files) => {
      if (locked()) return;
      try {
        const seen = new Set(state.files.map(f => `${f.name}:${f.size}:${f.lastModified}`));
        const merged = [...state.files]; for (const file of files) { const k = `${file.name}:${file.size}:${file.lastModified}`; if (!seen.has(k)) { seen.add(k); merged.push(file); } }
        state.files = validateFiles(merged); consent.checked = false; state.runtime = identity(); status.textContent = ""; render();
      } catch (error) { status.textContent = error.message; }
    };
    addButton.onclick = () => { if (!locked()) { input.value = ""; input.click(); } };
    input.onchange = () => add(Array.from(input.files));
    list.onclick = (event) => { const b = event.target.closest('[data-attachment-remove]'); if (b && !locked()) { state.files.splice(Number(b.dataset.attachmentRemove), 1); consent.checked = false; status.textContent = ""; render(); text.focus({ preventScroll: true }); } };
    form.addEventListener("paste", (event) => {
      const images = [...(event.clipboardData?.items || [])].filter(x => x.kind === "file" && ["image/png", "image/jpeg"].includes(x.type)).map(x => x.getAsFile()).filter(Boolean);
      if (images.length) {
        event.preventDefault();
        const pastedPrefix = root.AriadneI18n?.locale?.() === "en" ? "pasted-image" : "粘贴图片";
        add(images.map((blob, i) => new File([blob], `${pastedPrefix}-${Date.now()}-${i + 1}.${blob.type === "image/png" ? "png" : "jpg"}`, { type: blob.type })));
        const pastedText = event.clipboardData.getData("text/plain");
        if (pastedText && event.target === text) {
          text.setRangeText(pastedText, text.selectionStart, text.selectionEnd, "end");
          text.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
    });
    form.addEventListener("dragover", event => {
      if (!Array.from(event.dataTransfer?.types || []).includes("Files")) return;
      event.preventDefault(); event.stopPropagation();
      event.dataTransfer.dropEffect = locked() ? "none" : "copy";
      field.classList.toggle("is-file-dragover", !locked());
    });
    form.addEventListener("dragleave", event => { if (!form.contains(event.relatedTarget)) field.classList.remove("is-file-dragover"); });
    form.addEventListener("drop", event => {
      field.classList.remove("is-file-dragover");
      if (event.dataTransfer?.files.length) { event.preventDefault(); event.stopPropagation(); add([...event.dataTransfer.files]); }
    });
    form.addEventListener("submit", event => {
      if (!state.files.length) return;
      if (state.busy || !consent.checked || state.runtime !== identity() || runtime()?.mode !== "model") { event.preventDefault(); event.stopImmediatePropagation(); status.textContent = state.busy ? "附件正在发送，请稍候。" : "请先选择模型，并勾选本轮附件的传输确认。"; return; }
      const text = form.querySelector("textarea"); if (!text.value.trim()) text.value = root.AriadneI18n?.t("请解读本轮附件。") || "请解读本轮附件。";
    }, true);
    root.JobRadarRuntimeGate?.subscribe?.(() => { consent.checked = false; state.runtime = identity(); render(); });
    state.render = render; render();
  }
  async function prepare(request, domain) {
    if (request.phase && request.phase !== "DISCUSS") return request;
    const state = [...controllers.values()].find(s => s.domain === domain && (s.reserved ? s.reserved.files.length : s.files.length));
    if (!state) {
      for (const entry of controllers.values()) if (entry.domain === domain && !entry.busy) { entry.status.textContent = ""; delete entry.status.dataset.stage; }
      return request;
    }
    const selected = state.reserved || { files: [...state.files], consent: state.consent.checked, runtime: state.runtime };
    if (state.busy || !selected.consent) throw Error("attachment_consent_required");
    const runtime = request.runtime_snapshot;
    if (selected.runtime !== state.identityFor(runtime)) throw Error("attachment_runtime_invalid");
    state.busy = true;
    setStatus(state, "CHECKING_CAPABILITY", "正在检查附件格式与模型能力…");
    state.render();
    try {
      const check = await (root.AriadneTransport || root).fetch("/api/conversation-attachment-capabilities", { cache: "no-store" });
      if (!check.ok || (await check.json()).contract_id !== CONTRACT) throw Error("attachment_contract_invalid");
      setStatus(state, "READING_AND_HASHING", "正在读取并校验附件完整性…");
      const local = root.AriadneProduct?.kind === "skill" && runtime.provider === "codex" && root.AriadneContentDatabase;
      const files = [...selected.files], records = await Promise.all(files.map(file => recordFor(file, !local)));
      if (new Set(records.map(r => r.content_hash)).size !== records.length) throw Error("attachment_duplicate_content");
      if (!selected.consent) throw Error("attachment_consent_required");
      await persist(request, files, records, domain);
      if (!selected.consent || selected.runtime !== state.identityFor(runtime)) throw Error("attachment_consent_required");
      pending.set(requestId(request), { state, files, request, selected });
      setStatus(state, "SAVED_LOCALLY", `附件已安全保存在本机；准备发送给 ${providerName(runtime)}…`);
      const outbound = local ? records.map((record, index) => ({ ...record, local_reference: {
        workspace: root.localStorage.getItem(root.AriadneContentDatabase.WORKSPACE_KEY), request_id: requestId(request), index,
      } })) : records;
      return { ...request, attachments: { contract_id: CONTRACT, request_id: requestId(request), files: outbound,
        consent: { confirmed: true, provider: runtime.provider, model: runtime.model, purpose: "CURRENT_CONVERSATION_TURN" } } };
    } catch (error) { state.busy = false; state.status.textContent = errorCopy(error) || error.message; state.render(); throw error; }
  }
  function stage(request, value) {
    const active = pending.get(requestId(request));
    if (!active) return;
    if (value === "MODEL_REQUEST") {
      setStatus(active.state, value, `附件已安全保存在本机；正在发送给 ${providerName(request.runtime_snapshot)}…`);
      active.state.render();
    }
  }
  function dispatch(request) {
    const active = pending.get(requestId(request));
    if (!active || active.dispatched) return;
    const { state, files } = active;
    active.dispatched = true;
    if (!state.reserved) state.files = state.files.filter((file) => !files.includes(file));
    if (!state.reserved) state.consent.checked = false;
    setStatus(state, "MODEL_REQUEST", `本轮已发送 ${attachmentLabel(files)}给 ${providerName(request.runtime_snapshot)}；正在等待模型理解与回复…`);
    state.render();
    const target = state.form.closest(".v1-conversation-pane, .v1-ariadne-pane")?.querySelector(".v1-conversation-messages");
    const rendered = history.get(target);
    if (rendered) decorate(target, rendered.messages);
  }
  function finish(request, ok, error = null, result = null) {
    const active = pending.get(requestId(request)); if (!active) return;
    pending.delete(requestId(request)); const { state, files, selected } = active; state.busy = false;
    // A reserved turn owns its frozen files until the composer has decided
    // whether to restore that turn in place or return it to the paused queue.
    selected.consumed = ok;
    if (ok) {
      if (!state.reserved) { state.files = state.files.filter(f => !files.includes(f)); state.consent.checked = false; }
      setStatus(state, "COMPLETED", `本轮 ${attachmentLabel(files)} 已发送并处理完成。`);
    } else {
      if (active.dispatched && !state.reserved) {
        const selected = new Set(state.files.map((file) => `${file.name}:${file.size}:${file.lastModified}`));
        state.files = [...files.filter((file) => !selected.has(`${file.name}:${file.size}:${file.lastModified}`)), ...state.files];
        state.consent.checked = false;
      }
      setStatus(state, "FAILED", errorCopy(error) || "本轮未完成，附件已恢复；请重新确认后重试。");
    }
    state.render();
  }
  const draft = form => {
    const state = controllers.get(form.id);
    return state ? { files: [...state.files], consent: state.consent.checked, runtime: state.runtime } : { files: [], consent: false };
  };
  const setDraft = (form, value) => {
    const state = controllers.get(form.id); if (!state) return;
    state.files = [...value.files]; state.runtime = state.currentIdentity();
    state.consent.checked = value.consent && value.runtime === state.runtime; state.render();
  };
  const reserve = form => {
    const state = controllers.get(form.id); if (!state || state.reserved) return;
    state.reserved = draft(form); setDraft(form, { files: [], consent: false, runtime: state.runtime });
  };
  const release = (form, { queued = false } = {}) => {
    const state = controllers.get(form.id); if (!state?.reserved) return;
    const selected = state.reserved; state.reserved = null;
    if (!queued && !selected.consumed && selected.files.length) {
      state.files = [...selected.files]; state.consent.checked = false;
    }
    state.busy = false; state.render();
  };
  root.AriadneConversationAttachments = { prepare, stage, dispatch, finish, decorate, errorCopy, validateFiles, recordFor, readOriginal, draft, setDraft, reserve, release, CONTRACT };
  if (typeof module === "object") module.exports = root.AriadneConversationAttachments;
  if (root.document) document.addEventListener("DOMContentLoaded", () => {
    const link = document.createElement("link"); link.rel = "stylesheet"; link.href = "/conversation-attachments.css?v=message-history-6"; document.head.append(link);
    Object.entries(FORMS).forEach(([id, domain]) => { const form = document.getElementById(id); if (form) mount(form, domain); });
  }, { once: true });
}(typeof globalThis === "undefined" ? this : globalThis));
