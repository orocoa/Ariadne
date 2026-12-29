"use strict";

window.AriadneJobPages = Object.freeze({ create(navigation) {
  const Demo = window.JobRadarV1Demo;
  const RuntimeGate = window.JobRadarRuntimeGate;
  const Truth = window.AriadneTruthPersistence;
  const RawSource = window.AriadneRawSourceStorage;
  const SourceInput = window.AriadneSourceInput;
  const ProcessingIndicator = window.AriadneProcessingIndicator;
  const LocalContextLifecycle = window.AriadneLocalContextLifecycle;
  const LocalJobLifecycle = window.AriadneLocalJobLifecycle;
  const LocalJob = window.AriadneLocalJobExtraction;
  const CardEdits = window.AriadneCardEdits;
  const JobContext = window.AriadneJobContext;
  const JobApplications = window.AriadneJobApplications;
  const JobWorkspaceChanges = window.AriadneJobWorkspaceChanges;
  const JobModel = window.AriadneJobModelRuntime;
  const JobCandidateContext = window.AriadneJobCandidateContext;
  const SourceRetrieval = window.AriadneSourceRetrieval;
  const JobConversation = window.AriadneJobConversation;
  const JobConversationPersistence = window.AriadneJobConversationPersistence;
  const ConversationUI = window.AriadneConversationUI;
  const ProductShell = window.AriadneProductShell;
  const ModelImportLifecycle = window.AriadneModelImportLifecycle;
  const ModelWorkspaceUI = window.AriadneModelWorkspaceUI;
  const { page, isEmbeddedDetail, byId, escapeHtml, createDeletePopover, prepareSelectedFiles, archiveSelectedSources, jobErrorCopy, renderSavedSources, currentAriadneMode, formatBytes, createLibraryEditor, currentOperationGate, runtimeLabel, mapSourceReads, runtimeIdentity, setDetailRuntimeMode, cardSubtitleText } = window.AriadnePageServices;
  const { playPendingCardReturn, returnToCardLibrary, completeEmbeddedImport } = navigation;
  let selectedJobSource = null;
  let selectedJobSources = [];
  let selectedJobArchiveId = null;
  let selectedJobImportType = "Document";
  let activeJob = null;
  let jobProcessingInProgress = false;
  let jobBatchAbortController = null;
  let jobExecutionState = "IDLE";
  let jobImportLifecycle = null;
  let jobSelectionVersion = 0;
  let jobPasteTimer = null, jobPastePreparation = null, jobPastePending = false;
  let jobModelAttemptGeneration = 0;
  let jobModelConsentSelectionVersion = null;
  let jobModelConsentRuntimeIdentity = null;
  let jobModelConsentId = null;
  let jobModelConsentBundle = null;
  let activeJobModelOperation = null;
  let jobModelWaitTimer = null;
  let jobReviewSessionTotal = 0;
  let jobReviewSessionResolved = 0;
  let activeJobRevision = null;
  let activeJobWorkingProposal = null;
  let activeJobChangeProposal = null;
  let activeJobConversationSession = null;
  let jobConversationTurnActive = false;
  let jobWorkspaceShell = null;
  let jobSourceInputBinding = null;
  let jobFilesPending = false;
  let libraryEditor = null;
  let jobApplicationRecords = new Map(), jobLibraryRender = 0, jobStageMenu = null;

  function jobImportOperation() {
    if (!selectedJobSources.length) return selectedJobImportType === "Paste" ? "job_text_import" : "job_image_import";
    return selectedJobSources.some((source) => source?.source_type === "IMAGE") ? "job_image_import" : "job_text_import";
  }

  function jobSharedWorkspace() {
    if (!jobWorkspaceShell) {
      jobWorkspaceShell = ProductShell.bindWorkspaceShell(document, {
        layer: "job-ai-workspace",
        source: "job-working-source",
        processing: "job-workspace-processing",
        content: "job-working-form",
        save: "job-workspace-save",
        save_status: "job-workspace-save-status",
        progress: "job-understanding-events",
        messages: "job-workspace-conversation",
        form: "job-workspace-composer",
        conversation_status: "job-workspace-conversation-status",
      });
    }
    return jobWorkspaceShell;
  }

  function refreshJobImportGate() {
    let runtime;
    try { runtime = RuntimeGate.authorityFrom(RuntimeGate.readStoredRuntime()).runtime; }
    catch (_error) { runtime = { mode: "invalid", provider: null, model: null }; }
    const modelMode = runtime.mode === "model";
    const gate = currentOperationGate(modelMode ? jobImportOperation() : "job_import");
    const button = byId("start-job-processing");
    if (!button) return gate;
    const modelReady = modelMode && gate.allowed;
    document.body.dataset.jobImportRuntime = modelMode ? "model" : "local";
    document.body.dataset.jobImportLifecycle = jobExecutionState;
    button.textContent = jobProcessingInProgress ? "正在处理" : modelReady
      ? jobExecutionState === "REVIEWING" ? "请完成下方审核" : jobExecutionState === "WORKING" ? "查看 Working Job" : jobExecutionState === "SAVED" ? "职位已保存" : "使用人工智能解析"
      : jobExecutionState === "SOURCE_STORED" ? "原件已保存" : "保存原件";
    button.disabled = jobFilesPending || jobProcessingInProgress || !selectedJobSource || (modelReady
      ? ["REVIEWING", "READY_TO_SAVE", "SAVED"].includes(jobExecutionState) : jobExecutionState === "SOURCE_STORED");
    byId("save-job-source").classList.toggle("hidden", !modelReady);
    byId("save-job-source").disabled = jobFilesPending || jobProcessingInProgress || !selectedJobSource || jobExecutionState === "SOURCE_STORED";
    byId("job-file-input").disabled = jobProcessingInProgress;
    byId("job-file-input").multiple = true;
    byId("job-dropzone").disabled = jobProcessingInProgress;
    byId("job-dropzone").setAttribute("aria-disabled", String(jobProcessingInProgress));
    ["job-paste-input", "job-link-input", "saved-job-source-select", "job-source-name"].forEach(id => { byId(id).disabled = jobProcessingInProgress; });
    byId("job-import-types")?.querySelectorAll("button").forEach((item) => { item.disabled = jobProcessingInProgress; });
    byId("job-runtime-summary").textContent = runtime.mode === "local"
      ? "仅保存原件，不识别、不分析。接入 AI 后可继续。"
      : modelReady ? `本次模型导入：${runtimeLabel(gate.authority.runtime)} · 也可以先保存原件`
      : "模型分析暂不可用；仍可保存原始材料，稍后继续。";
    if (byId("job-processing-boundary")) byId("job-processing-boundary").textContent = modelReady
      ? "原始来源已持久保留 · Provider 负责语义理解" : "仅保存原始材料；不调用模型服务商";
    return gate;
  }

  function beginJobImportLifecycle(initialState = ModelImportLifecycle.STATES.SOURCE_SELECTED) {
    jobImportLifecycle = ModelImportLifecycle.createStateMachine(initialState);
    jobExecutionState = jobImportLifecycle.state;
    document.body.dataset.jobImportLifecycle = jobExecutionState;
    return jobImportLifecycle;
  }

  function transitionJobImportLifecycle(nextState) {
    if (!jobImportLifecycle) beginJobImportLifecycle();
    jobExecutionState = jobImportLifecycle.transition(nextState);
    document.body.dataset.jobImportLifecycle = jobExecutionState;
    return jobExecutionState;
  }

  function resolveJobProposalLifecycle(unresolvedCount) {
    jobExecutionState = jobImportLifecycle.proposalReady(unresolvedCount);
    document.body.dataset.jobImportLifecycle = jobExecutionState;
    return jobExecutionState;
  }

  function updateJobReviewLifecycle(unresolvedCount) {
    if (!jobImportLifecycle || jobImportLifecycle.state !== ModelImportLifecycle.STATES.REVIEWING) return jobExecutionState;
    jobExecutionState = jobImportLifecycle.reviewProgress(unresolvedCount);
    document.body.dataset.jobImportLifecycle = jobExecutionState;
    return jobExecutionState;
  }

  async function removeJobLibraryCard(job) {
    if (job.data_class !== "CANONICAL_CONFIRMED") return LocalJobLifecycle.removeCard(Demo, Demo.DEMO_STORES.jobs, job.job_context_id);
    const database = await Truth.openDatabase();
    try {
      const revision = JobContext.latestRevision((await JobContext.currentRecords(database, job.job_context_id)).job_context_revisions, job.job_context_id);
      if (revision?.revision_id !== job.revision_id) throw new Error("context_version_conflict");
      await JobContext.persistRemoval(database, revision);
    } finally { database.close(); }
  }

  async function selectSavedJobSources(archiveId) {
    // A newly selected archive must never leave the previous source actionable
    // while its bytes are loading, or after restoration fails.
    byId("job-link-input").value = "";
    configureJobImportType("Document");
    const selectionVersion = jobSelectionVersion;
    const database = await Truth.openDatabase();
    let restored;
    try {
      restored = await RawSource.resolveArchive(database, archiveId, "JOB");
      const modelMode = currentAriadneMode() === "model";
      const importState = await jobSourceImportState(restored.sources.map(entry => entry.source_document.source_document_id), database, modelMode);
      const sources = [];
      for (const resolved of restored.sources) {
        const document = resolved.source_document;
        sources.push({ file: resolved.file, name: document.filename, size: resolved.file.size,
          mime_type: document.mime_type, source_type: document.source_type, content_hash: document.content_hash,
          source_document_id: document.source_document_id, source_url: restored.source_url, captured_via: document.provenance?.captured_via || "JOB_FILE_PICKER",
          batch_id: document.batch_id, import_type: "Document", sizeLabel: formatBytes(resolved.file.size),
          import_state: importState });
      }
      if (selectionVersion !== jobSelectionVersion) return;
      selectedJobSources = sources;
      selectedJobArchiveId = archiveId;
      byId("saved-job-source-select").value = archiveId;
      byId("job-source-name").value = byId("saved-job-source-select").selectedOptions[0]?.dataset.displayName || "";
      byId("job-link-input").value = restored.source_url || "";
    } catch (error) {
      if (selectionVersion !== jobSelectionVersion) return;
      throw error;
    } finally { database.close(); }
    jobModelConsentBundle = null;
    applyJobSelectionState(selectedJobSources[0].import_state, currentAriadneMode() === "model", true);
    await renderAwaitingJobReviews({ reset: true });
    if (selectionVersion !== jobSelectionVersion) return;
    byId("job-page-message").textContent = "已按保存顺序恢复原件和职位链接；尚未发起新的分析。";
    byId("job-page-message").classList.remove("error");
  }

  function jobCardMarkup(job) {
    const canonical = job.data_class === "CANONICAL_CONFIRMED";
    const stateBadge = canonical ? "" : '<span class="v1-review-chip">演示数据</span>';
    const state = JobApplications ? jobApplicationRecords.get(job.job_context_id) || JobApplications.initial(job.job_context_id) : null;
    const sourceLink = JobApplications?.sourceLink(job);
    const chip = state ? `<span class="v1-type-chip v1-job-stage-placeholder" aria-hidden="true">${JobApplications.STAGES[state.stage]}</span>` : '<span class="v1-type-chip">职位描述</span>';
    const card = `<a class="v1-candidate-card job" data-transition-key="job:${escapeHtml(job.job_context_id)}" href="/job-detail.html?job=${encodeURIComponent(job.job_context_id)}"><div class="v1-card-top">${chip}${stateBadge}</div><h3>${escapeHtml(job.title)}</h3><p class="v1-card-subtitle">${escapeHtml(cardSubtitleText(job.company, job.location))}</p><p class="v1-card-summary">${escapeHtml(job.summary)}</p><ul>${(job.requirements || []).slice(0, 3).map((item) => `<li>${escapeHtml(item.label)}</li>`).join("")}</ul></a>`;
    const externalLink = sourceLink ? `<a class="v1-job-source-link" href="${escapeHtml(sourceLink.href)}" target="_blank" rel="noopener noreferrer" aria-label="打开${escapeHtml(job.title)}的原始职位链接"><span>职位链接</span><small>${escapeHtml(sourceLink.visible)}</small></a>` : "";
    if (!JobApplications && !externalLink) return card;
    // Keep the dropdown trigger outside the link, while sharing its visual alignment.
    const stageSelect = JobApplications ? `<button type="button" class="runtime-selector v1-job-stage-select" data-job-stage="${escapeHtml(job.job_context_id)}" data-stage="${state.stage}" data-job-title="${escapeHtml(job.title)}" data-revision="${state.revision}" aria-label="${escapeHtml(job.title)}的投递状态：${JobApplications.STAGES[state.stage]}" aria-haspopup="listbox" aria-controls="job-stage-options" aria-expanded="false"><span>${JobApplications.STAGES[state.stage]}</span><span class="runtime-chevron vi-icon" data-icon="chevron-down" aria-hidden="true"></span></button>` : "";
    return `<article class="v1-job-tracked-card${externalLink ? " has-source-link" : ""}">${card}${stageSelect}${externalLink}</article>`;
  }

  function jobGuideCardMarkup() {
    return `<a class="v1-add-guide-card job" data-transition-key="job-guide" href="/jd-import.html"><span class="v1-add-guide-icon" aria-hidden="true"></span><span><b>添加职位描述</b></span><p class="v1-guide-copy"><span>点击进入导入页面，建立期望职位卡片。</span><span aria-hidden="true">原件保存在工作区，发送模型前需确认</span></p></a>`;
  }

  async function localizedJobRecords(records) {
    return Promise.all(records.map(async (record) => {
      if (record.job_context_id !== Demo.JOB_FIXTURE.job_context_id || record.copy_locale === "zh-CN") return record;
      const migrated = { ...Demo.clone(Demo.JOB_FIXTURE), imported_from: Demo.clone(record.imported_from || {}), ai_recognized: record.ai_recognized || false, updated_at: new Date().toISOString() };
      await Demo.put(Demo.DEMO_STORES.jobs, migrated);
      return migrated;
    }));
  }

  async function canonicalJobRevision(jobContextId, database = null) {
    if (!Truth || !JobContext) return null;
    const owned = !database;
    const db = database || await Truth.openDatabase();
    try {
      const { job_context_revisions: revisions, job_context_lifecycle: lifecycle } = await JobContext.currentRecords(db, jobContextId);
      return JobContext.activeRevisions(revisions, lifecycle).find((entry) => entry.context_id === jobContextId) || null;
    } finally { if (owned) db.close(); }
  }

  async function readJobLibrary() {
    const records = await localizedJobRecords(await Demo.getAll(Demo.DEMO_STORES.jobs));
    const database = await Truth.openDatabase();
    let current;
    try { current = await JobContext.currentRecords(database, null, { sources: true }); } finally { database.close(); }
    const { job_context_revisions: revisions, job_context_lifecycle: lifecycle, source_documents: sources } = current;
    const canonical = JobContext.activeRevisions(revisions, lifecycle).map(revision => JobContext.recordForUi(revision, sources));
    const legacy = LocalJobLifecycle ? LocalJobLifecycle.libraryJobs(records) : records;
    const canonicalIds = new Set(canonical.map(job => job.job_context_id));
    const removed = new Set(lifecycle.map(entry => entry.context_id));
    return { canonical, legacy: legacy.filter((job) => !canonicalIds.has(job.job_context_id) && !removed.has(job.job_context_id)), revisions, sources };
  }

  async function renderJobLibrary() {
    const rendering = ++jobLibraryRender;
    const { canonical, legacy, revisions, sources } = await readJobLibrary();
    const jobs = [...canonical, ...legacy];
    const applications = JobApplications ? await JobApplications.all() : new Map();
    if (rendering !== jobLibraryRender) return;
    jobApplicationRecords = applications;
    const visible = JobApplications ? JobApplications.orderJobs(jobs, applications) : jobs;
    const grid = byId("job-card-grid");
    jobStageMenu?.close();
    grid.innerHTML = jobGuideCardMarkup() + visible.map(jobCardMarkup).join("");
    libraryEditor?.decorate(visible);
    await window.AriadneCardFiles?.mountLibrary(grid, "JOB", revisions, sources);
    window.requestAnimationFrame(playPendingCardReturn);
  }

  function jobWorkingEdits() {
    if (!activeJobWorkingProposal || !byId("job-working-form")) return {};
    return CardEdits.jobFields(activeJobWorkingProposal.payload, field =>
      byId(field === "title" ? "job-working-title-input" : `job-working-${field}`).value);
  }

  function currentJobConversationSubject() {
    if (activeJobWorkingProposal) return JobContext.workingSubjectFor(activeJobWorkingProposal, jobWorkingEdits());
    return activeJobRevision;
  }

  function setJobWorkspaceProgress(steps, currentIndex = steps.length - 1) {
    ModelWorkspaceUI.renderProgress(byId("job-understanding-events"), steps, currentIndex);
  }

  function jobModelWaitCopy(startedAt) {
    const elapsedSeconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    if (elapsedSeconds < 15) return "ARIADNE AI 正在理解职位 · 请求已发送";
    const minutes = Math.floor(elapsedSeconds / 60);
    const seconds = elapsedSeconds % 60;
    const elapsed = minutes ? `${minutes} 分${seconds ? ` ${seconds} 秒` : ""}` : `${seconds} 秒`;
    return `ARIADNE AI 正在理解职位 · 已等待 ${elapsed}`;
  }

  function startJobModelWaitStatus() {
    if (jobModelWaitTimer) window.clearInterval(jobModelWaitTimer);
    const startedAt = Date.now();
    const update = () => ProcessingIndicator.set(byId("job-workspace-processing"), {
      active: true,
      copy: jobModelWaitCopy(startedAt),
      boundary: "原件已安全保存在本机；长文本或图片可能需要几分钟，等待期间不会改用本地结果。",
      state: "MODEL_PROCESSING",
    });
    update();
    jobModelWaitTimer = window.setInterval(update, 15_000);
  }

  function stopJobModelWaitStatus() {
    if (jobModelWaitTimer) window.clearInterval(jobModelWaitTimer);
    jobModelWaitTimer = null;
  }

  function setJobProcessingState(state, copy) {
    const modelMode = refreshJobImportGate().authority.runtime.mode === "model";
    ProcessingIndicator.set(byId("job-processing"), {
      active: !["READY_FOR_REVIEW", "WORKING_READY", "CANCELLED", "FAILED"].includes(state),
      copy,
      boundary: modelMode ? "正在等待模型时不会改用本地结果" : "仅保存原件 · 不进行识别或分析",
      state,
    });
  }

  function showJobModelProcessingWorkspace(sourceName) {
    activeJobWorkingProposal = null;
    activeJobConversationSession = null;
    window.AriadneRuntimeSelection?.bind("job-workspace-composer", "job_conversation", null);
    byId("job-workspace-conversation").innerHTML = '<p class="v1-conversation-empty">职位理解完成后，可以在这里继续对话。</p>';
    ProcessingIndicator.clear(byId("job-workspace-conversation-status"));
    ProductShell.showWorkspace(jobSharedWorkspace(), { source_name: sourceName || "当前职位来源", processing: true, model_workspace_ui: ModelWorkspaceUI, embedded: isEmbeddedDetail });
    setJobWorkspaceProgress(["正在读取职位材料", "正在理解职位内容", "正在提取职位要求", "正在生成职位信息"], 0);
    startJobModelWaitStatus();
  }

  async function showJobWorkingWorkspace(proposal) {
    const version = jobSelectionVersion;
    const checked = Truth.validateProposal(proposal);
    if (checked.proposal_type !== "JOB_CONTEXT" || checked.status !== "AWAITING_REVIEW") throw new Error("job_working_proposal_invalid");
    activeJobWorkingProposal = checked;
    activeJobRevision = null;
    activeJobConversationSession = null;
    const payload = JobContext.validateJobPayload(checked.payload);
    byId("job-working-title-input").value = payload.title || "";
    byId("job-working-company").value = payload.company || "";
    byId("job-working-location").value = payload.location || "";
    byId("job-working-summary").value = payload.summary || "";
    byId("job-working-requirements").value = (payload.requirements || []).map((item) => item.detail).join("\n");
    setJobWorkspaceProgress(["职位材料已准备", "职位内容已读取", "模型已完成理解", "Working Job 已生成"]);
    byId("job-review-surface").classList.add("hidden");
    const database = await Truth.openDatabase();
    try {
      const sourceDocuments = await JobContext.getAll(database, "source_documents");
      if (version !== jobSelectionVersion) return;
      const activeJobSourceDocuments = checked.source_document_ids.map((sourceId) => sourceDocuments.find((entry) => entry.source_document_id === sourceId)).filter(Boolean);
      const sourceName = activeJobSourceDocuments.map((entry) => entry.filename || entry.label).filter(Boolean).join("、") || selectedJobSource?.name || "当前职位来源";
      ProductShell.showWorkspace(jobSharedWorkspace(), { source_name: sourceName, processing: false, model_workspace_ui: ModelWorkspaceUI, embedded: isEmbeddedDetail });
      byId("job-workspace-save").disabled = false;
      byId("job-workspace-save-status").textContent = "";
      const restored = await restoreJobConversation(database, JobContext.contextIdForProposal(checked));
      if (version === jobSelectionVersion && activeJobWorkingProposal === checked) renderJobConversationMessages(restored.messages);
    } finally { database.close(); }
  }

  async function reopenJobWorkspace() {
    const version = jobSelectionVersion;
    const sourceIds = selectedJobSources.map(source => source.source_document_id);
    const database = await Truth.openDatabase();
    let latest;
    try {
      latest = (await JobContext.getAll(database, "context_proposals"))
        .filter((proposal) => proposal.proposal_type === "JOB_CONTEXT" && proposal.status === "AWAITING_REVIEW"
          && JSON.stringify(proposal.source_document_ids) === JSON.stringify(sourceIds)
          && (proposal.warnings || []).includes("model_generated_non_authoritative"))
        .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))[0] || null;
    } finally { database.close(); }
    if (version !== jobSelectionVersion) return;
    if (!latest) throw new Error("job_working_proposal_missing");
    await showJobWorkingWorkspace(latest);
  }

  async function saveJobWorkingWorkspace() {
    if (!activeJobWorkingProposal) return;
    const button = byId("job-workspace-save");
    button.disabled = true;
    ProductShell.setFeedback(byId("job-workspace-save-status"), { state: "PENDING", copy: "正在保存…" });
    let database;
    try {
      database = await Truth.openDatabase();
      const outcome = await JobContext.persistReview(database, activeJobWorkingProposal, "CONFIRM", jobWorkingEdits());
      transitionJobImportLifecycle(ModelImportLifecycle.STATES.SAVED);
      ProductShell.setFeedback(byId("job-workspace-save-status"), { state: "SUCCESS", copy: "已保存为不可变职位版本。" });
      const sourceKey = `job:${outcome.revision.context_id}`;
      if (!completeEmbeddedImport("jd", sourceKey)) window.location.assign(`/job-detail.html?job=${encodeURIComponent(outcome.revision.context_id)}`);
    } catch (error) {
      button.disabled = false;
      ProductShell.setFeedback(byId("job-workspace-save-status"), { state: "FAILURE", copy: error?.message === "context_version_conflict" ? "职位版本已经变化，请重新打开后保存。" : "保存失败，请重试。" });
      throw error;
    } finally { database?.close(); }
  }

  function showJobSource(source) {
    selectedJobSource = source;
    SourceInput.renderBundlePreview({
      container: byId("job-file-preview"), list: byId("job-source-preview-list"), picker: byId("job-file-section"),
    }, selectedJobImportType === "Paste" ? [] : selectedJobSources, { reveal: true });
    refreshJobImportGate();
  }

  function resetJobSource() {
    window.clearTimeout(jobPasteTimer); jobPasteTimer = null; jobPastePending = false;
    jobSelectionVersion += 1;
    selectedJobSource = null;
    selectedJobSources = [];
    selectedJobArchiveId = null;
    jobModelConsentBundle = null;
    byId("job-review-surface").classList.add("hidden");
    byId("job-review-list").innerHTML = "";
    SourceInput.renderBundlePreview({ container: byId("job-file-preview"), list: byId("job-source-preview-list"), picker: byId("job-file-section") }, []);
    byId("job-page-message").textContent = "";
    byId("job-page-message").classList.remove("error");
    jobExecutionState = "IDLE";
    jobImportLifecycle = null;
    refreshJobImportGate();
  }

  function configureJobImportType(type) {
    selectedJobImportType = type;
    jobSourceInputBinding?.invalidate();
    byId("saved-job-source-select").value = "";
    byId("job-source-name").value = "";
    byId("job-import-types").querySelectorAll("button").forEach((item) => item.setAttribute("aria-pressed", String(item.dataset.jobImportType === type)));
    byId("job-paste-section").classList.toggle("hidden", type !== "Paste");
    byId("job-file-section").classList.toggle("hidden", type === "Paste");
    if (type !== "Paste") byId("job-file-input").accept = ".pdf,.png,.jpg,.jpeg,.docx,application/pdf,image/png,image/jpeg,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    resetJobSource();
  }

  async function jobSourceImportState(sourceIds, database, modelMode = false) {
    // The ordered bundle, not any one of its files, identifies a Job.
    // One snapshot covers all originals, including removed Job filtering.
    const ids = JSON.stringify(sourceIds);
    const records = await window.AriadneCurrentRecords.read(database,
      ["context_proposals", "job_context_revisions", "job_context_lifecycle", "source_documents"]);
    const pending = records.context_proposals.filter(proposal => proposal.proposal_type === "JOB_CONTEXT"
      && proposal.status === "AWAITING_REVIEW" && JSON.stringify(proposal.source_document_ids) === ids);
    const modelGenerated = proposal => proposal.warnings?.includes("model_generated_non_authoritative");
    if (modelMode && pending.some(modelGenerated)) return "WORKSPACE";
    if (pending.some(proposal => !modelGenerated(proposal))) return "PENDING_REVIEW";
    const active = JobContext.activeRevisions(records.job_context_revisions, records.job_context_lifecycle);
    if (active.some(revision => JSON.stringify(revision.provenance?.source_document_ids) === ids)) return "ACTIVE";
    const stored = new Set(records.source_documents.map(document => document.source_document_id));
    return sourceIds.every(id => stored.has(id)) ? "RETRY" : "NEW";
  }

  function applyJobSelectionState(state, modelMode, archived = false) {
    const states = ModelImportLifecycle.STATES;
    const actionable = modelMode && { WORKSPACE: states.WORKING, PENDING_REVIEW: states.REVIEWING, ACTIVE: states.SAVED }[state];
    beginJobImportLifecycle(actionable || (archived ? states.SOURCE_STORED : states.SOURCE_SELECTED));
    showJobSource(selectedJobSources[0]);
  }

  async function refreshJobFileSelection(sources, selectionVersion) {
    const modelMode = currentAriadneMode() === "model";
    const database = await Truth.openDatabase();
    let state;
    try { state = await jobSourceImportState(sources.map(source => source.source_document_id), database, modelMode); }
    finally { database.close(); }
    if (selectionVersion !== jobSelectionVersion) return;
    selectedJobSources = sources.map(source => ({ ...source, import_state: state }));
    applyJobSelectionState(state, modelMode);
    await renderAwaitingJobReviews({ reset: true });
  }

  async function acceptJobFiles(files, { replace = false, captured_via: capturedVia = "FILE_PICKER" } = {}) {
    const selectionVersion = ++jobSelectionVersion;
    jobModelConsentBundle = null;
    const selectedFiles = Array.from(files || []);
    const batchKey = !replace && selectedJobSources[0]?.batch_id ? selectedJobSources[0].batch_id : `job-batch-${crypto.randomUUID()}`;
    const sourceUrl = byId("job-link-input")?.value.trim() || null;
    const { prepared, rejected } = await prepareSelectedFiles(selectedFiles, file =>
      LocalJob.prepareSource(file, batchKey, { source_url: sourceUrl }));
    if (selectionVersion !== jobSelectionVersion) return;
    const incoming = LocalContextLifecycle.uniqueSources(prepared).map(source =>
      ({ ...source, captured_via: capturedVia, sizeLabel: formatBytes(source.size), import_type: "Document" }));
    const previousCount = replace ? 0 : selectedJobSources.length;
    const merged = SourceInput.mergeSources(selectedJobSources, incoming, { replace });
    const addedCount = merged.length - previousCount;
    if (incoming.length && (addedCount || replace)) {
      await refreshJobFileSelection(merged, selectionVersion);
      if (selectionVersion !== jobSelectionVersion) return;
      selectedJobArchiveId = null;
      byId("saved-job-source-select").value = "";
      if (replace) byId("job-source-name").value = "";
    }
    const duplicateCount = prepared.length - addedCount;
    const rejectedCount = rejected.length;
    const activeCount = selectedJobSources.filter(source => source.import_state === "ACTIVE").length;
    const pendingCount = selectedJobSources.filter(source => source.import_state === "PENDING_REVIEW").length;
    const messages = [];
    if (selectedJobSources.length) messages.push(`已选择 ${selectedJobSources.length} 份原件。`);
    if (duplicateCount) messages.push(`${duplicateCount} 个完全相同的文件已合并处理。`);
    if (activeCount) messages.push(`${activeCount} 个来源已导入，不会重复生成。`);
    if (pendingCount) messages.push(`${pendingCount} 个来源将恢复现有待审核草稿。`);
    if (rejectedCount) {
      const reasons = [...new Set(rejected.map(jobErrorCopy))];
      messages.push(`${rejectedCount} 个文件未能导入。${reasons.join(" ")}`);
    }
    byId("job-page-message").textContent = messages.join(" ");
    byId("job-page-message").classList.toggle("error", rejectedCount > 0 || !selectedJobSources.length);
    refreshJobImportGate();
    return rejectedCount ? 0 : addedCount;
  }

  async function readJobSourceForModel(database, source, sourceDocument, runtimeSnapshot, signal) {
    signal?.throwIfAborted();
    const resolved = await LocalJob.resolveRawSource(database, sourceDocument);
    signal?.throwIfAborted();
    const dataUrl = await LocalJob.readAsDataURL(resolved.file || resolved.blob, sourceDocument.mime_type);
    signal?.throwIfAborted();
    const image = ["image/png", "image/jpeg"].includes(sourceDocument.mime_type);
    const response = await (globalThis.AriadneTransport || globalThis).fetch("/api/local-source-read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        filename: sourceDocument.filename,
        media_type: sourceDocument.mime_type,
        material_type: "JOB",
        source_document_id: sourceDocument.source_document_id,
        expected_content_hash: sourceDocument.content_hash,
        runtime_snapshot: runtimeSnapshot,
        ...(image ? { image_data_url: dataUrl } : { document_data_url: dataUrl }),
      }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.read_only !== true || result?.writeback !== false || result?.model_call_made !== false || result?.network_call_made !== false) {
      throw new Error(result?.error || "job_model_source_preparation_invalid");
    }
    return {
      preparation_result: result,
      source_input: image ? { source_document_id: sourceDocument.source_document_id, image_data_url: dataUrl }
        : sourceDocument.mime_type === "application/pdf" ? { source_document_id: sourceDocument.source_document_id, document_data_url: dataUrl } : null,
    };
  }

  async function callJobModelRuntime(request, signal) {
    const signatureResponse = await (globalThis.AriadneTransport || globalThis).fetch("/api/job-model-import-runtime-signature", { cache: "no-store", signal });
    const signaturePayload = await signatureResponse.json().catch(() => null);
    if (!signatureResponse.ok || !JobModel.runtimeSignaturesMatch(JobModel.runtimeSignature(), signaturePayload?.runtime_signature)) {
      const error = new Error("RUNTIME_CONTRACT_VERSION_MISMATCH");
      error.code = "RUNTIME_CONTRACT_VERSION_MISMATCH";
      error.network_call_made = false;
      throw error;
    }
    const response = await (globalThis.AriadneTransport || globalThis).fetch("/api/job-model-structure", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify(request),
    });
    const result = await response.json().catch(() => ({ error: "deepseek_response_malformed", network_call_made: true }));
    if (!response.ok) {
      const error = new Error(result.error || "deepseek_provider_http_error");
      error.code = result.error || "deepseek_provider_http_error";
      error.failure_layer = result.failure_layer || "provider";
      error.network_call_made = result.network_call_made === true;
      throw error;
    }
    return result;
  }

  async function openJobModelConsent() {
    await prepareCurrentJobPaste();
    if (!JobModel || !selectedJobSource || !selectedJobSources.length) throw new Error("job_model_source_bundle_invalid");
    const gate = JobModel.assertEligibleGate(refreshJobImportGate());
    const selectionVersion = jobSelectionVersion;
    const selectedRuntime = runtimeIdentity(gate.authority.runtime);
    const displayName = RawSource.archiveName(byId("job-source-name").value);
    const sources = selectedJobSources.map(source => ({ ...source, source_url: byId("job-link-input").value.trim() || null }));
    const database = await Truth.openDatabase();
    let sourceDocuments, archive;
    try {
      sourceDocuments = await SourceInput.persistDurableBundle({
        database,
        sources,
        sourceDocumentFor: LocalJob.sourceDocumentFor,
        persistDurableSource: LocalJob.persistCanonicalSource,
      });
      archive = await RawSource.persistArchive(database, sourceDocuments, sources[0]?.source_url || null, displayName);
    } finally { database.close(); }
    const consentBundle = await JobModel.sourceBundleFor(sources, sourceDocuments);
    const currentGate = refreshJobImportGate();
    if (selectionVersion !== jobSelectionVersion || currentGate.authority.runtime.mode !== "model"
      || selectedRuntime !== runtimeIdentity(currentGate.authority.runtime)
      || displayName !== RawSource.archiveName(byId("job-source-name").value)
      || (byId("job-link-input").value.trim() || null) !== sources[0].source_url) throw new Error("job_model_consent_mismatch");
    JobModel.assertEligibleGate(currentGate);
    selectedJobArchiveId = archive.source_document_id;
    if (jobImportLifecycle?.state === ModelImportLifecycle.STATES.SOURCE_SELECTED) transitionJobImportLifecycle(ModelImportLifecycle.STATES.SOURCE_STORED);
    jobModelConsentSelectionVersion = selectionVersion;
    jobModelConsentRuntimeIdentity = selectedRuntime;
    jobModelConsentId = `consent-job-model-import-${crypto.randomUUID()}`;
    // Execution must consume the same source snapshot that the user approved,
    // including a link entered after the files were selected.
    selectedJobSources = sources;
    selectedJobSource = sources[0] || null;
    jobModelConsentBundle = consentBundle;
    byId("job-model-consent-provider").textContent = gate.authority.runtime.provider === "codex" ? "Codex / OpenAI" : gate.authority.runtime.provider;
    byId("job-model-consent-model").textContent = gate.authority.runtime.model;
    const dialog = byId("job-model-consent-dialog");
    if (!dialog.open) dialog.showModal();
  }

  function runJobModelProcessing(gate, confirmedAt, consentId) {
    if (activeJobModelOperation?.consentId === consentId) return activeJobModelOperation.promise;
    const promise = executeJobModelProcessing(gate, confirmedAt, consentId);
    activeJobModelOperation = { consentId, promise };
    promise.then(
      () => { if (activeJobModelOperation?.promise === promise) activeJobModelOperation = null; },
      () => { if (activeJobModelOperation?.promise === promise) activeJobModelOperation = null; },
    );
    return promise;
  }

  async function executeJobModelProcessing(gate, confirmedAt, consentId) {
    JobModel.assertEligibleGate(gate);
    const sources = [...selectedJobSources];
    const source = sources[0];
    const sourceBundle = jobModelConsentBundle;
    if (!source || !sourceBundle || JSON.stringify(sourceBundle.source_document_ids) !== JSON.stringify(sources.map((entry) => entry.source_document_id))) throw new Error("job_model_source_bundle_invalid");
    const runtimeSnapshot = JobModel.createRuntimeSnapshot({ operation: gate.operation, runtime: gate.authority.runtime });
    const consent = JobModel.consentFor(sourceBundle, runtimeSnapshot, confirmedAt, consentId);
    const selectionVersion = jobSelectionVersion;
    const selectedRuntime = runtimeIdentity(gate.authority.runtime);
    const operationIdentity = await JobModel.operationIdentityFor(sourceBundle, runtimeSnapshot, consent);
    const isCurrentSelection = () => selectionVersion === jobSelectionVersion
      && selectedRuntime === runtimeIdentity(refreshJobImportGate().authority.runtime);
    if (!isCurrentSelection()) throw new Error("job_model_consent_mismatch");
    if (jobImportLifecycle?.state !== ModelImportLifecycle.STATES.SOURCE_STORED) throw new Error("job_import_source_not_stored");
    const attemptGeneration = ++jobModelAttemptGeneration;
    const abortController = new AbortController();
    jobProcessingInProgress = true;
    transitionJobImportLifecycle(ModelImportLifecycle.STATES.MODEL_PROCESSING);
    jobBatchAbortController = abortController;
    byId("replace-job-file").textContent = "取消本次理解";
    showJobModelProcessingWorkspace(sources.map((entry) => entry.name).join("、"));
    refreshJobImportGate();
    let database = null;
    let run = null;
    try {
      await ConversationUI.waitForIndicatorPaint();
      database = await Truth.openDatabase();
      await Truth.persistRecord(database, "runtime_snapshots", runtimeSnapshot);
      run = JobModel.processingRunFor(source, runtimeSnapshot.snapshot_id, "PENDING", { run_id: `run-${operationIdentity.operation_id}` });
      if (!await JobModel.claimProcessingRun(database, run)) return;
      const sourceDocuments = [];
      for (const entry of sources) {
        const sourceDocument = await RawSource.sourceDocumentForId(database, entry.source_document_id);
        await RawSource.resolveRawSource(database, sourceDocument);
        sourceDocuments.push(sourceDocument);
      }
      const startedAt = new Date().toISOString();
      run = JobModel.processingRunFor(source, runtimeSnapshot.snapshot_id, "RUNNING", { run_id: run.run_id, started_at: startedAt });
      await Truth.persistRecord(database, "processing_runs", run);
      setJobWorkspaceProgress(["职位材料已准备", "正在理解职位内容", "正在提取职位要求", "正在生成职位信息"], 1);
      const sourceReadResults = await mapSourceReads(sourceDocuments, (sourceDocument, index) => readJobSourceForModel(database, sources[index], sourceDocument, runtimeSnapshot, abortController.signal), abortController.signal);
      const preparations = JobModel.boundedBundlePreparations(sourceDocuments, sourceReadResults.map((entry) => entry.preparation_result));
      const sourceInputs = sourceReadResults.map((entry) => entry.source_input).filter(Boolean);
      if (abortController.signal.aborted) throw Object.assign(new Error("job_model_import_cancelled"), { name: "AbortError" });
      setJobWorkspaceProgress(["职位材料已准备", "职位内容已读取", "正在提取职位要求", "正在生成职位信息"], 2);
      const request = JobModel.requestFor({ source_bundle: sourceBundle, source_documents: sourceDocuments, source_preparations: preparations, source_inputs: sourceInputs, snapshot: runtimeSnapshot, run, consent, operation_identity: operationIdentity });
      if (!isCurrentSelection()) throw new Error("job_model_consent_mismatch");
      const result = await callJobModelRuntime(request, abortController.signal);
      setJobWorkspaceProgress(["职位材料已准备", "职位内容已读取", "职位要求已提取", "正在生成职位信息"], 3);
      const proposal = JobModel.proposalFor({ sources, source_documents: sourceDocuments, source_preparations: preparations, source_bundle: sourceBundle, run, result, snapshot: runtimeSnapshot });
      const isCurrent = () => attemptGeneration === jobModelAttemptGeneration && isCurrentSelection()
        && JSON.stringify(selectedJobSources.map((entry) => entry.source_document_id)) === JSON.stringify(sourceBundle.source_document_ids);
      await JobModel.persistSuccessfulResult(database, run, proposal, abortController.signal, isCurrent);
      if (!isCurrent()) throw new Error("job_model_processing_run_stale");
      transitionJobImportLifecycle(ModelImportLifecycle.STATES.WORKING);
      setJobProcessingState("WORKING_READY", "Working Job 已生成");
      await showJobWorkingWorkspace(proposal);
      byId("job-page-message").textContent = "已从真实来源生成非权威 Working Job；编辑或继续对话后，由你保存为正式职位。";
      byId("job-page-message").classList.remove("error");
    } catch (error) {
      if (database && run && ["PENDING", "RUNNING"].includes(run.status)) {
        const terminal = error?.name === "AbortError"
          ? Truth.cancelProcessingRun(run, new Date().toISOString())
          : JobModel.processingRunFor(source, runtimeSnapshot.snapshot_id, "FAILED", { run_id: run.run_id, started_at: run.started_at || new Date().toISOString(), error_code: String(error?.code || error?.message || "job_model_execution_failed").slice(0, 180) });
        await Truth.persistRecord(database, "processing_runs", terminal);
      }
      if (jobImportLifecycle?.state === ModelImportLifecycle.STATES.MODEL_PROCESSING) transitionJobImportLifecycle(ModelImportLifecycle.STATES.MODEL_FAILED);
      if (error?.name === "AbortError") {
        byId("job-ai-workspace").classList.add("hidden");
        document.body.classList.remove("v1-workspace-open", "v1-workspace-view");
        byId("job-page-message").textContent = "本次 ARIADNE AI 职位理解已取消；没有保存模型职位提案，也没有执行本地整理。";
        byId("job-page-message").classList.remove("error");
        return;
      }
      error.jobModelExecution = true;
      throw error;
    } finally {
      database?.close?.();
      if (attemptGeneration === jobModelAttemptGeneration) {
        stopJobModelWaitStatus();
        jobBatchAbortController = null;
        jobProcessingInProgress = false;
        byId("replace-job-file").textContent = "替换";
        byId("job-processing").classList.add("hidden");
        refreshJobImportGate();
      }
    }
  }

  async function runJobProcessing() {
    await prepareCurrentJobPaste();
    if (jobProcessingInProgress || !selectedJobSources.length) return;
    const sources = [...selectedJobSources];
    const sourceUrl = byId("job-link-input").value.trim() || null, displayName = byId("job-source-name").value.trim();
    if (!displayName) { byId("job-page-message").textContent = "请填写原件名称，例如：公司 · 职位，方便以后查找。"; byId("job-source-name").focus(); return; }
    jobProcessingInProgress = true;
    refreshJobImportGate();
    try {
      const { documents, archive } = await archiveSelectedSources({ sources, adapter: LocalJob, sourceUrl, displayName });
      const selectionUnchanged = JSON.stringify(selectedJobSources.map(source => source.source_document_id)) === JSON.stringify(sources.map(source => source.source_document_id));
      if (selectionUnchanged) { selectedJobArchiveId = archive.source_document_id; beginJobImportLifecycle(ModelImportLifecycle.STATES.SOURCE_STORED); }
      byId("job-page-message").textContent = selectionUnchanged
        ? `已保存 ${documents.length} 份原件，未识别或分析。接入 AI 后可从上方选择原件继续。`
        : `已保存 ${documents.length} 份原件；当前选择已变化，新材料还需保存。`;
      byId("job-page-message").classList.remove("error");
    } catch (error) {
      byId("job-page-message").textContent = "原件保存未完成，请重试；已成功保存的文件会保留。";
      byId("job-page-message").classList.add("error");
    } finally {
      jobProcessingInProgress = false;
      refreshJobImportGate();
      await renderSavedJobSources();
    }
  }

  function jobReviewMarkup(proposal, position, total) {
    const job = proposal.payload;
    const requirements = (job.requirements || []).map((item) => item.detail).join("\n");
    const unresolved = (job.uncertainties || []).length ? ` · ${job.uncertainties.length} 个字段需要确认` : "";
    const modelProposal = proposal.warnings?.includes("model_generated_non_authoritative") || Object.values(job.field_provenance || {}).some((origin) => origin === "MODEL_PROPOSED");
    const title = modelProposal ? "职位描述 · ARIADNE AI 提案" : "职位描述 · 本地结构化草稿";
    const note = modelProposal ? `真实来源已保存在本地${unresolved}；模型理解尚未成为正式职位。` : `真实来源已保存在本地${unresolved}；确定性抽取不代表语义保证。`;
    const resultLabel = modelProposal ? "模型理解结果" : "本地整理结果";
    return `<article class="v1-review-card" data-job-proposal-id="${escapeHtml(proposal.proposal_id)}"><p class="v1-review-progress">第 ${position} / ${total} 条</p><h3>${escapeHtml(title)}</h3><p class="v1-review-note">${escapeHtml(note)}</p><section class="v1-review-item"><div class="v1-review-source"><p class="v1-section-label">来源证据</p><p class="v1-review-evidence">${escapeHtml(proposal.grounding_refs?.[0]?.excerpt_or_reference || "原始来源已保留")}</p><small>${escapeHtml(proposal.grounding_refs?.[0]?.location || "document")}</small></div><div class="v1-review-result"><p class="v1-section-label">${escapeHtml(resultLabel)}</p><label>职位名称<input data-job-field="title" value="${escapeHtml(job.title || "")}"></label><label>公司<input data-job-field="company" value="${escapeHtml(job.company || "")}"></label><label>地点<input data-job-field="location" value="${escapeHtml(job.location || "")}"></label><label>摘要<textarea data-job-field="summary">${escapeHtml(job.summary || "")}</textarea></label><label>任职要求（每行一条）<textarea data-job-field="requirements">${escapeHtml(requirements)}</textarea></label></div></section><div class="v1-button-row"><button type="button" class="v1-primary-button" data-job-review-action="confirm">确认并创建职位版本</button><button type="button" class="v1-tertiary-button" data-job-review-action="reject">拒绝</button></div></article>`;
  }

  async function renderAwaitingJobReviews({ advance = false, reset = false, isCurrent = () => true } = {}) {
    if (!JobContext || !byId("job-review-surface")) return [];
    const version = jobSelectionVersion;
    const selectedSourceIds = selectedJobSources.map(source => source.source_document_id);
    let pending = [];
    if (selectedJobSource?.import_state === "PENDING_REVIEW") {
      const database = await Truth.openDatabase();
      try {
        pending = (await JobContext.getAll(database, "context_proposals"))
          .filter((proposal) => proposal.proposal_type === "JOB_CONTEXT" && proposal.status === "AWAITING_REVIEW")
          .filter((proposal) => !proposal.warnings?.includes("model_generated_non_authoritative"))
          .filter((proposal) => selectedSourceIds.length > 0 && JSON.stringify(proposal.source_document_ids) === JSON.stringify(selectedSourceIds))
          .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.proposal_id.localeCompare(b.proposal_id));
      } finally { database.close(); }
    }
    if (version !== jobSelectionVersion || !isCurrent()) return [];
    if (reset || !jobReviewSessionTotal) { jobReviewSessionTotal = pending.length; jobReviewSessionResolved = 0; }
    else if (advance) jobReviewSessionResolved += 1;
    if (pending.length > jobReviewSessionTotal - jobReviewSessionResolved) jobReviewSessionTotal = jobReviewSessionResolved + pending.length;
    byId("job-review-surface").classList.toggle("hidden", !pending.length);
    const modelReview = pending[0] && (pending[0].warnings?.includes("model_generated_non_authoritative") || Object.values(pending[0].payload?.field_provenance || {}).some((origin) => origin === "MODEL_PROPOSED"));
    byId("job-review-heading").textContent = modelReview ? "ARIADNE AI 职位提案" : "职位结构化草稿";
    byId("job-review-heading").nextElementSibling.textContent = modelReview ? "模型结果来自真实职位来源，尚未成为正式职位；请逐字段审核。" : "结果来自本地确定性抽取，可能保留未知字段；请以原始职位材料为准逐条审核。";
    byId("job-review-list").innerHTML = pending.length ? jobReviewMarkup(pending[0], Math.min(jobReviewSessionResolved + 1, jobReviewSessionTotal), jobReviewSessionTotal) : "";
    if (!pending.length) { jobReviewSessionTotal = 0; jobReviewSessionResolved = 0; }
    return pending;
  }

  async function reviewJobDraft(proposalId, action, card) {
    const version = jobSelectionVersion;
    const buttons = [...card.querySelectorAll("[data-job-review-action]")];
    buttons.forEach((button) => { button.disabled = true; });
    try {
      const database = await Truth.openDatabase();
      let confirmed = null;
      try {
        const proposal = (await JobContext.getAll(database, "context_proposals")).find((entry) => entry.proposal_id === proposalId);
        if (version !== jobSelectionVersion || proposal?.proposal_type !== "JOB_CONTEXT" || proposal.status !== "AWAITING_REVIEW"
          || proposal.warnings?.includes("model_generated_non_authoritative")
          || JSON.stringify(proposal.source_document_ids) !== JSON.stringify(selectedJobSources.map(source => source.source_document_id))) {
          throw new Error("job_review_draft_not_found");
        }
        if (action === "reject") await JobContext.persistReview(database, proposal, "REJECT");
        else {
          const value = (field) => card.querySelector(`[data-job-field="${field}"]`).value.trim();
          if (!value("title")) throw new Error("job_title_required");
          confirmed = await JobContext.persistReview(database, proposal, "CONFIRM", CardEdits.jobFields(proposal.payload, value));
        }
      } finally { database.close(); }
      if (version !== jobSelectionVersion) return;
      const remaining = await renderAwaitingJobReviews({ advance: true });
      if (version !== jobSelectionVersion) return;
      updateJobReviewLifecycle(remaining.length);
      if (!remaining.length && jobImportLifecycle?.state === ModelImportLifecycle.STATES.READY_TO_SAVE) transitionJobImportLifecycle(ModelImportLifecycle.STATES.SAVED);
      byId("job-page-message").textContent = remaining.length ? "当前草稿已处理，继续审核下一条。" : "全部职位草稿已审核；确认内容已保存为不可变职位版本。";
      byId("job-page-message").classList.remove("error");
      if (!remaining.length) {
        const sourceKey = confirmed ? `job:${confirmed.revision.context_id}` : "job-guide";
        if (!completeEmbeddedImport("jd", sourceKey)) returnToCardLibrary("/jd.html", sourceKey);
      }
    } catch (error) {
      buttons.forEach((button) => { button.disabled = false; });
      throw error;
    }
  }

  function initJobLibrary() {
    libraryEditor = createLibraryEditor("job-card-grid", "job-page-message", removeJobLibraryCard, renderJobLibrary, () => jobStageMenu?.close());
    const showLibraryError = error => {
      byId("job-page-message").textContent = error.message || "职位列表更新失败，请重试。";
      byId("job-page-message").classList.add("error");
    };
    renderJobLibrary().catch(showLibraryError);
    if (!JobApplications) return;
    let saving = false, pendingRefresh = false;
    let channel = null;
    const refresh = () => {
      // Keep the source card mounted while its detail window animates back to it.
      if (document.body.classList.contains("v1-detail-overlay-open")) { pendingRefresh = true; return Promise.resolve(); }
      pendingRefresh = false;
      return renderJobLibrary().catch(showLibraryError);
    };
    new MutationObserver(() => { if (pendingRefresh && !document.body.classList.contains("v1-detail-overlay-open")) refresh(); }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    const connect = () => {
      if (!channel && typeof BroadcastChannel === "function") {
        channel = new BroadcastChannel("ariadne-job-applications");
        channel.onmessage = refresh;
      }
    };
    connect();
    window.addEventListener("focus", refresh);
    window.addEventListener("pagehide", () => { channel?.close(); channel = null; });
    window.addEventListener("pageshow", event => { connect(); if (event.persisted) refresh(); });
    jobStageMenu = window.AriadneJobStageMenu.bind({ grid: byId("job-card-grid"), onSelect: async (select, value) => {
      if (!select || saving) return;
      const state = jobApplicationRecords.get(select.dataset.jobStage) || JobApplications.initial(select.dataset.jobStage);
      if (value === state.stage) return;
      saving = true;
      const controls = [...byId("job-card-grid").querySelectorAll("[data-job-stage]")];
      controls.forEach(control => { control.disabled = true; });
      select.setAttribute("aria-busy", "true");
      try {
        const result = await JobApplications.save(state.job_context_id, { stage: value, outcome: value === "CLOSED" ? state.outcome : "", note: state.note }, Number(select.dataset.revision));
        channel?.postMessage({ changed: true });
        await refresh();
        byId("job-page-message").textContent = `“${select.dataset.jobTitle}”已设为${JobApplications.STAGES[result.stage]}。${result.stage === "CLOSED" ? "卡片已移到列表末尾，备注可在详情中编辑。" : ""}`;
        byId("job-page-message").classList.remove("error");
      } catch (error) { await refresh(); showLibraryError(error); }
      finally {
        saving = false; controls.forEach(control => { control.disabled = false; }); select.removeAttribute("aria-busy");
        document.querySelector(`[data-job-stage="${CSS.escape(state.job_context_id)}"]`)?.focus({ preventScroll: true });
      }
    } });
  }

  function prepareCurrentJobPaste() {
    window.clearTimeout(jobPasteTimer); jobPasteTimer = null;
    if (!jobPastePending || selectedJobImportType !== "Paste") return Promise.resolve();
    const input = byId("job-paste-input"), text = input.value, version = jobSelectionVersion;
    if (jobPastePreparation?.version === version) return jobPastePreparation.promise;
    const current = () => version === jobSelectionVersion && input.value === text && selectedJobImportType === "Paste";
    const promise = (async () => {
      if (!text.trim() || !current()) return;
      const source = await LocalJob.preparePastedText(text, `job-batch-${crypto.randomUUID()}`, byId("job-link-input")?.value.trim() || null);
      if (!current()) return;
      const database = await Truth.openDatabase();
      let importState, modelMode;
      try {
        if (!current()) return;
        modelMode = refreshJobImportGate().authority.runtime.mode === "model";
        importState = await jobSourceImportState([source.source_document_id], database, modelMode);
      } finally { database.close(); }
      if (!current()) return;
      selectedJobSource = { ...source, sizeLabel: `${text.length} 字符`, import_type: "Paste", import_state: importState };
      selectedJobSources = [selectedJobSource];
      applyJobSelectionState(importState, modelMode);
      await renderAwaitingJobReviews({ reset: true, isCurrent: current });
      if (current()) jobPastePending = false;
    })();
    jobPastePreparation = { version, promise };
    promise.finally(() => { if (jobPastePreparation?.promise === promise) jobPastePreparation = null; }).catch(() => {});
    return promise;
  }

  function initJobImport() {
    ProductShell.bindImportShell(document);
    jobSharedWorkspace();
    renderSavedJobSources().catch(showJobError);
    byId("saved-job-source-select").addEventListener("change", event => {
      if (jobProcessingInProgress) return;
      if (event.target.value) selectSavedJobSources(event.target.value).catch(showJobError);
      else configureJobImportType("Document");
    });
    byId("job-source-name").addEventListener("input", () => {
      if (selectedJobSource && jobExecutionState === "SOURCE_STORED") beginJobImportLifecycle();
      refreshJobImportGate();
    });
    byId("save-job-source").addEventListener("click", () => runJobProcessing().catch(showJobError));
    byId("job-link-input").addEventListener("input", () => {
      if (!selectedJobSources.length) return;
      if (!jobFilesPending && selectedJobSource) jobSelectionVersion += 1;
      selectedJobArchiveId = null;
      jobModelConsentBundle = null;
      beginJobImportLifecycle();
      refreshJobImportGate();
    });
    byId("job-import-types").addEventListener("click", (event) => {
      const button = event.target.closest("[data-job-import-type]");
      if (!button || button.dataset.jobImportType === selectedJobImportType) return;
      const displayName = byId("job-source-name").value;
      configureJobImportType(button.dataset.jobImportType);
      byId("job-source-name").value = displayName;
      const paste = byId("job-paste-input");
      if (selectedJobImportType === "Paste" && paste.value.trim()) paste.dispatchEvent(new Event("input"));
    });
    byId("job-paste-input").addEventListener("input", () => {
      // Invalidate the old source/consent immediately; only expensive preparation waits.
      resetJobSource();
      if (!byId("job-paste-input").value.trim()) return;
      jobPastePending = true;
      const version = jobSelectionVersion;
      jobPasteTimer = window.setTimeout(() => prepareCurrentJobPaste().catch(error => {
        if (version === jobSelectionVersion) showJobError(error);
      }), 200);
    });
    jobSourceInputBinding = SourceInput.bind({
      dropzone: byId("job-dropzone"), input: byId("job-file-input"),
      maximumFileBytes: LocalJob.MAX_DOCUMENT_BYTES,
      onPreparing(value) { jobFilesPending = value; refreshJobImportGate(); },
      onStatus: (copy, error) => { byId("job-page-message").textContent = copy; byId("job-page-message").classList.toggle("error", error); },
      onFiles: (files, options) => {
        if (selectedJobImportType !== "Document") return;
        const version = jobSelectionVersion + 1;
        return acceptJobFiles(files, options).catch(error => { if (version === jobSelectionVersion) showJobError(error); });
      },
      onAccepted: (count) => { byId("job-page-message").textContent = `已从剪贴板添加 ${count} 张图片到当前职位来源组。`; },
    });
    byId("job-source-preview-list").addEventListener("click", (event) => {
      const button = event.target.closest("[data-source-remove]");
      if (!button || jobProcessingInProgress || selectedJobImportType === "Paste") return;
      jobSourceInputBinding.invalidate();
      selectedJobSources.splice(Number(button.dataset.sourceRemove), 1);
      selectedJobArchiveId = null;
      byId("saved-job-source-select").value = "";
      if (!selectedJobSources.length) return resetJobSource();
      const version = ++jobSelectionVersion;
      jobModelConsentBundle = null;
      byId("job-review-surface").classList.add("hidden");
      byId("job-review-list").innerHTML = "";
      byId("job-page-message").textContent = "";
      showJobSource(null);
      refreshJobFileSelection(selectedJobSources, version).catch(error => {
        if (version === jobSelectionVersion) showJobError(error);
      });
    });
    byId("replace-job-file").addEventListener("click", () => {
      if (jobProcessingInProgress) {
        jobBatchAbortController?.abort();
        setJobProcessingState("CANCELLING", refreshJobImportGate().authority.runtime.mode === "model" ? "正在取消本次 ARIADNE AI 理解" : "原件保存中");
        return;
      }
      if (selectedJobImportType === "Paste") byId("job-paste-input").focus();
      else jobSourceInputBinding.openChooser({ replace: false });
    });
    byId("start-job-processing").addEventListener("click", () => {
      const gate = refreshJobImportGate();
      const operation = gate.authority.runtime.mode === "model" && gate.allowed
        ? jobExecutionState === "WORKING"
          ? reopenJobWorkspace()
          : openJobModelConsent()
        : runJobProcessing();
      Promise.resolve(operation).catch(showJobError);
    });
    byId("job-workspace-save").addEventListener("click", () => saveJobWorkingWorkspace().catch(showJobError));
    byId("job-workspace-composer").addEventListener("submit", (event) => {
      event.preventDefault();
      const input = byId("job-workspace-message");
      const content = input.value.trim();
      if (!content) return;
      ConversationUI.takeDraft(input);
      submitJobConversation(content).catch(showJobError);
    });
    byId("job-review-list").addEventListener("click", (event) => {
      const button = event.target.closest("[data-job-review-action]");
      const card = event.target.closest("[data-job-proposal-id]");
      if (!button || !card) return;
      reviewJobDraft(card.dataset.jobProposalId, button.dataset.jobReviewAction, card).catch(showJobError);
    });
    byId("job-model-consent-dialog").addEventListener("cancel", (event) => event.preventDefault());
    byId("cancel-job-model-consent").addEventListener("click", () => byId("job-model-consent-dialog").close());
    byId("confirm-job-model-consent").addEventListener("click", () => {
      try {
        const gate = JobModel.assertEligibleGate(refreshJobImportGate());
        if (jobModelConsentSelectionVersion !== jobSelectionVersion || gate.authority.runtime.mode !== "model" || jobModelConsentRuntimeIdentity !== runtimeIdentity(gate.authority.runtime)) throw new Error("job_model_consent_mismatch");
        byId("job-model-consent-dialog").close();
        runJobModelProcessing(gate, new Date().toISOString(), jobModelConsentId).catch(showJobError);
      } catch (error) {
        byId("job-model-consent-dialog").close();
        showJobError(error);
      }
    });
    byId("job-model-failure-dialog").addEventListener("cancel", (event) => event.preventDefault());
    byId("dismiss-job-model-failure").addEventListener("click", () => byId("job-model-failure-dialog").close());
    refreshJobImportGate();
    configureJobImportType("Document");
    renderAwaitingJobReviews({ reset: true }).catch(showJobError);
  }

  function showJobError(error) {
    jobProcessingInProgress = false;
    const modelFailure = error?.jobModelExecution === true;
    if (jobImportLifecycle?.state === ModelImportLifecycle?.STATES.MODEL_PROCESSING) transitionJobImportLifecycle(ModelImportLifecycle.STATES.MODEL_FAILED);
    ProductShell.setFeedback(byId("job-page-message"), { state: "FAILURE", copy: modelFailure ? `MODEL_FAILED：${jobErrorCopy(error)} 没有自动执行本地整理。` : `无法整理职位：${jobErrorCopy(error)}` });
    refreshJobImportGate();
    byId("job-processing")?.classList.add("hidden");
    if (modelFailure) {
      byId("job-ai-workspace")?.classList.add("hidden");
      document.body.classList.remove("v1-workspace-open", "v1-workspace-view");
      const dialog = byId("job-model-failure-dialog");
      if (!dialog.open) dialog.showModal();
    }
  }

  function renderJobConversationMessages(messages, { include_pending_user: includePendingUser = true } = {}) {
    const target = byId("job-workspace-conversation") || byId("job-conversation-messages");
    if (!target) return;
    const visible = JobConversation.connectedHistory(messages);
    if (includePendingUser) {
      for (const human of messages.filter(entry => entry.role === "USER")) if (!visible.some(entry => entry.message_id === human.message_id)) visible.push(human);
      visible.sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)));
    }
    ConversationUI.renderMessages(target, visible, { empty_text: "可以询问岗位要求、证据差距、项目或简历表达；结论不会自动改写职位或个人资料。", text_for: (message) => ConversationUI.humanSafeText(message.content ?? message.text) });
  }

  function showJobChangeProposal(proposal) {
    activeJobChangeProposal = proposal || null;
    const panel = byId("job-patch-proposal");
    if (!panel) return;
    panel.classList.toggle("hidden", !proposal);
    if (!proposal) return;
    if (proposal.contract_id === JobWorkspaceChanges.CONTRACT) {
      byId("job-patch-before").innerHTML = proposal.preview.map(row => `<p><b>${escapeHtml(row.label)}</b><br>${escapeHtml(row.before).replace(/\n/g, "<br>")}</p>`).join("");
      byId("job-patch-after").innerHTML = proposal.preview.map(row => `<p><b>${escapeHtml(row.label)}</b><br>${escapeHtml(row.after).replace(/\n/g, "<br>")}</p>`).join("");
      byId("job-patch-reason").textContent = "确认后一起保存；任一内容已变化时整组不保存。";
      return;
    }
    const stage = proposal.contract_id === JobApplications.PROPOSAL_CONTRACT;
    const fieldLabels = { title: "职位名称", company: "公司", location: "地点", summary: "摘要" };
    const label = stage ? "投递状态" : fieldLabels[proposal.field] || proposal.field;
    byId("job-patch-before").textContent = `${label}：${stage ? JobApplications.STAGES[proposal.before_value] : proposal.before_value || "（空）"}`;
    byId("job-patch-after").textContent = `${label}：${stage ? JobApplications.STAGES[proposal.desired_value] : proposal.desired_value}`;
    byId("job-patch-reason").textContent = proposal.reason;
  }

  async function restoreJobConversation(database, jobContextId) {
    const session = JobConversation.createSession(jobContextId);
    activeJobConversationSession = await JobConversationPersistence.ensureSession(database, session);
    window.AriadneRuntimeSelection?.bind(byId("job-workspace-composer") ? "job-workspace-composer" : "job-conversation-form", "job_conversation", activeJobConversationSession.conversation_id);
    const [messages, proposals, decisions] = await Promise.all([
      JobConversationPersistence.messages(database, session.conversation_id),
      JobConversationPersistence.getAll(database, "job_change_proposals"),
      JobConversationPersistence.getAll(database, "job_change_decisions"),
    ]);
    const decided = new Set(decisions.map((entry) => entry.job_change_proposal_id));
    const pending = proposals.filter((entry) => entry.job_context_id === jobContextId && !decided.has(entry.job_change_proposal_id)
      && (entry.contract_id === JobWorkspaceChanges.CONTRACT || entry.contract_id === JobApplications.PROPOSAL_CONTRACT || entry.contract_id === JobContext.CHANGE_PROPOSAL_CONTRACT))
      .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))[0] || null;
    renderJobConversationMessages(messages);
    showJobChangeProposal(pending);
    return { session: activeJobConversationSession, messages };
  }

  async function callJobConversationRuntime(request) {
    const signatureResponse = await (globalThis.AriadneTransport || globalThis).fetch("/api/job-conversation-runtime-signature", { cache: "no-store" });
    const signaturePayload = await signatureResponse.json().catch(() => null);
    if (!signatureResponse.ok || !JobConversation.runtimeSignaturesMatch(JobConversation.runtimeSignature(), signaturePayload?.runtime_signature)) {
      const error = new Error("RUNTIME_CONTRACT_VERSION_MISMATCH");
      error.code = "RUNTIME_CONTRACT_VERSION_MISMATCH";
      error.network_call_made = false;
      throw error;
    }
    const transport = window.AriadneConversationTurnTransport;
    if (!transport) throw new Error("CONVERSATION_TURN_TRANSPORT_UNAVAILABLE");
    return transport.execute({ request, domain: "JOB", endpoint: "/api/job-conversation-turn",
      fallback_error: "JOB_CONVERSATION_FAILED", create_error: ({ result }) => {
      const error = new Error(result.error || "JOB_CONVERSATION_FAILED");
      error.code = result.error || "JOB_CONVERSATION_FAILED";
      error.network_call_made = result.network_call_made === true;
      return error;
    } });
  }

  function previousCandidateSnapshot(analysis) {
    if (!analysis?.candidate_observation) return null;
    return {
      contract_id: JobCandidateContext.SNAPSHOT_CONTRACT,
      confirmed_manifest: analysis.candidate_observation.confirmed_manifest,
      working_manifest: analysis.candidate_observation.working_manifest,
      provider_view: analysis.candidate_observation.provider_view || null,
      confirmed_fingerprint: analysis.candidate_observation.confirmed_fingerprint,
      working_fingerprint: analysis.candidate_observation.working_fingerprint,
      aggregate_fingerprint: analysis.candidate_observation.aggregate_fingerprint,
    };
  }

  async function retrieveJobTurnSources(database, humanMessage, runtimeSnapshot, candidateSnapshot, previousAnalysis, jobSubject) {
    const previousNeed = previousAnalysis?.output?.source_need || null;
    const explicitCue = /(?:原文|来源|证据原句|具体措辞|source|evidence|quote)/iu.test(humanMessage);
    const structuredSufficient = !previousNeed && !explicitCue;
    const purpose = previousNeed?.purpose || (/(?:候选|简历|经历|candidate|resume)/iu.test(humanMessage) ? "CANDIDATE_EVIDENCE_DETAIL" : "JOB_REQUIREMENT_DETAIL");
    if (structuredSufficient) return SourceRetrieval.retrieve({ mode: "model", structured_sufficient: true,
      purpose, requested_source_document_ids: [] });
    const candidateTerms = SourceRetrieval.normalizeTerms([humanMessage, previousNeed?.reason || ""]);
    const candidateEntries = [
      ...candidateSnapshot.confirmed_manifest.map((manifest, index) => ({ manifest, semantic: candidateSnapshot.provider_view.confirmed[index] })),
      ...candidateSnapshot.working_manifest.map((manifest, index) => ({ manifest, semantic: candidateSnapshot.provider_view.working[index] })),
    ];
    const candidateSourceIds = candidateEntries.filter((entry) => SourceRetrieval.scoreText(JSON.stringify(entry.semantic), candidateTerms) > 0).flatMap((entry) => entry.manifest.source_ids || []);
    const requested = purpose === "CANDIDATE_EVIDENCE_DETAIL"
      ? candidateSourceIds
      : jobSubject.provenance.source_document_ids;
    const [sourceDocuments, extractionArtifacts] = await Promise.all([
      JobContext.getAll(database, "source_documents"),
      database.getRecords ? Promise.all([...new Set(requested)].map(sourceId => database.getRecords("extraction_artifacts",
        { where: { source_document_id: sourceId } }))).then(records => records.flat()) : JobContext.getAll(database, "extraction_artifacts"),
    ]);
    return SourceRetrieval.retrieve({
      mode: "model",
      purpose,
      structured_sufficient: structuredSufficient,
      requested_source_document_ids: [...new Set(requested)],
      source_documents: sourceDocuments,
      extraction_artifacts: extractionArtifacts,
      query_terms: [humanMessage, previousNeed?.reason || ""],
      raw_text_reader: async (source) => {
        const resolved = await LocalJob.resolveRawSource(database, source);
        const dataUrl = await LocalJob.readAsDataURL(resolved.file || resolved.blob, source.mime_type);
        const payload = {
          filename: source.filename,
          media_type: source.mime_type,
          material_type: source.material_type,
          source_document_id: source.source_document_id,
          expected_content_hash: source.content_hash,
          runtime_snapshot: runtimeSnapshot,
          ...(source.mime_type === "image/png" || source.mime_type === "image/jpeg" ? { image_data_url: dataUrl } : { document_data_url: dataUrl }),
        };
        const response = await (globalThis.AriadneTransport || globalThis).fetch("/api/local-source-read", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result?.read_only || result.writeback !== false || result.model_call_made !== false) throw new Error(result?.error || "SOURCE_UNAVAILABLE");
        return result;
      },
    });
  }

  async function submitJobConversation(humanMessage) {
    const content = String(humanMessage || "").trim();
    const jobSubject = currentJobConversationSubject();
    if (!content || !jobSubject || jobConversationTurnActive) return;
    const modelSelectionVersion = window.AriadneRuntimeSelection?.version();
    jobConversationTurnActive = true;
    const form = byId("job-workspace-composer") || byId("job-conversation-form");
    const status = byId("job-workspace-conversation-status") || byId("job-conversation-status");
    const pageMessage = byId("job-detail-message");
    let success = false;
    ConversationUI.setExecutionState({ form, status, active: true, copy: "正在理解…" });
    let database, execution = null;
    try {
      await ConversationUI.waitForIndicatorPaint();
      if (pageMessage) {
        pageMessage.textContent = "正在基于当前职位与当前个人资料分析…";
        pageMessage.classList.remove("error");
      }
      database = await Truth.openDatabase();
      const restored = activeJobConversationSession ? { session: activeJobConversationSession, messages: await JobConversationPersistence.messages(database, activeJobConversationSession.conversation_id) } : await restoreJobConversation(database, jobSubject.context_id);
      const session = restored.session;
      const [candidateSnapshot, previousAnalysis] = await Promise.all([
        JobCandidateContext.buildSnapshotFromDatabase(database),
        JobConversationPersistence.latestAnalysis(database, jobSubject.context_id),
      ]);
      const candidateDelta = JobCandidateContext.candidateDelta(previousCandidateSnapshot(previousAnalysis), candidateSnapshot);
      if (window.AriadneRuntimeSelection?.version() !== modelSelectionVersion) throw new Error("RUNTIME_SELECTION_CHANGED");
      const runtimeSnapshot = JobConversation.createRuntimeSnapshot({ scope: session.conversation_id });
      await Truth.persistRecord(database, "runtime_snapshots", runtimeSnapshot);
      const sourceManifest = await retrieveJobTurnSources(database, content, runtimeSnapshot, candidateSnapshot, previousAnalysis, jobSubject);
      const application = activeJobRevision ? (await JobApplications.all()).get(jobSubject.context_id) || JobApplications.initial(jobSubject.context_id) : null;
      const journalEntries = application ? await window.AriadneJobJournal.list(jobSubject.context_id) : [];
      const compiledContext = JobConversation.compileContext({ job_subject: jobSubject, application, journal_entries: journalEntries, candidate_snapshot: candidateSnapshot, candidate_delta: candidateDelta, source_excerpt_manifest: sourceManifest, human_message: content, messages: restored.messages, read_history: runtimeSnapshot.provider === "codex" });
      const observation = JobConversation.observationFor(jobSubject, candidateSnapshot);
      execution = JobConversation.createTurnExecution(session, observation, runtimeSnapshot, { candidate_snapshot: candidateSnapshot, candidate_delta: candidateDelta, source_excerpt_manifest: sourceManifest });
      const userMessage = { ...JobConversation.createMessage(session, "USER", content), turn_id: execution.execution_id };
      await JobConversationPersistence.persistMessage(database, userMessage);
      await JobConversationPersistence.persistExecution(database, execution);
      renderJobConversationMessages([...restored.messages, userMessage], { include_pending_user: true });
      let request = JobConversation.createRuntimeRequest({ session, human_message: content, observation, compiled_context: compiledContext, candidate_snapshot: candidateSnapshot, candidate_delta: candidateDelta, source_excerpt_manifest: sourceManifest, runtime_snapshot: runtimeSnapshot, execution });
      window.AriadneConversationTurnTransport?.watchSteering(request, async (_human, item) => {
        await JobConversationPersistence.persistMessage(database, { ...JobConversation.createMessage(session, "USER", item.text), turn_id: execution.execution_id });
      });
      const rawResult = await callJobConversationRuntime(request);
      request = window.AriadneConversationTurnTransport?.effectiveRequest(request) || request;
      const result = JobConversation.validateRuntimeResult(rawResult, execution, session, runtimeSnapshot, compiledContext);
      form.dataset.ariadneResultType = result.output.action;
      form.dataset.ariadneWorkingProposalCreated = result.output.changes.length ? "yes" : "no";
      form.dataset.ariadneConfirmedMutationBeforeSave = "no";
      const [currentSubject, currentCandidate] = await Promise.all([
        activeJobWorkingProposal ? Promise.resolve(currentJobConversationSubject()) : canonicalJobRevision(jobSubject.context_id, database),
        JobCandidateContext.buildSnapshotFromDatabase(database),
      ]);
      if (!JobConversation.observationMatches(observation, currentSubject, currentCandidate)) {
        await JobConversationPersistence.persistExecution(database, JobConversationPersistence.transitionExecution(execution, "ANALYSIS_STALE", "OBSERVATION_CHANGED"));
        if (pageMessage) pageMessage.textContent = "职位或个人资料已变化，这次结果未保存；请基于最新内容重试。";
        else status.textContent = "职位或个人资料已变化，请重试。";
        return;
      }
      if (application) {
        const [currentApplications, currentEntries] = await Promise.all([JobApplications.all(), window.AriadneJobJournal.list(jobSubject.context_id)]);
        const currentApplication = currentApplications.get(jobSubject.context_id) || JobApplications.initial(jobSubject.context_id);
        if (currentApplication.revision !== application.revision || window.AriadneJobJournal.fingerprint(currentEntries) !== window.AriadneJobJournal.fingerprint(journalEntries)) {
          await JobConversationPersistence.persistExecution(database, JobConversationPersistence.transitionExecution(execution, "ANALYSIS_STALE", "FOLLOWUP_CHANGED"));
          (pageMessage || status).textContent = "职位跟进记录已变化，这次结果未保存；请基于最新内容重试。";
          return;
        }
      }
      const analysis = JobConversationPersistence.createAnalysis({ session, execution, job_subject: jobSubject, candidate_snapshot: candidateSnapshot, candidate_delta: candidateDelta, source_excerpt_manifest: sourceManifest, runtime_snapshot: runtimeSnapshot, output: result.output, previous_analysis_id: previousAnalysis?.analysis_id || null,
        followup: application ? { application_revision: application.revision, journal_fingerprint: window.AriadneJobJournal.fingerprint(journalEntries) } : null,
      });
      const resumePrepared = await window.AriadneResumeTaskSupport.prepareResult(database, request, result);
      const resumeMetadata = window.AriadneResumeTaskSupport.metadata(resumePrepared);
      const assistantMessage = { ...JobConversation.createMessage(session, "ASSISTANT", result.output.message), ...(resumeMetadata ? { resume_task: resumeMetadata } : {}), deliverable: globalThis.AriadneConversationOutput.fromResult(result), web_search: globalThis.AriadneConversationOutput.searchFromResult(result) };
      const proposal = result.output.changes.length && activeJobRevision ? JobWorkspaceChanges.create({
        revision: activeJobRevision, application, entries: journalEntries, changes: result.output.changes,
        analysisId: analysis.analysis_id, messageId: userMessage.message_id,
      }) : null;
      await JobConversationPersistence.persistSuccessfulTurn(database, { execution, analysis, assistant_message: assistantMessage, change_proposal: proposal, resume_task: resumePrepared, personal_snapshot: candidateSnapshot });
      if (activeJobRevision) window.AriadneJobEvidenceUI?.refresh();
      if (resumePrepared) window.dispatchEvent(new Event("ariadne-resume-saved"));
      if (proposal) showJobChangeProposal(proposal);
      renderJobConversationMessages(await JobConversationPersistence.messages(database, session.conversation_id));
      if (pageMessage) pageMessage.textContent = sourceManifest.status === "SOURCE_UNAVAILABLE" ? "分析已保存；所请求的原始来源不可用，结论已按缺失来源处理。" : "分析已保存；任何职位修改仍需你确认。";
      success = true;
      return true;
    } catch (error) {
      if (execution) {
        try { await JobConversationPersistence.persistExecution(database, JobConversationPersistence.transitionExecution(execution, "HARD_FAILED", String(error?.code || error?.message).slice(0, 160))); }
        catch (_persistenceError) { /* Preserve the original failure. */ }
      }
      const copy = window.AriadnePersonalContext?.errorCopy(error) || window.AriadneResumeTaskSupport?.errorCopy(error) || window.AriadneRuntimeSelection?.errorCopy(error) || (error?.code === "RUNTIME_CONTRACT_VERSION_MISMATCH" ? "服务版本已更新，请刷新页面后重试。" : "这次模型分析失败；没有使用本地替代结果，也没有修改职位或个人资料。");
      if (pageMessage) { pageMessage.textContent = copy; pageMessage.classList.add("error"); }
      else status.textContent = copy;
      if (database && activeJobConversationSession) {
        try { renderJobConversationMessages(await JobConversationPersistence.messages(database, activeJobConversationSession.conversation_id)); }
        catch (_historyError) { /* Preserve the original failure. */ }
      }
    } finally {
      database?.close();
      jobConversationTurnActive = false;
      ConversationUI.setExecutionState({ form, status, active: false, copy: "", success });
      ConversationUI.settle({ form, messages: byId("job-workspace-conversation") || byId("job-conversation-messages") });
    }
  }

  async function initJobDetail() {
    const jobId = new URLSearchParams(window.location.search).get("job") || Demo.JOB_FIXTURE.job_context_id;
    const database = await Truth.openDatabase();
    let current;
    try { current = await JobContext.currentRecords(database, jobId, { sources: true }); }
    finally { database.close(); }
    const activeJobSourceRecords = current.source_documents;
    activeJobRevision = JobContext.activeRevisions(current.job_context_revisions, current.job_context_lifecycle)
      .find(entry => entry.context_id === jobId) || null;
    if (!activeJobRevision && current.job_context_lifecycle.length) throw new Error("job_context_not_found");
    const sources = new Map(activeJobSourceRecords.map(document => [document.source_document_id, document]));
    const activeJobSourceDocuments = (activeJobRevision?.provenance.source_document_ids || []).map(id => sources.get(id)).filter(Boolean);
    const storedJob = activeJobRevision ? null : await Demo.get(Demo.DEMO_STORES.jobs, jobId);
    window.AriadneCardFiles?.mountSources(byId("job-source"), activeJobSourceDocuments.map(source => source.source_document_id), activeJobSourceRecords);
    const job = activeJobRevision ? JobContext.recordForUi(activeJobRevision, activeJobSourceRecords) : (await localizedJobRecords(storedJob ? [storedJob] : []))[0] || (jobId === Demo.JOB_FIXTURE.job_context_id ? Demo.clone(Demo.JOB_FIXTURE) : null);
    if (!job) throw new Error("job_context_not_found");
    const renderJob = (record) => {
      activeJob = record;
      const canonical = record.data_class === "CANONICAL_CONFIRMED";
      byId("job-review-state").classList.toggle("hidden", canonical);
      byId("job-review-state").textContent = canonical ? "" : "演示数据";
      byId("job-title").textContent = record.title;
      byId("job-company").textContent = record.company;
      byId("job-location").textContent = record.location;
      byId("job-summary").textContent = record.summary;
      byId("job-requirements").innerHTML = (record.requirements || []).map(({ label, detail }, index) => {
        const repeated = label === detail || (label?.endsWith("…") && detail.startsWith(label.slice(0, -1)));
        const heading = repeated ? "" : `<b>${escapeHtml(label)}</b>`;
        return `<div><span>${String(index + 1).padStart(2, "0")}</span><p>${heading}${escapeHtml(detail)}</p></div>`;
      }).join("");
      if (canonical) window.AriadneJobEvidenceUI.job(activeJobRevision);
    };
    renderJob(job);
    const followupEditor = await globalThis.AriadneJobJournalUI.mount(jobId);
    const conversationAllowed = setDetailRuntimeMode(job, "job-ai-pane", "open-job-edit", "job-ai-runtime", "job_conversation") && Boolean(activeJobRevision);
    if (!activeJobRevision) {
      byId("job-ai-pane").classList.add("hidden");
      byId("job-ai-pane").setAttribute("aria-hidden", "true");
    }
    if (activeJobRevision) byId("open-job-delete").classList.add("hidden");
    const editShell = ProductShell.createDetailEditController({
      trigger: byId("open-job-edit"), form: byId("job-edit-form"), preview: byId("job-edit-preview"), window,
      onStateChange: state => {
        document.body.classList.toggle("v1-job-detail-editing", state !== "closed");
        if (state === "closed") followupEditor.cancel();
      },
      populate: () => {
        followupEditor.begin();
        const fields = activeJobRevision?.payload || activeJob;
        for (const field of ["title", "company", "location", "summary"]) byId(`job-edit-${field}`).value = fields[field] || "";
        byId("job-edit-requirements").value = (fields.requirements || []).map(item => item.detail).join("\n");
      },
    });
    const draft = await window.AriadneDetailEdit.bind({
      kind: "job", identity: [jobId], shell: editShell, journal: followupEditor,
      base: () => activeJobRevision?.revision_id || activeJob.item_version || 1,
    });
    let pendingJobEdit = null;
    const jobConversationBinding = ProductShell.bindConversation({
      messages: byId("job-conversation-messages"),
      form: byId("job-conversation-form"),
      status: byId("job-conversation-status"),
    });
    ProductShell.bindConversationAdapter(jobConversationBinding, {
      domain: "job",
      operation: "job_conversation",
      isAvailable: () => {
        const gate = currentOperationGate("job_conversation");
        return gate.authority.runtime.mode === "model" && gate.allowed && Boolean(activeJobRevision);
      },
      resolveTarget: () => activeJobRevision ? Object.freeze({ contextId: activeJobRevision.context_id }) : null,
      submit: ({ content }) => submitJobConversation(content),
    });
    const deletePopover = createDeletePopover("job-delete-popover");
    window.addEventListener("message", event => {
      if (event.origin === window.location.origin && event.data?.type === "job-radar-v1-open-detail-edit") byId("open-job-edit").click();
    });
    byId("open-job-delete").addEventListener("click", event => deletePopover.open(event.currentTarget));
    byId("job-edit-form").addEventListener("submit", event => {
      event.preventDefault();
      if (editShell.current() !== "edit" || editShell.previewAction.disabled) return;
      const edits = CardEdits.jobFields(activeJobRevision?.payload || activeJob, field => byId(`job-edit-${field}`).value);
      if (!edits.title) { byId("job-edit-title").focus(); return; }
      const rows = window.AriadneDetailEdit.changes("job", activeJobRevision?.payload || activeJob, edits);
      rows.push(...followupEditor.changes());
      window.AriadneDetailEdit.compare(editShell.previewPanel, rows, followupEditor);
      pendingJobEdit = rows.length ? edits : null;
      editShell.showPreview();
    });
    byId("confirm-job-edit").addEventListener("click", async () => {
      if (!pendingJobEdit || editShell.previewPanel.classList.contains("hidden") || editShell.apply.disabled) return;
      editShell.apply.disabled = editShell.back.disabled = editShell.trigger.disabled = true;
      try {
        draft.assertCurrent();
        const result = await followupEditor.save({ currentJob: activeJob, currentRevision: activeJobRevision, edits: pendingJobEdit });
        if (!result) return;
        activeJobRevision = result.revision;
        renderJob(activeJobRevision ? JobContext.recordForUi(activeJobRevision, activeJobSourceRecords) : result.job);
        editShell.complete();
        pendingJobEdit = null;
        await draft.clear();
        byId("job-detail-message").textContent = "修改已保存。";
        byId("job-detail-message").classList.remove("error");
        if (isEmbeddedDetail && window.parent !== window) window.parent.postMessage({ type: "job-radar-v1-detail-updated", library: "jd", sourceKey: `job:${activeJob.job_context_id}` }, window.location.origin);
      } catch (error) {
        byId("job-detail-message").textContent = `保存未完成：${error.message}`;
        byId("job-detail-message").classList.add("error");
      } finally { editShell.apply.disabled = editShell.back.disabled = editShell.trigger.disabled = false; }
    });
    if (conversationAllowed) {
      const database = await Truth.openDatabase();
      try { await restoreJobConversation(database, activeJobRevision.context_id); }
      finally { database.close(); }
    }
    if (activeJobRevision) {
      let decidingProposal = false;
      const proposalBusy = value => {
        decidingProposal = value;
        byId("accept-job-patch").disabled = value;
        byId("reject-job-patch").disabled = value;
      };
      byId("accept-job-patch").addEventListener("click", async () => {
        if (!activeJobChangeProposal || decidingProposal) return;
        if (document.body.classList.contains("v1-job-detail-editing")) {
          byId("job-detail-message").textContent = "请先保存或取消正在编辑的内容，再确认这组建议。";
          return;
        }
        proposalBusy(true);
        let database;
        try {
          database = await Truth.openDatabase();
          const head = await canonicalJobRevision(activeJobRevision.context_id, database);
          const stageProposal = activeJobChangeProposal.contract_id === JobApplications.PROPOSAL_CONTRACT;
          const grouped = activeJobChangeProposal.contract_id === JobWorkspaceChanges.CONTRACT;
          if (grouped) {
            if (!head) throw new Error("职位已移除，这组建议不能保存。");
            const saved = await JobWorkspaceChanges.accept(activeJobChangeProposal, head);
            activeJobRevision = saved.revision;
            renderJob(JobContext.recordForUi(activeJobRevision, activeJobSourceRecords));
            await followupEditor.refresh();
            followupEditor.announce();
          } else if (stageProposal) {
            if (!head) throw new Error("职位已移除，这条状态建议不能保存。");
            const application = await JobApplications.decideStageProposal(database, activeJobChangeProposal, "CONFIRM");
            byId("job-application-stage").textContent = JobApplications.STAGES[application.stage] + (application.outcome ? ` · ${JobApplications.OUTCOMES[application.outcome]}` : "");
            await followupEditor.refresh();
            followupEditor.announce();
          } else {
            const outcome = await JobContext.persistAcceptedChange(database, head, activeJobChangeProposal);
            activeJobRevision = outcome.revision;
            renderJob(JobContext.recordForUi(activeJobRevision, activeJobSourceRecords));
          }
          if (isEmbeddedDetail && window.parent !== window) {
            window.parent.postMessage({ type: "job-radar-v1-detail-updated", library: "jd", sourceKey: `job:${activeJobRevision.context_id}` }, window.location.origin);
          }
          showJobChangeProposal(null);
          byId("job-detail-message").classList.remove("error");
          byId("job-detail-message").textContent = grouped ? "整组修改已确认并保存，原内容与历史仍保留。" : stageProposal ? "投递状态已确认并保存，旧状态与备注仍保留。" : `建议已由你确认并保存为职位第 ${activeJobRevision.version} 版；旧版本与分析来源仍保留。`;
        } catch (error) {
          byId("job-detail-message").textContent = error.message === "ANALYSIS_STALE" ? "职位已经变化，这条建议已过期，未保存。" : `无法保存建议：${error.message}`;
          byId("job-detail-message").classList.add("error");
        } finally { database?.close(); proposalBusy(false); }
      });
      byId("reject-job-patch").addEventListener("click", async () => {
        if (!activeJobChangeProposal || decidingProposal) return;
        proposalBusy(true);
        let database;
        try {
          database = await Truth.openDatabase();
          if (activeJobChangeProposal.contract_id === JobWorkspaceChanges.CONTRACT) await JobWorkspaceChanges.reject(database, activeJobChangeProposal);
          else if (activeJobChangeProposal.contract_id === JobApplications.PROPOSAL_CONTRACT) await JobApplications.decideStageProposal(database, activeJobChangeProposal, "REJECT");
          else await JobContext.persistRejectedChange(database, activeJobChangeProposal);
          showJobChangeProposal(null);
          byId("job-detail-message").textContent = "建议已拒绝，已保存内容没有变化。";
        } catch (error) {
          byId("job-detail-message").textContent = `决定未保存：${error.message}`;
          byId("job-detail-message").classList.add("error");
        } finally { database?.close(); proposalBusy(false); }
      });
    }
    document.querySelectorAll("[data-job-delete-scope]").forEach((button) => button.addEventListener("click", async () => {
      const controls = [...document.querySelectorAll("[data-job-delete-scope]")];
      controls.forEach((control) => { control.disabled = true; });
      try {
        if (button.dataset.jobDeleteScope === "source") await LocalJobLifecycle.hardDeleteSource(Demo, Demo.DEMO_STORES.jobs, LocalJobLifecycle.sourceIdFor(activeJob));
        else await LocalJobLifecycle.removeCard(Demo, Demo.DEMO_STORES.jobs, activeJob.job_context_id);
        deletePopover.close();
        byId("job-detail-message").textContent = button.dataset.jobDeleteScope === "source" ? "已移除此来源导入的所有职位内容；同批其他来源不受影响。" : "已移除当前职位卡片；来源身份保持不变。";
        if (!completeEmbeddedImport("jd", `job:${activeJob.job_context_id}`)) returnToCardLibrary("/jd.html", "job-guide");
      } catch (error) {
        controls.forEach((control) => { control.disabled = false; });
        byId("job-detail-message").textContent = `无法删除：${error.message}`;
        byId("job-detail-message").classList.add("error");
      }
    }));
  }

  async function renderSavedJobSources() {
    return renderSavedSources("job", async (requested, records) => {
      await selectSavedJobSources(requested);
      if (selectedJobArchiveId !== requested) return;
      if (!byId("job-source-name").value) byId("job-source-name").value = records.find(record => record.source_document_id === requested)?.filename?.replace(/\.[^.]+$/, "") || "";
      refreshJobImportGate();
    });
  }

  return Object.freeze({ initialize: ({ jd: initJobLibrary, "job-import": initJobImport, "job-detail": initJobDetail })[page], refresh: renderJobLibrary, runtimeChanged() {
      if (page === "job-import") refreshJobImportGate();
      if (page === "job-detail" && activeJob) {
        setDetailRuntimeMode(activeJob, "job-ai-pane", "open-job-edit", "job-ai-runtime", "job_conversation");
        window.AriadneJobEvidenceUI?.runtimeChanged();
      }
  } });
} });
