"use strict";

(function () {
  const Demo = window.JobRadarV1Demo;
  const RuntimeGate = window.JobRadarRuntimeGate;
  const RuntimeExecution = window.AriadneRuntimeExecution;
  const Truth = window.AriadneTruthPersistence;
  const RawSource = window.AriadneRawSourceStorage;
  const SourceInput = window.AriadneSourceInput;
  const JobContext = window.AriadneJobContext;
  const ProductShell = window.AriadneProductShell;
  const page = document.body.dataset.v1Page;
  const isEmbeddedDetail = new URLSearchParams(window.location.search).get("embed") === "1";
  const delay = (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds));
  const byId = (id) => document.getElementById(id);
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[character]));
  const typeLabels = { WORK_EXPERIENCE: "工作经历", PROJECT: "项目", EDUCATION: "教育经历", OTHER: "其他" };
  const subtypeLabels = { work_experience: "工作经历", project: "项目经历", education: "教育经历", custom_section: "其他经历", skill_group: "核心能力", award: "获奖经历", language: "语言能力" };
  const materialTypeLabels = { resume: "简历", portfolio: "作品集", project: "项目材料", project_description: "项目说明", other: "其他材料" };
  const factLabels = { rawDate: "日期", date: "时间", time: "时间", achievements: "成果", responsibilities: "职责", summary: "摘要", location: "地点", area: "专业", major: "专业", degree: "专业", score: "成绩", result: "结果", awarder: "颁发方", issuer: "颁发方", keywords: "核心能力", skills: "核心能力", section: "分类", category: "分类", organization: "公司 / 机构", institution: "学校", school: "学校", company: "公司 / 机构", role: "角色", title: "角色", project: "项目", context: "背景", outputs: "产出", outcomes: "结果" };
  const sourceTypeLabels = { SANITIZED_FIXTURE: "本地测试资料", BROWSER_FILE_METADATA: "浏览器本地文件", PASTED_TEXT_METADATA: "本地粘贴文本", PDF: "PDF", DOCX: "DOCX", IMAGE: "图片", PASTED_TEXT: "本地粘贴文本", TXT: "文本" };

  function currentOperationGate(operation) {
    try { return RuntimeGate.operationGate(operation); }
    catch (_error) {
      return Object.freeze({
        allowed: false,
        operation,
        capability: "invalid_current_runtime",
        state: "unsupported",
        authority: Object.freeze({ runtime: Object.freeze({ mode: "invalid", provider: null, model: null }), capabilities: Object.freeze({}) }),
      });
    }
  }

  function currentAriadneMode() {
    try { return RuntimeExecution.normalizeCurrentRuntime(RuntimeGate.readStoredRuntime()).mode; }
    catch (_error) { return "invalid"; }
  }

  function runtimeLabel(runtime) {
    if (runtime.mode !== "model") return "本地运行";
    const provider = ({ codex: "Codex / OpenAI", deepseek: "DeepSeek", gemini: "Gemini", qwen: "Qwen" }[runtime.provider] || runtime.provider || "模型");
    return runtime.model ? `${provider} · ${runtime.model}` : provider;
  }

  function personalErrorCopy(error) {
    const webCopy = window.AriadneTransport?.errorCopy?.(error);
    if (webCopy) return webCopy;
    const resumeCopy = window.AriadneResumeTaskSupport?.errorCopy(error); if (resumeCopy) return resumeCopy;
    const storageCopy = window.AriadneContentDatabase?.errorCopy(error);
    if (storageCopy) return storageCopy;
    const code = String(error?.code || error?.message || error || "");
    const messages = {
      candidate_source_identity_required: "无法确认这张卡片对应的原始文件。",
      candidate_source_not_found: "原始文件已不存在，无需再次删除。",
      candidate_item_not_found: "这张卡片已不存在。",
      candidate_item_already_removed: "这张卡片已被移除。",
      context_version_conflict: "卡片已在其他操作中更新，请重新打开后再试。",
      unsupported_document_type: "暂不支持这种文件格式。",
      invalid_document_size: "文件大小不符合本地导入要求。",
      document_read_failed: "无法读取这个本地文件。",
      raw_source_payload_read_failed: "未能读取文件内容。请先将文件保存到本机，再重新选择。",
      document_size_limit_exceeded: "每个文件最大支持 30 MB；请压缩后重试。",
      image_size_limit_exceeded: "每个文件最大支持 30 MB；请压缩后重试。",
      source_archive_invalid: "保存的来源组无效；操作已停止。",
      source_archive_name_invalid: "原件名称最多 160 字，不能包含换行或控制字符。",
      source_archive_name_required: "请填写原件名称。",
      raw_source_reference_missing: "原始文件的本地引用不存在；操作已停止。",
      raw_source_reference_invalid: "原始文件的本地引用无效；操作已停止。",
      raw_source_reference_unsupported: "原始文件的本地引用无法由当前版本解析；操作已停止。",
      raw_source_reference_mismatch: "原始文件的本地引用与来源身份不一致；操作已停止。",
      raw_source_document_missing: "原始来源记录不存在；操作已停止。",
      raw_source_document_not_canonical: "原始来源记录不是正式 SourceDocument；操作已停止。",
      raw_source_payload_missing: "本地保存的原始文件不存在；操作已停止。",
      raw_source_payload_invalid: "本地保存的原始文件无法读取；操作已停止。",
      raw_source_payload_envelope_invalid: "本地保存的原始文件记录无效；操作已停止。",
      raw_source_integrity_mismatch: "原始文件完整性校验失败；操作已停止。",
      raw_source_resolver_unavailable: "原始文件解析能力不可用；操作已停止。",
      raw_source_storage_unavailable: "浏览器本地来源存储不可用；操作已停止。",
      raw_source_read_failed: "浏览器未能读取原始文件；操作已停止。",
      raw_source_persistence_failed: "原始文件未能完整保存；没有记录为可持久恢复的来源。",
      source_document_legacy_collision: "来源身份与旧版记录冲突；未覆盖任何已有资料。",
      source_document_canonical_collision: "来源身份与已有正式记录冲突；未覆盖任何已有资料。",
      candidate_model_runtime_not_eligible: "当前运行方式不支持这次模型整理；没有发送材料。",
      candidate_model_multimodal_source_required: "当前模型导入支持图片、PDF 和 DOCX。",
      docx_complex_content_export_pdf: "Word 文件含暂不能完整读取的图表或嵌入对象，请导出为 PDF 后重试。",
      docx_archive_invalid: "Word 文件无法读取，请确认是未加密且可以正常打开的 DOCX。",
      docx_archive_limit: "Word 文件解压后内容过大，请拆分文件后重试。",
      attachment_content_limit: "文件内容超过完整处理预算，请拆分后重试；未截断发送。",
      candidate_model_pdf_required: "当前模型导入只支持 PDF 文件。",
      candidate_model_source_not_resolved: "无法从本机恢复当前材料；没有发送材料。",
      candidate_model_consent_required: "发送前需要你的明确确认。",
      candidate_model_consent_mismatch: "当前文件或运行方式已变化；请重新确认。",
      candidate_model_credential_reference_invalid: "模型凭据引用无效；没有发送材料。",
      CONNECTOR_UNREACHABLE: "无法连接本机连接器，请检查它是否运行及浏览器本地网络权限。没有改用其他模型。",
      CONNECTOR_PAIRING_REQUIRED: "本机连接已过期或撤销，请重新配对。",
      deepseek_key_not_configured: "尚未配置当前模型服务的 API 凭据；没有发送材料。",
      candidate_model_pdf_render_failed: "PDF 页面无法完整渲染；没有发送不完整内容。",
      candidate_model_request_size_invalid: "模型请求超过本地服务允许的大小；没有发送材料。",
      candidate_model_pdf_payload_invalid: "PDF 内容校验失败；没有发送材料。",
      candidate_model_source_payload_invalid: "图片或 PDF 内容校验失败；没有发送材料。",
      candidate_model_source_delivery_failed: "图片或 PDF 无法发送给图文模型；没有发送材料。",
      candidate_model_source_identity_mismatch: "PDF 来源身份校验失败；没有发送材料。",
      deepseek_network_error: "连接模型失败；未保存任何模型提案。",
      codex_timeout: "模型分析超过等待时限；原件已保留，未保存任何模型提案。可以重试，无需重新上传。",
      deepseek_provider_http_error: "模型未能完成这次请求；未保存任何模型提案。",
      deepseek_response_too_large: "模型返回内容超过安全上限；未保存任何模型提案。",
      deepseek_response_malformed: "模型返回内容无法解析；未保存任何模型提案。",
      deepseek_returned_model_mismatch: "服务商返回的模型身份与所选模型不一致；未保存任何模型提案。",
      candidate_model_response_contract_failed: "模型结果未通过运行契约校验；未保存任何模型提案。",
      candidate_model_proposal_contract_failed: "模型提案未通过结构校验；未保存任何模型提案。",
      candidate_model_grounding_validation_failed: "模型提案缺少有效来源依据；未保存任何模型提案。",
      candidate_model_processing_run_stale: "当前处理已被更新；旧模型结果没有写入。",
      candidate_model_result_persistence_failed: "模型提案未能完整保存；没有形成待审核内容。",
    };
    return messages[code] || "操作未完成，请重试。";
  }

  function jobErrorCopy(error) {
    const webCopy = window.AriadneTransport?.errorCopy?.(error);
    if (webCopy) return webCopy;
    const resumeCopy = window.AriadneResumeTaskSupport?.errorCopy(error); if (resumeCopy) return resumeCopy;
    const storageCopy = window.AriadneContentDatabase?.errorCopy(error);
    if (storageCopy) return storageCopy;
    const code = String(error?.code || error?.message || error || "");
    const messages = {
      unsupported_document_type: "暂不支持这种文件格式。",
      invalid_document_size: "文件大小不符合导入要求。",
      raw_source_payload_read_failed: "未能读取文件内容。请先将文件保存到本机，再重新选择。",
      document_size_limit_exceeded: "每个文件最大支持 30 MB。",
      image_size_limit_exceeded: "每个文件最大支持 30 MB。",
      job_model_single_source_required: "ARIADNE AI 每次只处理一个职位来源。",
      job_model_runtime_not_eligible: "当前 ARIADNE AI 职位导入运行契约不可用。",
      job_model_source_text_required: "当前来源没有可供模型理解的文字内容。",
      job_model_source_preparation_invalid: "职位来源的只读技术解析未通过完整性校验。",
      job_model_consent_required: "发送前需要你的明确确认。",
      job_model_consent_mismatch: "当前来源或运行方式已变化；请重新确认。",
      job_model_credential_reference_invalid: "模型凭据引用无效；没有发送职位内容。",
      CONNECTOR_UNREACHABLE: "无法连接本机连接器，请检查它是否运行及浏览器本地网络权限。没有改用其他模型。",
      CONNECTOR_PAIRING_REQUIRED: "本机连接已过期或撤销，请重新配对。",
      deepseek_key_not_configured: "尚未配置当前模型服务的 API 凭据。",
      deepseek_network_error: "连接模型失败。",
      deepseek_provider_http_error: "模型未能完成这次职位理解。",
      deepseek_response_too_large: "模型返回内容超过安全上限。",
      deepseek_response_malformed: "模型返回内容无法解析。",
      deepseek_returned_model_mismatch: "服务商返回的模型与已验证运行方式不一致。",
      job_model_proposal_contract_failed: "模型职位提案未通过结构校验。",
      job_model_grounding_validation_failed: "模型职位提案缺少真实来源依据。",
      job_model_processing_run_stale: "职位来源已变化；旧模型结果没有写入。",
      job_model_result_persistence_failed: "模型职位提案未能完整保存。",
    };
    return messages[code] || "职位整理未完成，请重试。";
  }

  function unavailableCopy(gate, subject) {
    if (gate.authority.runtime.mode === "model") {
      return `当前所选模型的${subject}能力尚未真实接通；操作已停用，不会生成模型样例，也不会静默改用本地结果。`;
    }
    return "当前运行方式无效；操作已安全停用，请重新选择运行方式。";
  }

  function setRuntimeGateMessage(elementId, message) {
    const element = byId(elementId);
    if (!element) return;
    if (message) {
      element.textContent = message;
      element.classList.add("error");
      element.dataset.runtimeGateMessage = "true";
    } else if (element.dataset.runtimeGateMessage === "true") {
      element.textContent = "";
      element.classList.remove("error");
      delete element.dataset.runtimeGateMessage;
    }
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return "本地文件";
    if (bytes < 1024) return `${bytes} B`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  function sheet(open, id) {
    const element = byId(id);
    element.classList.toggle("hidden", !open);
    document.body.classList.toggle("v1-sheet-open", open);
    if (open) element.querySelector("button, input, textarea")?.focus();
  }

  function cardSubtitleText(...values) {
    return values.map((value) => String(value ?? "").trim()).filter(Boolean).join(" ");
  }

  function createCardRemovalConfirmation(remove, afterRemove, onBusy = () => {}) {
    let busy = false, selected = null, opener = null;
    const dialog = document.createElement("dialog");
    dialog.className = "v1-model-consent-dialog";
    dialog.id = "library-delete-dialog";
    dialog.setAttribute("aria-labelledby", "library-delete-title");
    dialog.setAttribute("aria-describedby", "library-delete-copy");
    dialog.innerHTML = `<h2 id="library-delete-title">删除这张卡片？</h2><p id="library-delete-copy"></p><p>仅移除当前卡片，原始材料与历史记录仍然保留。</p><p class="v1-inline-message error" role="alert" data-delete-error></p><div class="v1-button-row v1-edit-actions"><button type="button" class="v1-edit-text-action" data-edit-cancel autofocus>取消</button><button type="button" class="v1-edit-text-action" data-edit-destructive>确认删除</button></div>`;
    document.body.append(dialog);
    const cancel = dialog.querySelector("[data-edit-cancel]"), confirm = dialog.querySelector("[data-edit-destructive]");
    cancel.addEventListener("click", () => dialog.close());
    dialog.addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });
    dialog.addEventListener("close", () => { if (opener?.isConnected) opener.focus({ preventScroll: true }); selected = null; });
    confirm.addEventListener("click", async () => {
      if (busy || !selected) return;
      busy = true;
      cancel.disabled = confirm.disabled = true;
      onBusy(true);
      dialog.setAttribute("aria-busy", "true");
      confirm.textContent = "正在删除…";
      dialog.querySelector("[data-delete-error]").textContent = "";
      try {
        const record = selected;
        await remove(record);
        dialog.close();
        await afterRemove(record);
      } catch (error) {
        const conflict = ["context_version_conflict", "candidate_working_model_stale", "candidate_item_already_removed", "job_context_already_removed"].includes(error.message);
        dialog.querySelector("[data-delete-error]").textContent = conflict ? "卡片已发生变化，请取消并刷新页面后重试。" : `无法删除：${personalErrorCopy(error)}`;
      } finally {
        busy = false;
        cancel.disabled = confirm.disabled = false;
        dialog.removeAttribute("aria-busy");
        confirm.textContent = "确认删除";
        onBusy(false);
      }
    });
    return { get busy() { return busy; }, open(record, trigger) {
      if (busy || dialog.open) return;
      selected = record; opener = trigger;
      dialog.querySelector("#library-delete-copy").textContent = record.title;
      dialog.querySelector("[data-delete-error]").textContent = "";
      dialog.showModal();
    } };
  }

  function createLibraryEditor(gridId, messageId, remove, render, beforeEdit = () => {}) {
    const grid = byId(gridId), toggle = byId("library-edit-toggle"), message = byId(messageId);
    let editing = false;
    const removal = createCardRemovalConfirmation(remove, async () => {
      try {
        await render();
        message.classList.remove("error");
        message.textContent = "已删除卡片，原始材料与历史记录仍然保留。";
      } catch (error) {
        message.classList.add("error");
        message.textContent = "卡片已删除，但列表更新失败，请刷新页面。";
      }
    }, busy => { toggle.disabled = busy; setEditing(editing); });
    const setEditing = (value) => {
      editing = value;
      grid.classList.toggle("is-editing", editing);
      toggle.textContent = editing ? "完成" : "编辑";
      toggle.setAttribute("aria-pressed", String(editing));
      grid.querySelectorAll(".v1-candidate-card, .v1-job-stage-select, .v1-job-source-link").forEach((link) => {
        if (editing) link.setAttribute("tabindex", "-1"); else link.removeAttribute("tabindex");
      });
      grid.querySelectorAll("[data-library-delete]").forEach(button => { button.hidden = !editing; button.disabled = removal.busy; });
    };
    toggle.addEventListener("click", () => { if (!removal.busy) { beforeEdit(); setEditing(!editing); } });
    grid.addEventListener("click", (event) => {
      if (editing && event.target.closest(".v1-candidate-card, .v1-job-stage-select, .v1-job-source-link")) { event.preventDefault(); event.stopPropagation(); }
    }, true);
    return { decorate(records) {
      grid.querySelectorAll(".v1-candidate-card:not([data-source-only])").forEach((card, index) => {
        let wrapper = card.closest(".v1-job-tracked-card");
        if (!wrapper) { wrapper = document.createElement("article"); card.before(wrapper); wrapper.append(card); }
        wrapper.classList.add("v1-library-card");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "v1-detail-edit-button v1-detail-remove-button v1-library-delete";
        button.dataset.libraryDelete = "";
        button.textContent = "删除";
        button.setAttribute("aria-label", `删除${records[index].title}`);
        button.addEventListener("click", () => {
          if (editing) removal.open(records[index], button);
        });
        wrapper.append(button);
      });
      setEditing(editing);
    } };
  }

  async function renderSavedSources(kind, restore) {
    const section = byId(`saved-${kind}-sources`);
    if (!section) return;
    const database = await Truth.openDatabase();
    let records, revisions = [];
    try {
      if (kind === "job") {
        const current = await JobContext.currentRecords(database, null, { sources: true });
        records = current.source_documents;
        revisions = current.job_context_revisions;
      } else records = await window.AriadneCurrentRecords.getAll(database, "source_documents");
    }
    finally { database.close(); }
    // Candidate analysis still operates on one document; Job restores an ordered bundle.
    const requested = new URLSearchParams(window.location.search).get("source");
    const options = RawSource.archiveOptions(kind === "candidate" ? records.filter(record => record.contract_id !== RawSource.ARCHIVE_CONTRACT) : records, kind === "candidate" ? "CANDIDATE" : "JOB", revisions, requested);
    const select = byId(`saved-${kind}-source-select`);
    const previous = select.value;
    select.innerHTML = '<option value="">选择已保存的原件</option>' + options.map(option => `<option value="${escapeHtml(option.id)}" data-display-name="${escapeHtml(option.display_name || "")}">${escapeHtml(option.label)}</option>`).join("");
    if (options.some(option => option.id === previous)) select.value = previous;
    section.classList.toggle("hidden", !options.length);
    const target = RawSource.archiveSelection(options, requested);
    if (target && select.dataset.restoredSource !== requested) {
      select.dataset.restoredSource = requested;
      select.value = target.id;
      await restore(target.id, records);
    }
  }

  function humanReviewNotices(codes) {
    const messages = (codes || []).map((code) => {
      if (String(code).startsWith("selective_ocr_pages")) return "部分页面经过本地 OCR，请对照原文核对。";
      if (code === "missing_date") return "日期信息不完整，可留空或人工补充。";
      if (code === "ambiguous_company_or_title") return "组织与职位边界不明确，请人工核对。";
      if (code === "no_highlights_detected") return "未识别到明确的经历要点。";
      if (String(code).startsWith("self_reported_")) return "该内容来自材料自述，确认前请核对。";
      return "部分字段需要人工核对。";
    });
    return [...new Set(messages)];
  }

  function archiveResultMessage(count, selectionUnchanged) {
    if (!selectionUnchanged) return `已保存 ${count} 份原件；当前选择已变化，新材料还需保存。`;
    const receipt = `已保存 ${count} 份原件，未识别或分析。`;
    return currentAriadneMode() === "local" ? receipt + "接入 AI 后可从上方选择原件继续。" : receipt;
  }

  async function archiveSelectedSources({ sources, adapter, sourceUrl, displayName = "" }) {
    const database = await Truth.openDatabase();
    try {
      const documents = await SourceInput.persistDurableBundle({ database,
        sources: sources.map(source => ({ ...source, source_url: sourceUrl === undefined ? source.source_url : sourceUrl })),
        sourceDocumentFor: adapter.sourceDocumentFor, persistDurableSource: adapter.persistCanonicalSource });
      const archive = await RawSource.persistArchive(database, documents, sourceUrl || null, displayName);
      return { documents, archive };
    } finally { database.close(); }
  }

  function runtimeIdentity(runtime) {
    return JSON.stringify({ mode: runtime.mode, provider: runtime.provider, model: runtime.model });
  }

  function createDeletePopover(popoverId) {
    const popover = byId(popoverId);
    const menu = popover.querySelector(".v1-delete-popover-menu");
    let opener = null;
    let closeTimer = null;
    const close = ({ restoreFocus = false } = {}) => {
      window.clearTimeout(closeTimer);
      popover.classList.remove("is-open");
      popover.setAttribute("aria-hidden", "true");
      closeTimer = window.setTimeout(() => popover.classList.add("hidden"), 180);
      if (restoreFocus) opener?.focus({ preventScroll: true });
    };
    const position = () => {
      const rect = opener.getBoundingClientRect();
      const viewportPadding = 12;
      const width = menu.offsetWidth;
      const height = menu.offsetHeight;
      const left = Math.max(viewportPadding, Math.min(rect.right - width, window.innerWidth - width - viewportPadding));
      const top = rect.top - height - 10 >= viewportPadding ? rect.top - height - 10 : Math.min(rect.bottom + 10, window.innerHeight - height - viewportPadding);
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
    };
    const open = (trigger) => {
      opener = trigger;
      window.clearTimeout(closeTimer);
      popover.classList.remove("hidden");
      popover.setAttribute("aria-hidden", "false");
      position();
      window.requestAnimationFrame(() => popover.classList.add("is-open"));
    };
    popover.querySelectorAll("[data-delete-popover-cancel]").forEach((button) => button.addEventListener("click", () => close({ restoreFocus: true })));
    window.addEventListener("resize", () => { if (!popover.classList.contains("hidden")) position(); });
    return Object.freeze({ open, close });
  }

  function setDetailRuntimeMode(record, paneId, editButtonId, runtimeBadgeId, operation) {
    const gate = currentOperationGate(operation);
    const runtime = gate.authority.runtime;
    const conversationAllowed = runtime.mode === "model" && gate.allowed;
    const candidate = paneId === "candidate-ai-pane";
    const shell = ProductShell.bindDetailShell(document, {
      conversation_pane: paneId,
      edit: editButtonId,
      runtime: runtimeBadgeId,
      messages: candidate ? "candidate-conversation-messages" : "job-conversation-messages",
      form: candidate ? "candidate-conversation-form" : "job-conversation-form",
      status: candidate ? "candidate-conversation-status" : "job-conversation-status",
    });
    ProductShell.applyDetailRuntime(shell, {
      mode: runtime.mode,
      recognition: Demo.isAIRecognizedRecord(record) ? "ai" : "local",
      conversation_allowed: conversationAllowed,
      runtime_label: runtimeLabel(runtime),
    });
    setRuntimeGateMessage(record.item_id ? "candidate-detail-message" : "job-detail-message", runtime.mode === "model" && !conversationAllowed ? unavailableCopy(gate, "对话") : "");
    return conversationAllowed;
  }

  // Both file pickers use the same bounded readers. A bad original must
  // not discard valid neighbours, and file order follows the picker.
  async function prepareSelectedFiles(selectedFiles, prepare) {
    const results = await mapSourceReads(selectedFiles, async file => {
      try { return { source: await prepare(file) }; }
      catch (error) { return { error }; }
    });
    return {
      prepared: results.filter(result => result.source).map(result => result.source),
      rejected: results.filter(result => "error" in result).map(result => result.error),
    };
  }

  async function mapSourceReads(sources, reader, signal, concurrency = 2) {
    const output = new Array(sources.length);
    let next = 0, failure = null;
    async function worker() {
      while (!failure) {
        signal?.throwIfAborted();
        const index = next++;
        if (index >= sources.length) return;
        try { output[index] = await reader(sources[index], index); }
        catch (error) { failure = error; throw error; }
      }
    }
    // Wait for already-started readers before callers close their database.
    const results = await Promise.allSettled(Array.from({ length: Math.min(concurrency, sources.length) }, worker));
    const rejected = results.find(result => result.status === "rejected");
    if (rejected) throw rejected.reason;
    return output;
  }

  window.AriadnePageServices = Object.freeze({ RuntimeGate, page, isEmbeddedDetail, delay, byId, escapeHtml, typeLabels, subtypeLabels, materialTypeLabels, factLabels, sourceTypeLabels, createDeletePopover, archiveSelectedSources, archiveResultMessage, jobErrorCopy, unavailableCopy, renderSavedSources, currentAriadneMode, createCardRemovalConfirmation, personalErrorCopy, formatBytes, createLibraryEditor, sheet, currentOperationGate, runtimeLabel, setRuntimeGateMessage, prepareSelectedFiles, mapSourceReads, runtimeIdentity, setDetailRuntimeMode, cardSubtitleText, humanReviewNotices });
})();
