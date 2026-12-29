"use strict";

window.AriadneCandidatePages = Object.freeze({ create(navigation) {
  const Demo = window.JobRadarV1Demo;
  const RuntimeGate = window.JobRadarRuntimeGate;
  const RuntimeExecution = window.AriadneRuntimeExecution;
  const Truth = window.AriadneTruthPersistence;
  const RawSource = window.AriadneRawSourceStorage;
  const SourceInput = window.AriadneSourceInput;
  const ProcessingIndicator = window.AriadneProcessingIndicator;
  const LocalCandidate = window.AriadneLocalCandidateExtraction;
  const LocalCandidateReview = window.AriadneLocalCandidateReview;
  const CardEdits = window.AriadneCardEdits;
  const CandidateCards = window.AriadneCandidateCards;
  const CandidateModel = window.AriadneCandidateModelRuntime;
  const CandidateConversation = window.AriadneCandidateConversation;
  const CandidateConversationPersistence = window.AriadneCandidateConversationPersistence;
  const CandidateWorkspaceConversationRuntime = window.AriadneCandidateWorkspaceConversationRuntime;
  const ConversationUI = window.AriadneConversationUI;
  const ProductShell = window.AriadneProductShell;
  const ModelWorkspaceUI = window.AriadneModelWorkspaceUI;
  const { page, isEmbeddedDetail, delay, byId, escapeHtml, typeLabels, subtypeLabels, materialTypeLabels, factLabels, createDeletePopover, prepareSelectedFiles, archiveSelectedSources, renderSavedSources, currentAriadneMode, createCardRemovalConfirmation, personalErrorCopy, createLibraryEditor, sheet, currentOperationGate, runtimeLabel, runtimeIdentity, setDetailRuntimeMode, cardSubtitleText, humanReviewNotices } = window.AriadnePageServices;
  const { playPendingCardReturn, returnToCardLibrary, completeEmbeddedImport } = navigation;
  let selectedCandidateSources = [];
  let selectedCandidateType = "Resume";
  let activeCandidate = null;
  let pendingDirectEdit = null;
  let editSnapshot = null;
  let candidateProcessingInProgress = false;
  let candidateBatchAbortController = null;
  let candidateExecutionState = "READY";
  let candidateSelectionVersion = 0;
  let candidateModelAttemptGeneration = 0;
  let candidateConsentSelectionVersion = null;
  let candidateConsentRuntimeIdentity = null;
  let candidateConsentId = null;
  let activeCandidateModelOperation = null;
  let activeCandidateWorkingModel = null;
  let candidateClarifications = null;
  let candidateClarificationSources = [];
  let activeCandidateWorkspaceItemId = null;
  let candidateWorkspaceEditDirty = false;
  let candidateWorkspaceExitIntent = null;
  let candidateWorkspacePreviousFocus = null;
  let candidateWorkspaceViewGeneration = 0;
  let candidateWorkspaceViewIntent = "import";
  let candidateWorkspaceConversation = [];
  let activeCandidateConversationSession = null;
  let candidateConversationTurnActive = false;
  let candidateDetailConversationTurnActive = false;
  let candidateReviewSessionTotal = 0;
  let candidateReviewSessionResolved = 0;
  let candidateReviewSourceIds = [];
  let candidateWorkspaceShell = null;
  let candidateSourceInputBinding = null;
  let candidateFilesPending = false;
  let candidateLibraryRender = 0;
  let libraryEditor = null;
  let candidateWorkspaceRemoval = null;
  const normalizedDisplayValue = (value) => String(value || "").trim().toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");

  function candidateImportOperation() {
    const source = selectedCandidateSources[0];
    // The candidate picker currently accepts files only. Before a file exists,
    // gate the picker with the same multimodal operation it can actually start.
    if (!source || ["PDF", "IMAGE", "DOCX"].includes(source.source_type)) return "candidate_image_import";
    return "candidate_text_import";
  }

  function candidateSourceReadLabel(source, phase = "complete") {
    const kind = source?.source_type === "IMAGE" ? "图片" : source?.source_type === "PDF" ? "PDF" : "材料";
    return phase === "reading" ? `正在读取${kind}` : `${kind}已读取`;
  }

  function candidateSharedWorkspace() {
    if (!candidateWorkspaceShell) {
      candidateWorkspaceShell = ProductShell.bindWorkspaceShell(document, {
        layer: "candidate-ai-workspace",
        source: "candidate-working-source",
        processing: "candidate-workspace-processing",
        content: "candidate-card-list",
        save: "candidate-workspace-save",
        save_status: "candidate-workspace-save-status",
        progress: "candidate-understanding-events",
        messages: "candidate-workspace-conversation",
        form: "candidate-workspace-composer",
        conversation_status: "candidate-workspace-conversation-status",
      });
    }
    return candidateWorkspaceShell;
  }

  function candidateTypeLabel(item) { return item?.category || subtypeLabels[item?.item_subtype] || typeLabels[item?.item_type] || "其他经历"; }
  function candidateFactLabel(value) {
    if (CandidateConversation) {
      const semanticKey = CandidateConversation.semanticKeyForFactLabel(value);
      return CandidateConversation.canonicalDisplayLabel(semanticKey, value);
    }
    return factLabels[value] || factLabels[String(value || "").trim().toLowerCase()] || (/[\u3400-\u9fff]/.test(String(value || "")) ? value : "未分类信息");
  }

  function candidateWorkspaceFactLabel(value) {
    return candidateFactLabel(value);
  }

  function candidateAnalysisReady(gate) {
    return gate.allowed && gate.authority.runtime.mode === "model"
      && selectedCandidateSources.length === 1 && ["PDF", "IMAGE", "DOCX"].includes(selectedCandidateSources[0]?.source_type);
  }

  function refreshCandidateImportGate() {
    const mode = currentAriadneMode();
    const operation = mode === "model" ? candidateImportOperation() : "candidate_import";
    const gate = currentOperationGate(operation);
    if (byId("candidate-understanding-provider")) byId("candidate-understanding-provider").textContent = runtimeLabel(gate.authority.runtime);
    const button = byId("start-personal-processing");
    if (!button) return gate;
    const modelReady = candidateAnalysisReady(gate);
    document.body.dataset.candidateImportRuntime = mode === "local" ? "local" : modelReady ? "model-ready" : "model-unavailable";
    button.textContent = candidateProcessingInProgress ? "正在处理"
      : modelReady ? candidateExecutionState === "COMPLETE" ? "查看工作区" : "使用模型分析"
      : candidateExecutionState === "ARCHIVED" ? "原件已保存" : "保存原件";
    button.disabled = candidateFilesPending || candidateProcessingInProgress || !selectedCandidateSources.length || (!modelReady && candidateExecutionState === "ARCHIVED");
    button.classList.toggle("hidden", modelReady && candidateExecutionState === "PROCESSING");
    byId("save-personal-source").classList.toggle("hidden", !modelReady);
    byId("save-personal-source").disabled = candidateFilesPending || candidateProcessingInProgress || !selectedCandidateSources.length || candidateExecutionState === "ARCHIVED";
    byId("personal-file-input").disabled = candidateProcessingInProgress;
    byId("personal-file-input").multiple = true;
    byId("personal-file-input").accept = ".pdf,.docx,.txt,.md,.markdown,.png,.jpg,.jpeg,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown,image/png,image/jpeg";
    byId("personal-dropzone").disabled = candidateProcessingInProgress;
    byId("personal-dropzone").setAttribute("aria-disabled", String(candidateProcessingInProgress));
    byId("saved-candidate-source-select").disabled = candidateProcessingInProgress;
    byId("personal-import-types").querySelectorAll("button").forEach((item) => { item.disabled = candidateProcessingInProgress; });
    byId("personal-runtime-summary").textContent = mode === "local"
      ? "仅保存原件，不识别、不分析。接入 AI 后可继续。"
      : modelReady ? `本次模型导入：${runtimeLabel(gate.authority.runtime)} · 也可以先保存原件`
      : "可以先保存原件。AI 分析需选择一份受支持的材料，并接入可用模型。";
    if (byId("personal-processing-boundary")) byId("personal-processing-boundary").textContent = modelReady
      ? "模型结果只进入待审核工作区" : "仅保存原始材料；不调用模型服务商";
    return gate;
  }

  async function removePersonalLibraryCard(item) {
    if (item.data_class !== "CANONICAL_CONFIRMED") return LocalCandidateReview.removeLegacyContext(Demo, Demo.DEMO_STORES.candidates, item.item_id);
    const database = await Truth.openDatabase();
    try {
      const revision = (await CandidateCards.readConfirmed(database, item.context_id)).revisions[0];
      if (revision?.revision_id !== item.revision_id) throw new Error("context_version_conflict");
      await LocalCandidateReview.persistRemoval(database, revision, item.item_id);
    } finally { database.close(); }
  }

  function candidateCardMarkup(item) {
    const facts = (item.facts || []).slice(0, 4).map((fact) => `<li>${escapeHtml(fact.value)}</li>`).join("");
    const canonical = item.data_class === "CANONICAL_CONFIRMED";
    const href = canonical ? `/candidate-detail.html?context=${encodeURIComponent(item.context_id)}&item=${encodeURIComponent(item.item_id)}` : `/candidate-detail.html?item=${encodeURIComponent(item.item_id)}`;
    const stateBadge = canonical ? "" : '<span class="v1-review-chip">待审核 · 演示</span>';
    return `<a class="v1-candidate-card" data-transition-key="candidate:${escapeHtml(item.item_id)}" href="${href}">
      <div class="v1-card-top"><span class="v1-type-chip">${escapeHtml(candidateTypeLabel(item))}</span>${stateBadge}</div>
      <h3>${escapeHtml(item.title)}</h3><p class="v1-card-subtitle">${escapeHtml(cardSubtitleText(item.subtitle, item.time))}</p>
      <p class="v1-card-summary">${escapeHtml(item.summary || "")}</p><ul>${facts}</ul>
    </a>`;
  }

  function personalGuideCardMarkup() {
    return `<a class="v1-add-guide-card personal" data-transition-key="personal-guide" href="/personal-import.html"><span class="v1-add-guide-icon" aria-hidden="true"></span><span><b>添加个人材料</b></span><p class="v1-guide-copy"><span>保存原件，或选择已存材料交给 AI 分析。</span><span aria-hidden="true">原件保存在工作区，发送模型前需确认</span></p></a>`;
  }

  async function localizedCandidateRecords(records) {
    const localizedById = new Map(Demo.CANDIDATE_FIXTURES.map((item) => [item.item_id, item]));
    return Promise.all(records.map(async (record) => {
      const localized = localizedById.get(record.item_id);
      if (!localized || (record.copy_locale === "zh-CN" && record.title === localized.title)) return record;
      const migrated = {
        ...Demo.clone(record),
        copy_locale: "zh-CN",
        title: localized.title,
        subtitle: localized.subtitle,
        source_refs: Demo.clone(localized.source_refs),
        updated_at: new Date().toISOString(),
      };
      await Demo.put(Demo.DEMO_STORES.candidates, migrated);
      return migrated;
    }));
  }

  async function readPersonalLibrary() {
    // A new Truth-only workspace need not have legacy demo stores. Their
    // absence must not prevent the authoritative library from rendering.
    const legacyDatabase = await Demo.openDatabase();
    let legacyRecords = [];
    try {
      if (legacyDatabase.objectStoreNames.contains(Demo.DEMO_STORES.candidates)) {
        legacyRecords = await LocalCandidateReview.getAll(legacyDatabase, Demo.DEMO_STORES.candidates);
      }
    } finally { legacyDatabase.close(); }
    let canonical = [], revisionRecords = [];
    if (Truth && LocalCandidateReview) {
      const database = await Truth.openDatabase();
      let current;
      try { current = await CandidateCards.readConfirmed(database); } finally { database.close(); }
      const { revisions: revisionsRead, lifecycle: lifecycleRecords } = current;
      revisionRecords = revisionsRead;
      const revisions = LocalCandidateReview.activeConfirmedRevisions(revisionRecords, lifecycleRecords);
      canonical = revisions.flatMap((revision) => (revision.payload.items || []).map((item) => ({ ...item, context_id: revision.context_id, revision_id: revision.revision_id, source_document_ids: revision.provenance?.source_document_ids || [], data_class: "CANONICAL_CONFIRMED", review_status: "CONFIRMED", source_refs: item.grounding_refs || [] })));
    }
    return { canonical, legacy: legacyRecords, revisions: revisionRecords };
  }

  async function renderPersonalLibrary() {
    const rendering = ++candidateLibraryRender;
    const { canonical, legacy, revisions } = await readPersonalLibrary();
    const items = [...canonical, ...await localizedCandidateRecords(legacy)];
    if (rendering !== candidateLibraryRender) return;
    const grid = byId("candidate-card-grid");
    grid.innerHTML = personalGuideCardMarkup() + items.map(candidateCardMarkup).join("");
    libraryEditor?.decorate(items);
    await window.AriadneCardFiles?.mountLibrary(grid, "CANDIDATE", revisions);
    window.requestAnimationFrame(playPendingCardReturn);
  }

  function readCandidateImportState(database) {
    return window.AriadneCurrentRecords.read(database, ["context_proposals", "processing_runs"]);
  }

  function modelSourceImportState(sourceId, records) {
    const proposals = (records.context_proposals || []).filter((proposal) => proposal.proposal_type === "CANDIDATE_CONTEXT"
      && proposal.payload?.contract_id === CandidateModel?.PAYLOAD_CONTRACT_ID
      && proposal.source_document_ids?.includes(sourceId));
    if (proposals.length) return "WORKSPACE";
    const runs = (records.processing_runs || []).filter((run) => run.source_document_id === sourceId && run.operation_type === "CANDIDATE_MODEL_STRUCTURING");
    if (runs.some((run) => run.status === "SUCCEEDED")) return "WORKSPACE";
    return runs.some((run) => run.status === "FAILED" || run.status === "CANCELLED") ? "RETRY" : "NEW";
  }

  async function persistCandidateWorkspaceAcceptance(database, workingModel) {
    const checked = Truth.validateCandidateWorkingModel(workingModel);
    const contextId = `candidate-workspace-context-${checked.source_document_id}`;
    const { candidate_context_revisions: revisions } = await window.AriadneCurrentRecords.read(database,
      ["candidate_context_revisions"], { candidate_context_revisions: { context_id: contextId } });
    const currentRevision = revisions[0] || null;
    const proposals = database.batchGet
      ? (await database.batchGet("context_proposals", checked.proposal_ids)).filter(Boolean)
      : (await LocalCandidateReview.getAll(database, "context_proposals")).filter(entry => checked.proposal_ids.includes(entry.proposal_id));
    const acceptedAt = new Date().toISOString();
    const outcome = Truth.applyWorkspaceAcceptance({
      working_model: checked,
      proposals,
      current_revision: currentRevision,
      expected_revision_version: currentRevision?.version || 0,
      context_id: contextId,
      acceptance_id: `workspace-acceptance-${crypto.randomUUID()}`,
      revision_id: `candidate-workspace-revision-${crypto.randomUUID()}`,
      accepted_at: acceptedAt,
    });
    await Truth.persistWorkspaceAcceptance(database, outcome);
    return outcome;
  }

  function workingCardMarkup(item) {
    const stateClass = item.dedupe_state === "needs_resolution" ? " needs-resolution" : "";
    const stateLabel = item.dedupe_state === "needs_resolution" ? '<span class="v1-working-state needs-resolution">需要确认</span>' : "";
    return `<button class="v1-working-card${stateClass}" type="button" data-working-item="${escapeHtml(item.item_id)}"><span><small>${escapeHtml(candidateTypeLabel(item))}</small><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml([item.subtitle, item.time].filter(Boolean).join(" · "))}</span></span>${stateLabel}<span class="v1-working-chevron" aria-hidden="true">›</span></button>`;
  }

  function candidateWorkingGroupsMarkup(cards) {
    const groupOrder = ["work_experience", "project", "education", "skill_group", "award", "custom_section"];
    const grouped = new Map(groupOrder.map((key) => [key, []]));
    cards.forEach((card) => (grouped.get(card.item_subtype) || grouped.get("custom_section")).push(card));
    return [...grouped.entries()].filter(([, items]) => items.length).map(([type, items]) => `<section class="v1-working-group"><h3>${escapeHtml(subtypeLabels[type] || "其他经历")}</h3>${items.map(workingCardMarkup).join("")}</section>`).join("") || '<p class="v1-conversation-empty">模型未发现可形成 Working Card 的候选信息。</p>';
  }

  function latestCandidateWorkingModel(records, sourceId) {
    return (records.candidate_working_models || []).filter((model) => model.source_document_id === sourceId).sort((left, right) => right.version - left.version)[0] || null;
  }

  async function candidateWorkingModelForDetail(database, sourceId, itemId, canonicalRevision) {
    return CandidateCards.prepareConversation(database, canonicalRevision, itemId, sourceId);
  }

  function setCandidateWorkspaceProgress(steps, currentIndex = steps.length - 1) {
    ModelWorkspaceUI.renderProgress(byId("candidate-understanding-events"), steps, currentIndex);
  }

  function beginCandidateWorkspaceView() {
    candidateWorkspaceViewIntent = "workspace";
    candidateWorkspaceViewGeneration += 1;
    return candidateWorkspaceViewGeneration;
  }

  function workspaceViewIsCurrent(generation) {
    return candidateWorkspaceViewIntent === "workspace" && generation === candidateWorkspaceViewGeneration;
  }

  function renderCandidateWorkspaceConversation() {
    const target = byId("candidate-workspace-conversation");
    if (!target) return;
    ConversationUI.renderMessages(target, candidateWorkspaceConversation, { empty_text: "可以讨论资料，也可以直接要求修改。支持结合上文说明范围与例外；修改先保留在草稿，核对后由你保存。", text_for: (message) => ConversationUI.humanSafeText(message.text ?? message.content) });
  }

  function setCandidateConversationExecutionState(copy = "", active = candidateConversationTurnActive, success = false) {
    ConversationUI.setExecutionState({ form: byId("candidate-workspace-composer"), status: byId("candidate-workspace-conversation-status"), active, copy, success });
  }

  async function restoreCandidateWorkspaceConversation(sourceId, viewGeneration) {
    if (!CandidateWorkspaceConversationRuntime || !CandidateConversationPersistence) throw new Error("candidate_conversation_runtime_dependencies_unavailable");
    const database = await Truth.openDatabase();
    try {
      const session = await CandidateWorkspaceConversationRuntime.resolveSession(database, sourceId);
      const restored = await CandidateConversationPersistence.restoreConversation(database, session.conversation_id);
      if (!workspaceViewIsCurrent(viewGeneration)) return;
      activeCandidateConversationSession = restored.session;
      window.AriadneRuntimeSelection?.bind("candidate-workspace-composer", "candidate_conversation", restored.session.conversation_id);
      candidateWorkspaceConversation = restored.messages;
      renderCandidateWorkspaceConversation();
      const hasActiveTurn = restored.turns.some((turn) => CandidateConversationPersistence.ACTIVE_STATES.includes(turn.state));
      setCandidateConversationExecutionState(hasActiveTurn ? "正在理解…" : "", candidateConversationTurnActive || hasActiveTurn);
      return restored;
    } finally { database.close(); }
  }

  function showCandidateWorkspaceLayer(sourceName, processing = false) {
    const workspace = candidateSharedWorkspace();
    byId("candidate-card-detail").classList.add("hidden");
    const previousFocus = ProductShell.showWorkspace(workspace, { source_name: sourceName || "当前材料", processing, model_workspace_ui: ModelWorkspaceUI, embedded: isEmbeddedDetail });
    if (previousFocus) candidateWorkspacePreviousFocus = previousFocus;
  }

  function renderCandidateWorkspaceCardDetail(itemId) {
    const item = activeCandidateWorkingModel?.payload?.items?.find((entry) => entry.item_id === itemId);
    if (!item) return;
    activeCandidateWorkspaceItemId = itemId;
    byId("candidate-ai-workspace").querySelector(".v1-workspace-content-pane")?.classList.add("is-detail");
    byId("candidate-card-list").classList.add("hidden");
    byId("candidate-card-detail").classList.remove("hidden");
    byId("candidate-card-read").classList.remove("hidden");
    byId("candidate-card-edit").classList.remove("hidden");
    byId("candidate-card-edit-form").classList.add("hidden");
    byId("candidate-card-edit-form").setAttribute("aria-hidden", "true");
    candidateWorkspaceEditDirty = false;
    byId("candidate-card-detail-kind").textContent = candidateTypeLabel(item);
    byId("candidate-card-detail-title").textContent = item.title;
    byId("candidate-card-detail-meta").textContent = [item.subtitle ? `副标题：${item.subtitle}` : "", item.time ? `时间：${item.time}` : ""].filter(Boolean).join(" · ");
    byId("candidate-card-detail-summary").textContent = `摘要：${item.summary || "暂无摘要"}`;
    const visibleFacts = (item.facts || []).filter((fact) => normalizedDisplayValue(fact.value));
    const descriptors = CandidateConversation ? CandidateConversation.candidateFieldDescriptors(item) : [];
    byId("candidate-card-detail-facts").innerHTML = visibleFacts.map((fact) => {
      const descriptor = descriptors.find((entry) => entry.storage_target.kind === "FACT" && entry.storage_target.fact_id === fact.fact_id);
      const label = descriptor?.canonical_display_label || candidateWorkspaceFactLabel(fact.label);
      return `<div><small>${escapeHtml(label)}</small><p>${escapeHtml(fact.value)}</p></div>`;
    }).join("") || "<p>暂无现有信息</p>";
  }

  async function openCandidateWorkspaceCardDetail(itemId) {
    const sourceId = activeCandidateWorkingModel?.source_document_id;
    const viewGeneration = candidateWorkspaceViewGeneration;
    if (!sourceId || !workspaceViewIsCurrent(viewGeneration)) return;
    const database = await Truth.openDatabase();
    let durableHead;
    try { durableHead = await CandidateWorkspaceConversationRuntime.latestWorkingModel(database, sourceId); }
    finally { database.close(); }
    if (!workspaceViewIsCurrent(viewGeneration)) return;
    activeCandidateWorkingModel = durableHead;
    byId("candidate-working-groups").innerHTML = candidateWorkingGroupsMarkup(durableHead.payload.items || []);
    if ((durableHead.payload.items || []).some((item) => item.item_id === itemId)) renderCandidateWorkspaceCardDetail(itemId);
    else returnToCandidateCardList();
  }

  async function renderLatestCandidateWorkspaceSurface(sourceId, durableHead, viewGeneration) {
    if (!workspaceViewIsCurrent(viewGeneration)) return;
    activeCandidateWorkingModel = durableHead;
    candidateClarifications?.update(durableHead, candidateClarificationSources);
    const detailItemId = activeCandidateWorkspaceItemId;
    if (detailItemId === null) {
      await renderCandidateWorkingWorkspace(sourceId, { workingModel: durableHead, viewGeneration });
      return;
    }
    byId("candidate-working-groups").innerHTML = candidateWorkingGroupsMarkup(durableHead.payload.items || []);
    if ((durableHead.payload.items || []).some((item) => item.item_id === detailItemId)) renderCandidateWorkspaceCardDetail(detailItemId);
    else returnToCandidateCardList();
  }

  async function renderCandidateWorkingWorkspace(sourceId, options = {}) {
    const workspace = byId("candidate-ai-workspace");
    if (!workspace || !sourceId) return [];
    const viewGeneration = options.viewGeneration ?? beginCandidateWorkspaceView();
    if (!workspaceViewIsCurrent(viewGeneration)) return [];
    const database = await Truth.openDatabase();
    let records;
    try {
      const where = { source_document_id: sourceId };
      records = await window.AriadneCurrentRecords.read(database,
        ["source_documents", "candidate_working_models", "candidate_workspace_acceptances"],
        { candidate_working_models: where, candidate_workspace_acceptances: where });
    } finally { database.close(); }
    if (!workspaceViewIsCurrent(viewGeneration)) return [];
    const source = records.source_documents.find((record) => record.source_document_id === sourceId);
    const workingModel = options.workingModel || latestCandidateWorkingModel(records, sourceId);
    if (!workingModel) throw new Error("candidate_working_model_missing");
    activeCandidateWorkingModel = Truth.validateCandidateWorkingModel(workingModel);
    const cards = activeCandidateWorkingModel.payload.items || [];
    await restoreCandidateWorkspaceConversation(sourceId, viewGeneration);
    if (!workspaceViewIsCurrent(viewGeneration)) return [];
    showCandidateWorkspaceLayer(source?.filename || "当前材料", false);
    byId("candidate-working-groups").innerHTML = candidateWorkingGroupsMarkup(cards);
    setCandidateWorkspaceProgress(["材料已准备", candidateSourceReadLabel(source), "模型已完成理解", `已生成 ${cards.length} 张候选卡片`]);
    candidateClarificationSources = records.source_documents;
    candidateClarifications?.update(activeCandidateWorkingModel, candidateClarificationSources);
    const accepted = records.candidate_workspace_acceptances.some((event) => event.working_model_id === activeCandidateWorkingModel.working_model_id);
    byId("candidate-workspace-save").disabled = !cards.length || accepted;
    byId("candidate-workspace-save-status").textContent = accepted ? "这版候选人信息已保存。" : "";
    renderCandidateWorkspaceConversation();
    byId("candidate-review-surface").classList.add("hidden");
    return cards;
  }

  function enterCandidateWorkspaceEdit() {
    if (candidateConversationTurnActive) return;
    const item = activeCandidateWorkingModel?.payload?.items?.find((entry) => entry.item_id === activeCandidateWorkspaceItemId);
    if (!item) return;
    byId("candidate-working-edit-title").value = item.title || "";
    byId("candidate-working-edit-category").value = item.category || "";
    byId("candidate-working-edit-subtitle").value = item.subtitle || "";
    byId("candidate-working-edit-time").value = item.time || "";
    byId("candidate-working-edit-summary").value = item.summary || "";
    byId("candidate-working-edit-facts").value = (item.facts || []).map((fact) => fact.value).join("\n");
    byId("candidate-card-read").classList.add("hidden");
    byId("candidate-card-edit").classList.add("hidden");
    byId("candidate-card-edit-form").classList.remove("hidden");
    byId("candidate-card-edit-form").setAttribute("aria-hidden", "false");
    byId("candidate-workspace-save").dataset.beforeEditDisabled = String(byId("candidate-workspace-save").disabled);
    byId("candidate-workspace-save").disabled = true;
    byId("candidate-workspace-save-status").textContent = "";
    candidateWorkspaceEditDirty = false;
    byId("candidate-working-edit-title").focus();
  }

  function cancelCandidateWorkspaceEdit() {
    const wasDisabled = byId("candidate-workspace-save").dataset.beforeEditDisabled === "true";
    renderCandidateWorkspaceCardDetail(activeCandidateWorkspaceItemId);
    byId("candidate-workspace-save").disabled = wasDisabled;
    byId("candidate-workspace-save-status").textContent = wasDisabled ? "这版候选人信息已保存。" : "";
  }

  function requireCandidateWorkspaceTitle() {
    const titleInput = byId("candidate-working-edit-title");
    if (titleInput.value.trim()) {
      titleInput.removeAttribute("aria-invalid");
      return true;
    }
    titleInput.setAttribute("aria-invalid", "true");
    const dialog = byId("candidate-card-title-required-dialog");
    if (!dialog.open) dialog.showModal();
    return false;
  }

  async function persistCandidateWorkspaceEdit() {
    if (byId("candidate-card-edit-form").classList.contains("hidden")) return activeCandidateWorkingModel;
    if (!requireCandidateWorkspaceTitle()) return null;
    const next = await CandidateModel.editedCandidateWorkingModel(activeCandidateWorkingModel, activeCandidateWorkspaceItemId, {
      title: byId("candidate-working-edit-title").value,
      category: byId("candidate-working-edit-category").value,
      subtitle: byId("candidate-working-edit-subtitle").value,
      time: byId("candidate-working-edit-time").value,
      summary: byId("candidate-working-edit-summary").value,
      facts: byId("candidate-working-edit-facts").value,
    });
    const database = await Truth.openDatabase();
    try { await Truth.persistCandidateWorkingModel(database, next); }
    finally { database.close(); }
    activeCandidateWorkingModel = next;
    candidateWorkspaceEditDirty = false;
    await renderCandidateWorkingWorkspace(next.source_document_id, { workingModel: next, viewGeneration: candidateWorkspaceViewGeneration });
    renderCandidateWorkspaceCardDetail(activeCandidateWorkspaceItemId);
    return next;
  }

  async function callCandidateConversationRuntime(request, { includeAttachments = true } = {}) {
    const signatureResponse = await (globalThis.AriadneTransport || globalThis).fetch("/api/candidate-conversation-runtime-signature", { cache: "no-store" });
    const signaturePayload = await signatureResponse.json().catch(() => null);
    const frontendSignature = CandidateWorkspaceConversationRuntime.runtimeSignature();
    const backendSignature = signaturePayload?.runtime_signature;
    if (!signatureResponse.ok || !CandidateWorkspaceConversationRuntime.runtimeSignaturesMatch(frontendSignature, backendSignature)) {
      const error = new Error("RUNTIME_CONTRACT_VERSION_MISMATCH");
      error.code = "RUNTIME_CONTRACT_VERSION_MISMATCH";
      error.failure_layer = "runtime";
      error.network_call_made = false;
      error.diagnostics = {
        stage: "RUNTIME_SIGNATURE",
        error_code: "RUNTIME_CONTRACT_VERSION_MISMATCH",
        provider_called: false,
        provider_response_received: false,
        json_parse_passed: false,
        semantic_schema_passed: false,
        resolution_passed: false,
        canonical_schema_passed: false,
        semantic_guard_passed: false,
        persistence_reached: false,
        runtime_signature_compatible: false,
        frontend_contract_version: frontendSignature.runtime_result_contract_version,
        backend_contract_version: typeof backendSignature?.runtime_result_contract_version === "string" ? backendSignature.runtime_result_contract_version : "unavailable",
      };
      throw error;
    }
    const transport = window.AriadneConversationTurnTransport;
    if (!transport) throw new Error("CONVERSATION_TURN_TRANSPORT_UNAVAILABLE");
    return transport.execute({ request, domain: "CANDIDATE", endpoint: "/api/candidate-conversation-turn",
      fallback_error: "CANDIDATE_CONVERSATION_FAILED", include_attachments: includeAttachments,
      create_error: ({ result }) => {
      const error = new Error(result.error || "CANDIDATE_CONVERSATION_FAILED");
      error.code = result.error || "CANDIDATE_CONVERSATION_FAILED";
      error.failure_layer = result.failure_layer || "runtime";
      error.network_call_made = result.network_call_made === true;
      error.diagnostics = result.diagnostics;
      return error;
    } });
  }

  function requestCandidateWorkspaceRemoval(itemId) {
    const model = activeCandidateWorkingModel;
    const item = model?.payload.items.find(entry => entry.item_id === itemId);
    if (!item) throw new Error("candidate_item_not_found");
    candidateWorkspaceRemoval ||= createCardRemovalConfirmation(async record => {
      const database = await Truth.openDatabase();
      try { await CandidateCards.removeCard(database, { working_model: record.working_model, item_id: record.item_id }); }
      finally { database.close(); }
    }, async record => {
      const database = await Truth.openDatabase();
      try {
        const sourceId = record.working_model.source_document_id;
        const head = await CandidateWorkspaceConversationRuntime.latestWorkingModel(database, sourceId);
        if (activeCandidateWorkingModel?.source_document_id !== sourceId) return;
        await renderLatestCandidateWorkspaceSurface(sourceId, head, candidateWorkspaceViewGeneration);
        returnToCandidateCardList();
      } finally { database.close(); }
    });
    candidateWorkspaceRemoval.open({ ...item, working_model: model }, byId("candidate-workspace-message"));
  }

  async function submitCandidateWorkspaceConversation(content, options = {}) {
    const humanMessage = String(content || "").trim();
    if (!humanMessage || !activeCandidateWorkingModel || candidateConversationTurnActive) return;
    if (!CandidateWorkspaceConversationRuntime || !CandidateConversationPersistence) throw new Error("candidate_conversation_runtime_dependencies_unavailable");
    const sourceId = activeCandidateWorkingModel.source_document_id;
    const viewGeneration = candidateWorkspaceViewGeneration;
    const focus = options.focus || (activeCandidateWorkspaceItemId === null
      ? Object.freeze({ type: "CANDIDATE" })
      : Object.freeze({ type: "ITEM", item_id: activeCandidateWorkspaceItemId }));
    let terminalCopy = "", success = false;
    let database = null;
    const modelSelectionVersion = window.AriadneRuntimeSelection?.version();
    candidateConversationTurnActive = true;
    setCandidateConversationExecutionState("正在理解…", true);
    try {
      await ConversationUI.waitForIndicatorPaint();
      database = await Truth.openDatabase();
      const session = activeCandidateConversationSession?.source_document_id === sourceId
        ? activeCandidateConversationSession
        : await CandidateWorkspaceConversationRuntime.resolveSession(database, sourceId);
      activeCandidateConversationSession = session;
      if (window.AriadneRuntimeSelection?.version() !== modelSelectionVersion) throw new Error("RUNTIME_SELECTION_CHANGED");
      const snapshot = CandidateWorkspaceConversationRuntime.createRuntimeSnapshot({ scope: session.conversation_id });
      const outcome = await CandidateWorkspaceConversationRuntime.executeListTurn({
        database,
        session,
        human_message: humanMessage,
        focus,
        runtime_snapshot: snapshot,
        call_runtime: options.clarification
          ? (request) => window.AriadneCandidateClarifications.runBoundAnswer(options.clarification, request,
            (boundRequest) => callCandidateConversationRuntime(boundRequest, { includeAttachments: false }))
          : callCandidateConversationRuntime,
        on_user_persisted: async () => {
          const restored = await CandidateConversationPersistence.restoreConversation(database, session.conversation_id);
          if (!workspaceViewIsCurrent(viewGeneration)) return;
          candidateWorkspaceConversation = restored.messages;
          renderCandidateWorkspaceConversation();
        },
      });
      success = outcome.status === "SUCCEEDED";
      const restored = await CandidateConversationPersistence.restoreConversation(database, session.conversation_id);
      if (!workspaceViewIsCurrent(viewGeneration)) return outcome;
      candidateWorkspaceConversation = restored.messages;
      renderCandidateWorkspaceConversation();
      if (outcome.status === "STALE") {
        terminalCopy = "候选人信息已发生变化，请基于最新内容重试。";
        await renderLatestCandidateWorkspaceSurface(sourceId, outcome.working_model, viewGeneration);
        return outcome;
      }
      const durableHead = await CandidateWorkspaceConversationRuntime.latestWorkingModel(database, sourceId);
      await renderLatestCandidateWorkspaceSurface(sourceId, durableHead, viewGeneration);
      if (outcome.status === "SUCCEEDED" && outcome.action?.normalized_action?.action === "PROPOSE_REMOVE_ITEM") requestCandidateWorkspaceRemoval(focus.item_id);
      success = outcome.status === "SUCCEEDED";
      return outcome;
    } catch (error) {
      success = false;
      const failureCode = String(error?.code || error?.message);
      terminalCopy = window.AriadnePersonalContext?.errorCopy(error) || window.AriadneResumeTaskSupport?.errorCopy(error) || window.AriadneRuntimeSelection?.errorCopy(error) || (failureCode === "STALE_WORKING_OBSERVATION"
        ? "候选人信息已发生变化，请基于最新内容重试。"
        : failureCode === "FOCUS_VIOLATION"
          ? "这个请求超出了当前卡片范围；候选人信息未修改。"
          : failureCode === "RUNTIME_CONTRACT_VERSION_MISMATCH"
            ? "服务版本已更新，请刷新页面后重试。"
            : failureCode === "EMPTY_RESPONSE"
              ? "模型这次没有返回可用内容，请重试。"
          : "这次没有完成，请重试。");
      if (database && activeCandidateConversationSession?.conversation_id) {
        try {
          const restored = await CandidateConversationPersistence.restoreConversation(database, activeCandidateConversationSession.conversation_id);
          if (workspaceViewIsCurrent(viewGeneration)) {
            candidateWorkspaceConversation = restored.messages;
            renderCandidateWorkspaceConversation();
            const durableHead = await CandidateWorkspaceConversationRuntime.latestWorkingModel(database, sourceId);
            await renderLatestCandidateWorkspaceSurface(sourceId, durableHead, viewGeneration);
          }
        } catch (_restoreError) { /* Preserve the safe failure copy. */ }
      }
      return { status: failureCode === "STALE_WORKING_OBSERVATION" ? "STALE" : "FAILED", message: terminalCopy };
    } finally {
      database?.close?.();
      candidateConversationTurnActive = false;
      setCandidateConversationExecutionState(terminalCopy, false, success);
      if (workspaceViewIsCurrent(viewGeneration)) {
        ConversationUI.settle({ form: byId("candidate-workspace-composer"), messages: byId("candidate-workspace-conversation") });
      }
    }
  }

  function renderCandidateDetailConversation(messages) {
    ConversationUI.renderMessages(byId("candidate-conversation-messages"), messages || [], {
      empty_text: "",
      text_for: (message) => ConversationUI.humanSafeText(message.text ?? message.content),
    });
  }

  async function restoreCandidateDetailConversation(database, conversationId, at = new Date().toISOString()) {
    let restored = await CandidateConversationPersistence.restoreConversation(database, conversationId);
    const expired = restored.turns.filter((turn) => CandidateConversationPersistence.ACTIVE_STATES.includes(turn.state)
      && Date.parse(at) - Date.parse(turn.updated_at) > 300000);
    for (const turn of expired) {
      try {
        await CandidateConversationPersistence.persistFailedTurn(database, {
          ...turn, state: "FAILED", updated_at: at, failure_code: "INTERRUPTED_TURN_EXPIRED",
          state_history: [...turn.state_history, { state: "FAILED", at }],
        });
      } catch (error) {
        if (error.code !== "TURN_NOT_ACTIVE") throw error;
      }
    }
    if (expired.length) restored = await CandidateConversationPersistence.restoreConversation(database, conversationId);
    return restored;
  }

  function setCandidateDetailConversationExecutionState(copy = "", active = candidateDetailConversationTurnActive, success = false) {
    ConversationUI.setExecutionState({
      form: byId("candidate-conversation-form"),
      status: byId("candidate-conversation-status"),
      active,
      copy,
      success,
    });
  }

  async function submitCandidateDetailConversation({ sourceId, itemId, canonicalRevision, content, onRemoval }) {
    const humanMessage = String(content || "").trim();
    if (!humanMessage || !sourceId || !itemId || candidateDetailConversationTurnActive) return;
    if (!CandidateWorkspaceConversationRuntime || !CandidateConversationPersistence) throw new Error("candidate_conversation_runtime_dependencies_unavailable");
    let terminalCopy = "", success = false;
    let database = null;
    const modelSelectionVersion = window.AriadneRuntimeSelection?.version();
    candidateDetailConversationTurnActive = true;
    setCandidateDetailConversationExecutionState("正在理解…", true);
    try {
      await ConversationUI.waitForIndicatorPaint();
      database = await Truth.openDatabase();
      const workingModel = await candidateWorkingModelForDetail(database, sourceId, itemId, canonicalRevision);
      const session = await CandidateWorkspaceConversationRuntime.resolveSession(database, sourceId);
      activeCandidateConversationSession = session;
      activeCandidateWorkingModel = workingModel;
      if (window.AriadneRuntimeSelection?.version() !== modelSelectionVersion) throw new Error("RUNTIME_SELECTION_CHANGED");
      const snapshot = CandidateWorkspaceConversationRuntime.createRuntimeSnapshot({ scope: session.conversation_id });
      const outcome = await CandidateWorkspaceConversationRuntime.executeListTurn({
        database,
        session,
        human_message: humanMessage,
        focus: Object.freeze({ type: "ITEM", item_id: itemId }),
        runtime_snapshot: snapshot,
        call_runtime: callCandidateConversationRuntime,
        on_user_persisted: async () => {
          const restored = await CandidateConversationPersistence.restoreConversation(database, session.conversation_id);
          renderCandidateDetailConversation(restored.messages);
        },
      });
      const restored = await CandidateConversationPersistence.restoreConversation(database, session.conversation_id);
      renderCandidateDetailConversation(restored.messages);
      activeCandidateWorkingModel = outcome.working_model || await CandidateWorkspaceConversationRuntime.latestWorkingModel(database, sourceId);
      const workingItem = activeCandidateWorkingModel.payload.items.find((item) => item.item_id === itemId);
      const resultType = outcome.action?.normalized_action?.action || "UNKNOWN";
      const proposalCreated = resultType === "PATCH_ITEM" && Boolean(workingItem);
      const form = byId("candidate-conversation-form");
      form.dataset.ariadneResultType = resultType;
      form.dataset.ariadneWorkingProposalCreated = proposalCreated ? "yes" : "no";
      form.dataset.ariadneConfirmedMutationBeforeSave = "no";
      if (proposalCreated) {
        showCandidateDetailWorkingProposal(activeCandidate, workingItem, outcome.assistant_message?.text);
      }
      if (outcome.status === "SUCCEEDED" && resultType === "PROPOSE_REMOVE_ITEM") onRemoval();
      if (outcome.status === "STALE") terminalCopy = "候选人信息已发生变化，请刷新后重试。";
      success = outcome.status === "SUCCEEDED";
      return outcome;
    } catch (error) {
      const code = String(error?.code || error?.message || "");
      terminalCopy = window.AriadnePersonalContext?.errorCopy(error) || window.AriadneResumeTaskSupport?.errorCopy(error) || window.AriadneRuntimeSelection?.errorCopy(error) || (code === "RUNTIME_CONTRACT_VERSION_MISMATCH"
        ? "服务版本已更新，请刷新页面后重试。"
        : code === "EMPTY_RESPONSE"
          ? "模型这次没有返回可用内容，请重试。"
          : "这次没有完成，请重试。");
      if (database && activeCandidateConversationSession?.conversation_id) {
        try {
          const restored = await CandidateConversationPersistence.restoreConversation(database, activeCandidateConversationSession.conversation_id);
          renderCandidateDetailConversation(restored.messages);
        } catch (_restoreError) { /* Preserve the bounded failure copy. */ }
      }
      return null;
    } finally {
      database?.close?.();
      candidateDetailConversationTurnActive = false;
      setCandidateDetailConversationExecutionState(terminalCopy, false, success);
      ConversationUI.settle({ form: byId("candidate-conversation-form"), messages: byId("candidate-conversation-messages") });
    }
  }

  function returnToCandidateCardList() {
    byId("candidate-card-detail").classList.add("hidden");
    byId("candidate-card-list").classList.remove("hidden");
    byId("candidate-ai-workspace").querySelector(".v1-workspace-content-pane")?.classList.remove("is-detail");
    activeCandidateWorkspaceItemId = null;
    candidateWorkspaceEditDirty = false;
  }

  function requestCandidateCardBack() {
    const editOpen = !byId("candidate-card-edit-form").classList.contains("hidden");
    if (!editOpen) return returnToCandidateCardList();
    if (!candidateWorkspaceEditDirty) return cancelCandidateWorkspaceEdit();
    if (!requireCandidateWorkspaceTitle()) return undefined;
    const dialog = byId("candidate-card-unsaved-dialog");
    if (!dialog.open) dialog.showModal();
    return undefined;
  }

  function closeCandidateWorkspaceLayer(destination = "import") {
    candidateWorkspaceViewIntent = destination;
    candidateWorkspaceViewGeneration += 1;
    ProductShell.hideWorkspace(candidateSharedWorkspace(), { embedded: isEmbeddedDetail, restore_focus: destination === "profile" ? null : candidateWorkspacePreviousFocus });
    activeCandidateWorkspaceItemId = null;
    candidateWorkspaceEditDirty = false;
    if (destination === "profile") {
      if (!completeEmbeddedImport("personal", "personal-guide")) window.location.assign("/personal-information.html");
      return;
    }
  }

  function requestCandidateWorkspaceExit(destination) {
    const editOpen = !byId("candidate-card-edit-form").classList.contains("hidden");
    if (!editOpen || !candidateWorkspaceEditDirty) return closeCandidateWorkspaceLayer(destination);
    if (!requireCandidateWorkspaceTitle()) return undefined;
    candidateWorkspaceExitIntent = destination;
    const dialog = byId("candidate-workspace-close-dialog");
    if (!dialog.open) dialog.showModal();
    return undefined;
  }

  async function saveCandidateWorkspaceToProfile() {
    if (!byId("candidate-card-edit-form").classList.contains("hidden")) return;
    const workingModel = Truth.validateCandidateWorkingModel(activeCandidateWorkingModel);
    const database = await Truth.openDatabase();
    try {
      await persistCandidateWorkspaceAcceptance(database, workingModel);
      ProductShell.setFeedback(byId("candidate-workspace-save-status"), { state: "SUCCESS", copy: "已保存到个人资料。" });
      byId("candidate-workspace-save").disabled = true;
    } catch (error) {
      if (["candidate_working_model_stale", "context_version_conflict"].includes(String(error?.code || error?.message))) {
        ProductShell.setFeedback(byId("candidate-workspace-save-status"), { state: "FAILURE", copy: "内容已更新，请重新查看后再保存。" });
        return;
      }
      throw error;
    } finally { database.close(); }
    await delay(360);
    closeCandidateWorkspaceLayer("profile");
  }

  async function renderSavedCandidatePdfSources() { return renderSavedSources("candidate", selectSavedCandidatePdf); }

  async function selectSavedCandidatePdf(sourceId) {
    const selectionVersion = ++candidateSelectionVersion;
    candidateSourceInputBinding?.invalidate();
    resetInvalidCandidateSelection();
    activeCandidateWorkingModel = null;
    await renderAwaitingCandidateReviews({ reset: true, sourceIds: [] });
    if (!sourceId || selectionVersion !== candidateSelectionVersion) return;
    const database = await Truth.openDatabase();
    let restoredWorkingModel = null;
    try {
      const { sources: [resolved] } = await RawSource.resolveArchive(database, sourceId, "CANDIDATE");
      const sourceDocument = resolved.source_document;
      if (selectionVersion !== candidateSelectionVersion) return;
      const records = await window.AriadneCurrentRecords.read(database, ["candidate_working_models", "context_proposals", "processing_runs"],
        { candidate_working_models: { source_document_id: sourceId } });
      if (selectionVersion !== candidateSelectionVersion) return;
      restoredWorkingModel = latestCandidateWorkingModel(records, sourceId);
      selectedCandidateSources = [{
        file: resolved.file, mime_type: sourceDocument.mime_type, source_type: sourceDocument.source_type,
        content_hash: sourceDocument.content_hash, source_document_id: sourceDocument.source_document_id,
        batch_id: `batch-candidate-${crypto.randomUUID()}`, import_state: modelSourceImportState(sourceId, records),
      }];
    } catch (error) {
      if (selectionVersion !== candidateSelectionVersion) return;
      throw error;
    } finally { database.close(); }
    closeCandidateWorkspaceLayer("import");
    setCompletedSourceSheet(false);
    activeCandidateWorkingModel = restoredWorkingModel ? Truth.validateCandidateWorkingModel(restoredWorkingModel) : null;
    candidateExecutionState = activeCandidateWorkingModel ? "COMPLETE" : "ARCHIVED";
    byId("personal-page-message").textContent = "已恢复原件；尚未发起新的分析。";
    byId("personal-page-message").classList.remove("error");
    showCandidateSource(selectedCandidateSources[0]);
    await renderAwaitingCandidateReviews({ reset: true, sourceIds: [sourceId] });
  }

  function proposalItemEditor(item, index, fallbackRefs) {
    const evidence = (item.grounding_refs || fallbackRefs || [])[0];
    return `<section class="v1-review-item" data-review-item="${index}"><div class="v1-review-source"><p class="v1-section-label">原文</p><p class="v1-review-evidence">${escapeHtml(evidence?.excerpt_or_reference || "无可用结构化摘录")}</p><small>${escapeHtml(evidence?.location || "来源位置待人工核对")}</small></div><div class="v1-review-result"><p class="v1-section-label">提取结果</p><label>标题<input data-field="title" value="${escapeHtml(item.title || "")}"></label><label>组织 / 副标题<input data-field="subtitle" value="${escapeHtml(item.subtitle || "")}"></label><label>日期<input data-field="time" value="${escapeHtml(item.time || "")}"></label><label>摘要<textarea data-field="summary">${escapeHtml(item.summary || "")}</textarea></label><label>事实（每行一条）<textarea data-field="facts">${escapeHtml((item.facts || []).map((fact) => fact.value).join("\n"))}</textarea></label></div></section>`;
  }

  function proposalReviewMarkup(proposal, position, total) {
    const items = proposal.payload.items?.length ? proposal.payload.items : [{ item_id: `user-item-${proposal.proposal_id}`, item_type: "OTHER", title: "", subtitle: null, time: null, facts: [], grounding_refs: proposal.grounding_refs, warnings: [], uncertainties: [], review_status: "NEEDS_REVIEW" }];
    const warnings = [...(proposal.warnings || []), ...items.flatMap((item) => item.warnings || [])];
    const notices = humanReviewNotices(warnings);
    const materialLabel = materialTypeLabels[proposal.payload.candidate_material_type] || "个人材料";
    const modelProposal = proposal.payload.contract_id === CandidateModel?.PAYLOAD_CONTRACT_ID;
    const sourceKind = modelProposal ? "模型提案" : "本地确定规则";
    return `<article class="v1-review-card" data-proposal-id="${escapeHtml(proposal.proposal_id)}"><p class="v1-review-progress">第 ${position} / ${total} 条</p><h3>${escapeHtml(candidateTypeLabel(items[0]))} · ${escapeHtml(materialLabel)}</h3><p class="v1-review-note">来源：${escapeHtml(proposal.source_label || "本地文件")} · ${sourceKind}${proposal.payload.manual_review_required ? " · 需要人工核对" : ""}</p>${notices.length ? `<p class="v1-review-warning">${escapeHtml(notices.join(" "))}</p>` : ""}${items.map((item, index) => proposalItemEditor(item, index, proposal.grounding_refs)).join("")}<p class="v1-review-note">确认会保存当前字段；如字段经过修改，系统会在内部记录为用户编辑。原始提案始终保留。</p><div class="v1-button-row"><button type="button" class="v1-primary-button" data-review-action="confirm">确认</button><button type="button" class="v1-tertiary-button" data-review-action="reject">拒绝</button></div></article>`;
  }

  async function renderAwaitingCandidateReviews({ advance = false, reset = false, sourceIds } = {}) {
    if (!LocalCandidateReview || !byId("candidate-review-surface")) return;
    if (sourceIds !== undefined) candidateReviewSourceIds = [...new Set(sourceIds || [])];
    const selectionVersion = candidateSelectionVersion;
    if (!candidateReviewSourceIds.length) {
      candidateReviewSessionTotal = candidateReviewSessionResolved = 0;
      byId("candidate-review-surface").classList.add("hidden");
      byId("candidate-review-surface").dataset.rawSourceIntegrity = "not-applicable";
      byId("candidate-review-list").innerHTML = "";
      return [];
    }
    const database = await Truth.openDatabase();
    let proposals;
    try {
      const sources = await LocalCandidateReview.getAll(database, "source_documents");
      const sourceById = new Map(sources.map((source) => [source.source_document_id, source]));
      let proposalRecords = (await LocalCandidateReview.getAll(database, "context_proposals"))
        .filter(record => record.source_document_ids?.some(id => candidateReviewSourceIds.includes(id)));
      if (selectionVersion !== candidateSelectionVersion) return [];
      proposalRecords = await LocalCandidateReview.ensureItemProposalQueue(database, proposalRecords);
      const reviewContracts = new Set(["ariadne-local-candidate-proposal-payload-v1"]);
      proposals = proposalRecords.filter((proposal) => candidateReviewSourceIds.length && proposal.proposal_type === "CANDIDATE_CONTEXT" && proposal.status === "AWAITING_REVIEW" && reviewContracts.has(proposal.payload?.contract_id) && proposal.source_document_ids?.some((sourceId) => candidateReviewSourceIds.includes(sourceId))).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.proposal_id.localeCompare(b.proposal_id)).map((proposal) => ({ ...proposal, source_label: sourceById.get(proposal.source_document_ids[0])?.filename || null }));
      const proposalSourceIds = [...new Set(proposals.flatMap((proposal) => proposal.source_document_ids || []))];
      if (proposalSourceIds.length && !RawSource) throw new Error("raw_source_resolver_unavailable");
      for (const sourceId of proposalSourceIds) await RawSource.resolveRawSource(database, sourceId);
    } finally { database.close(); }
    if (selectionVersion !== candidateSelectionVersion) return [];
    if (reset || !candidateReviewSessionTotal) { candidateReviewSessionTotal = proposals.length; candidateReviewSessionResolved = 0; }
    else if (advance) candidateReviewSessionResolved += 1;
    if (proposals.length > candidateReviewSessionTotal - candidateReviewSessionResolved) candidateReviewSessionTotal = candidateReviewSessionResolved + proposals.length;
    byId("candidate-review-surface").classList.toggle("hidden", !proposals.length);
    byId("candidate-review-surface").dataset.rawSourceIntegrity = proposals.length ? "verified" : "not-applicable";
    const modelReview = proposals[0]?.payload?.contract_id === CandidateModel?.PAYLOAD_CONTRACT_ID;
    byId("candidate-review-heading").textContent = modelReview ? "模型候选信息提案" : "本地候选信息提案";
    byId("candidate-review-heading").nextElementSibling.textContent = modelReview ? "这些内容来自所选模型，尚未成为已确认候选信息。" : "这些内容来自本地确定规则，尚未成为已确认候选信息。";
    byId("candidate-review-list").innerHTML = proposals.length ? proposalReviewMarkup(proposals[0], Math.min(candidateReviewSessionResolved + 1, candidateReviewSessionTotal), candidateReviewSessionTotal) : "";
    if (!proposals.length) { candidateReviewSessionTotal = 0; candidateReviewSessionResolved = 0; }
    return proposals;
  }

  function editedItemsFromCard(card, proposal) {
    return [...card.querySelectorAll("[data-review-item]")].map((section, index) => {
      const original = proposal.payload.items[index] || { item_id: `user-item-${crypto.randomUUID()}`, item_type: "OTHER", grounding_refs: proposal.grounding_refs, warnings: [], uncertainties: [] };
      const value = (field) => section.querySelector(`[data-field="${field}"]`).value.trim();
      const facts = CardEdits.facts(original.facts, value("facts"));
      const unchanged = value("title") === String(original.title || "") && (value("subtitle") || null) === (original.subtitle || null) && (value("time") || null) === (original.time || null) && (value("summary") || null) === (original.summary || null) && JSON.stringify(facts) === JSON.stringify(original.facts || []);
      if (unchanged) return structuredClone(original);
      return { ...original, title: value("title"), subtitle: value("subtitle") || null, time: value("time") || null, summary: value("summary") || null, facts, review_status: "NEEDS_REVIEW", content_origin: "USER_CONFIRMED" };
    });
  }

  async function reviewCandidateProposal(proposalId, action, card) {
    const buttons = [...card.querySelectorAll("[data-review-action]")];
    buttons.forEach((button) => { button.disabled = true; });
    const activeButton = card.querySelector(`[data-review-action="${action}"]`);
    if (activeButton) activeButton.textContent = action === "reject" ? "正在拒绝…" : "正在确认…";
    const database = await Truth.openDatabase();
    try {
      const proposal = (await LocalCandidateReview.getAll(database, "context_proposals")).find((item) => item.proposal_id === proposalId);
      if (!proposal) throw new Error("candidate_proposal_not_found");
      const editedItems = action === "reject" ? null : editedItemsFromCard(card, proposal);
      const decision = action === "reject" ? "REJECT" : JSON.stringify(editedItems) === JSON.stringify(proposal.payload.items) ? "CONFIRM" : "EDIT_AND_CONFIRM";
      const acceptedPayload = decision === "CONFIRM" ? proposal.payload : decision === "EDIT_AND_CONFIRM" ? LocalCandidateReview.editedPayload(proposal, editedItems) : null;
      const outcome = await LocalCandidateReview.persistDecision(database, proposal, decision, acceptedPayload);
      const remaining = await renderAwaitingCandidateReviews({ advance: true });
      byId("personal-page-message").textContent = remaining.length ? "当前内容已处理，继续审核下一条。" : outcome.revision ? "全部内容已审核并保存为候选信息。" : "全部待审核内容已处理。";
      const confirmedItemId = outcome.revision?.payload?.items?.[0]?.item_id;
      if (!remaining.length) completeEmbeddedImport("personal", confirmedItemId ? `candidate:${confirmedItemId}` : "personal-guide");
    } catch (error) {
      buttons.forEach((button) => { button.disabled = false; });
      if (activeButton) activeButton.textContent = action === "reject" ? "拒绝" : "确认";
      throw error;
    } finally { database.close(); }
  }

  function showCandidateSource(source) {
    SourceInput.renderBundlePreview({
      container: byId("personal-file-preview"), list: byId("personal-source-preview-list"), picker: byId("personal-upload-source"),
    }, selectedCandidateSources, { reveal: true });
    refreshCandidateImportGate();
  }

  function setCandidateExtractionState(state, label) {
    const active = !["READY_FOR_REVIEW", "CANCELLED", "FAILED", "COMPLETE"].includes(state);
    ProcessingIndicator.set(byId("personal-processing"), {
      active,
      copy: label,
      boundary: currentAriadneMode() === "model" ? "正在等待模型时不会改用本地结果" : "仅保存原件 · 不进行识别或分析",
      state,
    });
  }

  function setCompletedSourceSheet(open) {
    sheet(open, "completed-source-sheet");
  }

  function resetInvalidCandidateSelection() {
    selectedCandidateSources = [];
    candidateExecutionState = "READY";
    byId("personal-file-input").value = "";
    SourceInput.renderBundlePreview({ container: byId("personal-file-preview"), list: byId("personal-source-preview-list"), picker: byId("personal-upload-source") }, []);
    byId("personal-page-message").textContent = "";
    byId("personal-page-message").classList.remove("error");
    byId("personal-processing")?.classList.add("hidden");
    refreshCandidateImportGate();
  }

  async function runCandidateProcessing() {
    if (candidateProcessingInProgress || !selectedCandidateSources.length) return;
    const sources = [...selectedCandidateSources];
    candidateProcessingInProgress = true;
    refreshCandidateImportGate();
    try {
      const { documents, archive } = await archiveSelectedSources({ sources, adapter: LocalCandidate });
      const selectionUnchanged = JSON.stringify(selectedCandidateSources.map(source => source.source_document_id)) === JSON.stringify(sources.map(source => source.source_document_id));
      if (selectionUnchanged) candidateExecutionState = "ARCHIVED";
      byId("personal-page-message").textContent = selectionUnchanged
        ? `已保存 ${documents.length} 份原件，未识别或分析。接入 AI 后可从上方选择原件继续。`
        : `已保存 ${documents.length} 份原件；当前选择已变化，新材料还需保存。`;
      byId("personal-page-message").classList.remove("error");
    } catch (error) {
      byId("personal-page-message").textContent = "原件保存未完成，请重试；已成功保存的文件会保留。";
      byId("personal-page-message").classList.add("error");
    } finally {
      candidateProcessingInProgress = false;
      refreshCandidateImportGate();
      await renderSavedCandidatePdfSources();
    }
  }

  async function openCandidateModelConsent() {
    const gate = CandidateModel.assertEligibleGate(refreshCandidateImportGate());
    const selectionVersion = candidateSelectionVersion;
    const selectedRuntimeIdentity = runtimeIdentity(gate.authority.runtime);
    if (candidateProcessingInProgress || selectedCandidateSources.length !== 1) throw new Error("candidate_model_pdf_required");
    const source = CandidateModel.assertMultimodalSource(selectedCandidateSources[0]);
    if (!["NEW", "RETRY", "WORKSPACE"].includes(source.import_state)) {
      throw new Error("candidate_model_processing_not_actionable");
    }
    const database = await Truth.openDatabase();
    try {
      await SourceInput.persistDurableBundle({
        database,
        sources: [source],
        sourceDocumentFor: LocalCandidate.sourceDocumentFor,
        persistDurableSource: LocalCandidate.persistCanonicalSource,
      });
    } finally { database.close(); }
    if (selectionVersion !== candidateSelectionVersion || selectedRuntimeIdentity !== runtimeIdentity(CandidateModel.assertEligibleGate(refreshCandidateImportGate()).authority.runtime)) {
      throw new Error("candidate_model_consent_mismatch");
    }
    candidateConsentSelectionVersion = selectionVersion;
    candidateConsentRuntimeIdentity = selectedRuntimeIdentity;
    candidateConsentId = `consent-candidate-model-${crypto.randomUUID()}`;
    byId("candidate-model-consent-provider").textContent = gate.authority.runtime.provider === "codex" ? "Codex / OpenAI" : gate.authority.runtime.provider;
    byId("candidate-model-consent-model").textContent = gate.authority.runtime.model;
    const dialog = byId("candidate-model-consent-dialog");
    if (!dialog.open) dialog.showModal();
    return undefined;
  }

  function runCandidateModelProcessing(gate, confirmedAt, consentId) {
    if (activeCandidateModelOperation?.consentId === consentId) return activeCandidateModelOperation.promise;
    const promise = executeCandidateModelProcessing(gate, confirmedAt, consentId);
    activeCandidateModelOperation = { consentId, promise };
    promise.then(
      () => { if (activeCandidateModelOperation?.promise === promise) activeCandidateModelOperation = null; },
      () => { if (activeCandidateModelOperation?.promise === promise) activeCandidateModelOperation = null; },
    );
    return promise;
  }

  async function executeCandidateModelProcessing(gate, confirmedAt, consentId) {
    CandidateModel.assertEligibleGate(gate);
    if (!RuntimeExecution || !Truth || !RawSource || !LocalCandidate || !CandidateModel) throw new Error("candidate_model_runtime_dependencies_unavailable");
    const source = CandidateModel.assertMultimodalSource(selectedCandidateSources[0]);
    const descriptor = RuntimeGate.modelDescriptorForRuntime(gate.authority.runtime, gate.operation);
    const snapshot = RuntimeExecution.createRuntimeSnapshot(gate.authority.runtime, {
      modelDescriptor: descriptor,
      credentialRef: RuntimeGate.credentialFor(gate.authority.runtime),
      adapterVersion: descriptor.adapter_version,
      promptVersion: CandidateModel.PROMPT_VERSION,
      schemaVersion: CandidateModel.SCHEMA_VERSION,
      deliveryMethod: CandidateModel.DELIVERY_METHOD,
      operation: gate.operation.toUpperCase(),
    });
    const consent = CandidateModel.consentFor(source, snapshot, confirmedAt, consentId);
    const selectionVersion = candidateSelectionVersion;
    const selectedRuntime = runtimeIdentity(gate.authority.runtime);
    const operationIdentity = await CandidateModel.operationIdentityFor(source, snapshot, consent);
    const isCurrentSelection = () => selectionVersion === candidateSelectionVersion
      && selectedRuntime === runtimeIdentity(refreshCandidateImportGate().authority.runtime);
    if (!isCurrentSelection()) throw new Error("candidate_model_consent_mismatch");
    const attemptGeneration = ++candidateModelAttemptGeneration;
    const workspaceViewGeneration = beginCandidateWorkspaceView();
    candidateWorkspaceConversation = [];
    activeCandidateConversationSession = null;
    window.AriadneRuntimeSelection?.bind("candidate-workspace-composer", "candidate_conversation", null);
    const abortController = new AbortController();
    candidateProcessingInProgress = true;
    candidateExecutionState = "PROCESSING";
    candidateBatchAbortController = abortController;
    byId("replace-personal-file").textContent = "取消本次分析";
    showCandidateWorkspaceLayer(source.file.name, true);
    setCandidateWorkspaceProgress(["正在准备材料", candidateSourceReadLabel(source, "reading"), "等待模型理解", "整理候选卡片"], 0);
    byId("candidate-clarification-list").innerHTML = '<p data-entry-type="CLARIFYING_QUESTION_EMPTY">完成理解后，需要补充的问题会显示在这里。</p>';
    setCandidateExtractionState("PREPARING", "正在校验本机保存的原始材料");
    refreshCandidateImportGate();
    let database = null;
    let run = null;
    try {
      await ConversationUI.waitForIndicatorPaint();
      database = await Truth.openDatabase();
      await Truth.persistRecord(database, "runtime_snapshots", snapshot);
      run = CandidateModel.processingRunFor(source, snapshot.snapshot_id, "PENDING", new Date().toISOString(), { run_id: `run-${operationIdentity.operation_id}` });
      if (!await CandidateModel.claimProcessingRun(database, run)) return;
      const sourceDocument = await RawSource.sourceDocumentForId(database, source.source_document_id);
      const resolved = await RawSource.resolveRawSource(database, source.source_document_id);
      if (abortController.signal.aborted) throw Object.assign(new Error("candidate_model_cancelled"), { name: "AbortError" });
      const startedAt = new Date().toISOString();
      run = CandidateModel.processingRunFor(source, snapshot.snapshot_id, "RUNNING", startedAt, { run_id: run.run_id, started_at: startedAt });
      await Truth.persistRecord(database, "processing_runs", run);
      setCandidateExtractionState("EXTRACTING", source.source_type === "IMAGE" ? "正在准备原始图片" : source.source_type === "DOCX" ? "正在准备 Word 正文和内嵌图片" : "正在准备完整 PDF 渲染页面");
      setCandidateWorkspaceProgress(["材料已准备", candidateSourceReadLabel(source, "reading"), "等待模型理解", "整理候选卡片"], 1);
      const documentDataUrl = await LocalCandidate.readAsDataURL(resolved.file, sourceDocument.mime_type);
      if (abortController.signal.aborted) throw Object.assign(new Error("candidate_model_cancelled"), { name: "AbortError" });
      const request = CandidateModel.requestFor({
        source: { ...source, file: resolved.file },
        sourceDocument,
        documentDataUrl,
        snapshot,
        run,
        consent,
        operationIdentity,
      });
      setCandidateExtractionState("STRUCTURING", `正在使用模型分析：${source.file.name}`);
      setCandidateWorkspaceProgress(["材料已准备", candidateSourceReadLabel(source), "模型正在理解材料", "整理候选卡片"], 2);
      if (!isCurrentSelection()) throw new Error("candidate_model_consent_mismatch");
      const response = await (globalThis.AriadneTransport || globalThis).fetch("/api/candidate-model-structure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: abortController.signal,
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
      if (abortController.signal.aborted) throw Object.assign(new Error("candidate_model_cancelled"), { name: "AbortError" });
      const proposals = CandidateModel.proposalsFor({ source: { ...source, file: resolved.file }, run, result, operationIdentity, snapshot });
      const isCurrentOperation = () => attemptGeneration === candidateModelAttemptGeneration && isCurrentSelection()
        && selectedCandidateSources[0]?.source_document_id === source.source_document_id;
      await CandidateModel.persistSuccessfulResult(database, run, proposals, abortController.signal, isCurrentOperation);
      const records = await window.AriadneCurrentRecords.read(database, ["candidate_working_models"],
        { candidate_working_models: { source_document_id: source.source_document_id } });
      const previousWorkingModel = latestCandidateWorkingModel(records, source.source_document_id);
      const workingModel = proposals.length ? await CandidateModel.candidateWorkingModelFor(proposals, previousWorkingModel) : null;
      if (!isCurrentOperation()) throw new Error("candidate_model_processing_run_stale");
      if (workingModel) await Truth.persistCandidateWorkingModel(database, workingModel);
      if (attemptGeneration === candidateModelAttemptGeneration) {
        candidateExecutionState = workingModel ? "COMPLETE" : "READY";
        setCandidateExtractionState("READY_FOR_REVIEW", proposals.length ? "Candidate Working Cards 已生成" : "模型未发现可形成卡片的候选信息");
        byId("personal-page-message").textContent = "";
        byId("personal-page-message").classList.remove("error");
        await renderAwaitingCandidateReviews({ reset: true, sourceIds: [] });
        if (workingModel && workspaceViewIsCurrent(workspaceViewGeneration)) await renderCandidateWorkingWorkspace(source.source_document_id, { workingModel, viewGeneration: workspaceViewGeneration });
        else if (!workingModel && workspaceViewIsCurrent(workspaceViewGeneration)) {
          activeCandidateWorkingModel = null;
          showCandidateWorkspaceLayer(source.file.name, false);
          byId("candidate-working-groups").innerHTML = '<p class="v1-conversation-empty">模型没有发现可形成卡片的候选信息。</p>';
          setCandidateWorkspaceProgress(["材料已准备", candidateSourceReadLabel(source), "模型已完成理解", "没有发现可形成卡片的信息"]);
          byId("candidate-clarification-list").innerHTML = '<p data-entry-type="CLARIFYING_QUESTION_EMPTY">当前没有需要补充的问题。</p>';
          byId("candidate-workspace-save-status").textContent = "没有可保存的候选人信息。";
        }
      }
    } catch (error) {
      if (database && run && ["PENDING", "RUNNING"].includes(run.status)) {
        const terminal = error?.name === "AbortError"
          ? Truth.cancelProcessingRun(run, new Date().toISOString())
          : CandidateModel.processingRunFor(source, snapshot.snapshot_id, "FAILED", run.started_at || new Date().toISOString(), {
            run_id: run.run_id,
            started_at: run.started_at || new Date().toISOString(),
            finished_at: new Date().toISOString(),
            error_code: String(error?.code || error?.message || "candidate_model_execution_failed").slice(0, 180),
          });
        await Truth.persistRecord(database, "processing_runs", terminal);
      }
      if (attemptGeneration === candidateModelAttemptGeneration) candidateExecutionState = "READY";
      if (error?.name === "AbortError") {
        if (attemptGeneration === candidateModelAttemptGeneration) {
          closeCandidateWorkspaceLayer("import");
          setCandidateExtractionState("CANCELLED", "已取消本次模型分析");
          byId("personal-page-message").textContent = "本次模型分析已取消；没有保存新的模型提案。";
          byId("personal-page-message").classList.remove("error");
        }
        return;
      }
      if (String(error?.message || error) === "candidate_model_processing_run_stale") return;
      if (attemptGeneration === candidateModelAttemptGeneration && workspaceViewIsCurrent(workspaceViewGeneration)) closeCandidateWorkspaceLayer("import");
      error.candidateModelExecution = true;
      throw error;
    } finally {
      database?.close?.();
      if (attemptGeneration === candidateModelAttemptGeneration) {
        candidateBatchAbortController = null;
        candidateProcessingInProgress = false;
        byId("replace-personal-file").textContent = "替换";
        byId("personal-processing").classList.add("hidden");
        refreshCandidateImportGate();
        renderSavedCandidatePdfSources().catch(showPersonalError);
      }
    }
  }

  function initPersonal() {
    libraryEditor = createLibraryEditor("candidate-card-grid", "personal-page-message", removePersonalLibraryCard, renderPersonalLibrary);
    renderPersonalLibrary().catch(showPersonalError);
  }

  function initPersonalImport() {
    if (window.AriadneCandidateClarifications && byId("candidate-clarification-list")) {
      candidateClarifications = window.AriadneCandidateClarifications.mount(byId("candidate-clarification-list"), {
        onAnswer: (entry, answer) => {
          if (candidateConversationTurnActive) return { status: "BUSY", message: "请等当前对话完成后再回答，输入已保留。" };
          if (!byId("candidate-card-edit-form").classList.contains("hidden")) {
            return { status: "EDITING", message: "请先确认或取消左侧卡片编辑，再回答这个问题。输入已保留。" };
          }
          if (entry.source_document_id !== activeCandidateWorkingModel?.source_document_id) return { status: "STALE" };
          return submitCandidateWorkspaceConversation(window.AriadneCandidateClarifications.answerMessage(entry, answer), {
            focus: { type: "ITEM", item_id: entry.item_id }, clarification: entry,
          });
        },
      });
    }
    ProductShell.bindImportShell(document);
    candidateSharedWorkspace();
    renderAwaitingCandidateReviews({ sourceIds: [] }).catch(showPersonalError);
    renderSavedCandidatePdfSources().catch(showPersonalError);
    window.addEventListener("message", (event) => {
      if (!isEmbeddedDetail || event.origin !== window.location.origin || event.source !== window.parent) return;
      if (event.data?.type === "job-radar-v1-workspace-back") requestCandidateWorkspaceExit("import");
      if (event.data?.type === "job-radar-v1-workspace-close") requestCandidateWorkspaceExit("profile");
    });
    byId("candidate-review-list").addEventListener("click", (event) => {
      const button = event.target.closest("[data-review-action]");
      if (!button) return;
      const card = button.closest("[data-proposal-id]");
      reviewCandidateProposal(card.dataset.proposalId, button.dataset.reviewAction, card).catch(showPersonalError);
    });
    const handleCandidateFiles = (files, options = {}) => {
      const selectionVersion = candidateSelectionVersion + 1;
      return acceptCandidateFiles(files, options).catch((error) => showPersonalError(error, selectionVersion));
    };
    byId("personal-import-types").addEventListener("click", (event) => {
      const button = event.target.closest("[data-import-type]");
      if (!button || selectedCandidateType === button.dataset.importType) return;
      selectedCandidateType = button.dataset.importType;
      if (!candidateFilesPending && selectedCandidateSources.length) candidateSelectionVersion += 1;
      byId("personal-import-types").querySelectorAll("button").forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
      // A type change does not change the file bytes or the capture method.
      selectedCandidateSources = selectedCandidateSources.map(source => ({ ...source,
        candidate_material_type: LocalCandidate.CANDIDATE_MATERIAL_TYPES[selectedCandidateType], candidate_material_type_source: "USER_SELECTED" }));
      if (selectedCandidateSources.length && candidateExecutionState === "READY") refreshCandidateImportGate();
    });
    byId("saved-candidate-source-select").addEventListener("change", event => {
      if (candidateProcessingInProgress) return;
      const version = candidateSelectionVersion + 1;
      selectSavedCandidatePdf(event.target.value).catch(error => showPersonalError(error, version));
    });
    byId("save-personal-source").addEventListener("click", () => runCandidateProcessing().catch(showPersonalError));
    const acceptCandidateFiles = async (files, { replace = false, captured_via: capturedVia = "FILE_PICKER" } = {}) => {
      const selectionVersion = ++candidateSelectionVersion;
      const gate = refreshCandidateImportGate();
      const modelReady = gate.authority.runtime.mode === "model" && gate.allowed;
      if (modelReady) CandidateModel.assertEligibleGate(gate);
      const selectedFiles = Array.from(files || []);
      closeCandidateWorkspaceLayer("import");
      setCompletedSourceSheet(false);
      byId("personal-page-message").textContent = "";
      byId("personal-page-message").classList.remove("error");
      const batchId = !replace && selectedCandidateSources[0]?.batch_id
        ? selectedCandidateSources[0].batch_id
        : `${modelReady ? "batch-candidate-model" : "batch-candidate-archive"}-${crypto.randomUUID()}`;
      const { prepared, rejected } = await prepareSelectedFiles(selectedFiles, async file =>
        ({ ...(await LocalCandidate.prepareSource(file, batchId, selectedCandidateType)), captured_via: capturedVia }));
      if (selectionVersion !== candidateSelectionVersion) return;
      if (!prepared.length) throw rejected[0];
      const unique = [...new Map(prepared.map((source) => [source.source_document_id, source])).values()];
      const database = await Truth.openDatabase();
      let records;
      try { records = await readCandidateImportState(database); }
      finally { database.close(); }
      if (selectionVersion !== candidateSelectionVersion) return;
      const incoming = unique.map((source) => ({ ...source, candidate_material_type: LocalCandidate.CANDIDATE_MATERIAL_TYPES[selectedCandidateType], import_state: modelSourceImportState(source.source_document_id, records) }));
      const previousCount = replace ? 0 : selectedCandidateSources.length;
      selectedCandidateSources = SourceInput.mergeSources(selectedCandidateSources, incoming, { replace });
      byId("saved-candidate-source-select").value = "";
      activeCandidateWorkingModel = null;
      candidateExecutionState = "READY";
      if (selectedCandidateSources[0]) showCandidateSource(selectedCandidateSources[0]);
      await renderAwaitingCandidateReviews({ reset: true, sourceIds: [] });
      if (selectionVersion !== candidateSelectionVersion) return;
      byId("personal-page-message").textContent = "已选择材料；保存原件后可随时回来继续。";
      refreshCandidateImportGate();
      if (rejected.length) throw rejected[0];
      return selectedCandidateSources.length - previousCount;
    };
    candidateSourceInputBinding = SourceInput.bind({
      dropzone: byId("personal-dropzone"), input: byId("personal-file-input"), onFiles: handleCandidateFiles,
      maximumFileBytes: LocalCandidate.MAX_DOCUMENT_BYTES,
      onPreparing(value) { candidateFilesPending = value; refreshCandidateImportGate(); },
      onStatus: (copy, error) => { byId("personal-page-message").textContent = copy; byId("personal-page-message").classList.toggle("error", error); },
      onAccepted: (count) => { byId("personal-page-message").textContent = `已从剪贴板添加 ${count} 张图片。`; },
    });
    byId("personal-source-preview-list").addEventListener("click", (event) => {
      const button = event.target.closest("[data-source-remove]");
      if (!button || candidateProcessingInProgress) return;
      candidateSourceInputBinding.invalidate();
      byId("saved-candidate-source-select").value = "";
      selectedCandidateSources.splice(Number(button.dataset.sourceRemove), 1);
      candidateExecutionState = "READY";
      activeCandidateWorkingModel = null;
      candidateSelectionVersion += 1;
      if (selectedCandidateSources.length) showCandidateSource(selectedCandidateSources[0]);
      else resetInvalidCandidateSelection();
    });
    byId("replace-personal-file").addEventListener("click", () => {
      if (candidateProcessingInProgress) {
        candidateBatchAbortController?.abort();
        setCandidateExtractionState("CANCELLING", refreshCandidateImportGate().authority.runtime.mode === "model" ? "正在取消本次模型分析" : "原件保存中");
        return;
      }
      candidateSourceInputBinding.openChooser({ replace: false });
    });
    byId("start-personal-processing").addEventListener("click", () => {
      const gate = refreshCandidateImportGate();
      const sourceId = selectedCandidateSources[0]?.source_document_id;
      const operation = candidateAnalysisReady(gate)
        ? candidateExecutionState === "COMPLETE" && activeCandidateWorkingModel?.source_document_id === sourceId
          ? renderCandidateWorkingWorkspace(sourceId, { workingModel: activeCandidateWorkingModel }) : openCandidateModelConsent()
        : runCandidateProcessing();
      Promise.resolve(operation).catch(showPersonalError);
    });
    byId("confirm-completed-source").addEventListener("click", () => {
      setCompletedSourceSheet(false);
      if (!completeEmbeddedImport("personal", "personal-guide")) window.location.assign("/personal-information.html");
    });
    byId("document-size-limit-dialog").addEventListener("cancel", (event) => event.preventDefault());
    byId("confirm-document-size-limit").addEventListener("click", () => {
      byId("document-size-limit-dialog").close();
      resetInvalidCandidateSelection();
    });
    byId("candidate-model-failure-dialog").addEventListener("cancel", (event) => event.preventDefault());
    byId("confirm-candidate-model-failure").addEventListener("click", () => {
      byId("candidate-model-failure-dialog").close();
      candidateExecutionState = "READY";
      byId("personal-processing").classList.add("hidden");
      refreshCandidateImportGate();
    });
    byId("cancel-candidate-model-consent").addEventListener("click", () => byId("candidate-model-consent-dialog").close());
    byId("confirm-candidate-model-consent").addEventListener("click", () => {
      try {
        const gate = CandidateModel.assertEligibleGate(refreshCandidateImportGate());
        if (candidateConsentSelectionVersion !== candidateSelectionVersion || candidateConsentRuntimeIdentity !== runtimeIdentity(gate.authority.runtime)) {
          throw new Error("candidate_model_consent_mismatch");
        }
        const confirmedAt = new Date().toISOString();
        byId("candidate-model-consent-dialog").close();
        runCandidateModelProcessing(gate, confirmedAt, candidateConsentId).catch(showPersonalError);
      } catch (error) {
        byId("candidate-model-consent-dialog").close();
        showPersonalError(error);
      }
    });
    byId("candidate-working-groups").addEventListener("click", (event) => {
      const card = event.target.closest("[data-working-item]");
      if (card) openCandidateWorkspaceCardDetail(card.dataset.workingItem).catch(showPersonalError);
    });
    byId("candidate-card-back").addEventListener("click", requestCandidateCardBack);
    byId("candidate-card-edit").addEventListener("click", enterCandidateWorkspaceEdit);
    byId("candidate-card-edit-form").addEventListener("input", (event) => {
      candidateWorkspaceEditDirty = true;
      if (event.target === byId("candidate-working-edit-title") && event.target.value.trim()) event.target.removeAttribute("aria-invalid");
    });
    byId("candidate-working-cancel-edit").addEventListener("click", cancelCandidateWorkspaceEdit);
    byId("candidate-card-edit-form").addEventListener("submit", (event) => {
      event.preventDefault();
      persistCandidateWorkspaceEdit().catch(showPersonalError);
    });
    byId("candidate-card-unsaved-dialog").addEventListener("cancel", (event) => { event.preventDefault(); byId("candidate-card-unsaved-dialog").close(); });
    byId("candidate-card-unsaved-save").addEventListener("click", () => {
      persistCandidateWorkspaceEdit().then((saved) => { if (saved) byId("candidate-card-unsaved-dialog").close(); }).catch(showPersonalError);
    });
    byId("candidate-card-unsaved-discard").addEventListener("click", () => {
      byId("candidate-card-unsaved-dialog").close();
      cancelCandidateWorkspaceEdit();
    });
    byId("candidate-card-title-required-dialog").addEventListener("cancel", (event) => event.preventDefault());
    byId("candidate-card-title-required-confirm").addEventListener("click", () => {
      byId("candidate-card-title-required-dialog").close();
      byId("candidate-working-edit-title").focus();
    });
    byId("candidate-workspace-composer").addEventListener("submit", (event) => {
      event.preventDefault();
      const input = byId("candidate-workspace-message");
      const content = input.value.trim();
      if (!content || candidateConversationTurnActive) return;
      ConversationUI.takeDraft(input);
      submitCandidateWorkspaceConversation(content).catch(showPersonalError);
    });
    byId("candidate-workspace-save").addEventListener("click", () => saveCandidateWorkspaceToProfile().catch(showPersonalError));
    byId("candidate-workspace-continue-editing").addEventListener("click", () => byId("candidate-workspace-close-dialog").close());
    byId("candidate-workspace-discard-close").addEventListener("click", () => {
      byId("candidate-workspace-close-dialog").close();
      closeCandidateWorkspaceLayer(candidateWorkspaceExitIntent || "import");
    });
    byId("candidate-workspace-save-draft-close").addEventListener("click", () => {
      persistCandidateWorkspaceEdit().then((saved) => {
        if (!saved) return;
        byId("candidate-workspace-close-dialog").close();
        closeCandidateWorkspaceLayer(candidateWorkspaceExitIntent || "import");
      }).catch(showPersonalError);
    });
    byId("candidate-workspace-close-dialog").addEventListener("cancel", (event) => {
      event.preventDefault();
      byId("candidate-workspace-close-dialog").close();
    });
    byId("candidate-ai-workspace").addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        requestCandidateWorkspaceExit("import");
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = [...byId("candidate-ai-workspace").querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex="0"]')].filter((element) => !element.closest(".hidden"));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    refreshCandidateImportGate();
  }

  function showPersonalError(error, selectionVersion = candidateSelectionVersion) {
    if (selectionVersion !== candidateSelectionVersion) return;
    candidateProcessingInProgress = false;
    if (candidateExecutionState === "PROCESSING") candidateExecutionState = "COMPLETE";
    if (String(error?.code || error?.message || error || "") === "document_size_limit_exceeded") {
      byId("personal-page-message").textContent = "";
      byId("personal-page-message").classList.remove("error");
      byId("personal-processing")?.classList.add("hidden");
      refreshCandidateImportGate();
      const dialog = byId("document-size-limit-dialog");
      if (!dialog.open) dialog.showModal();
      return;
    }
    if (error?.candidateModelExecution === true) {
      byId("personal-page-message").textContent = "";
      byId("personal-page-message").classList.remove("error");
      byId("personal-processing")?.classList.add("hidden");
      candidateExecutionState = "READY";
      refreshCandidateImportGate();
      const dialog = byId("candidate-model-failure-dialog");
      byId("candidate-model-failure-copy").textContent = personalErrorCopy(error);
      if (!dialog.open) dialog.showModal();
      return;
    }
    ProductShell.setFeedback(byId("personal-page-message"), { state: "FAILURE", copy: `无法整理材料：${personalErrorCopy(error)}` });
    refreshCandidateImportGate();
    byId("personal-processing")?.classList.add("hidden");
  }

  function renderCandidate(item) {
    activeCandidate = item;
    byId("candidate-type").textContent = candidateTypeLabel(item);
    const reviewState = byId("candidate-review-state");
    const canonical = item.data_class === "CANONICAL_CONFIRMED";
    reviewState.classList.toggle("hidden", canonical);
    reviewState.textContent = canonical ? "" : "待审核 · 演示";
    byId("candidate-title").textContent = item.title;
    byId("candidate-subtitle").textContent = item.subtitle || "";
    byId("candidate-time").textContent = item.time || "";
    byId("candidate-summary").textContent = item.summary;
    byId("candidate-facts").innerHTML = item.facts.map((fact, index) => `<div><span>${String(index + 1).padStart(2, "0")}</span><p><b>${escapeHtml(candidateFactLabel(fact.label))}</b>${escapeHtml(fact.value)}</p></div>`).join("");
    byId("candidate-ownership").textContent = item.ownership || "未记录";
  }

  function candidateDetailChangeProjection(confirmedItem, workingItem) {
    if (!confirmedItem || !workingItem || confirmedItem.item_id !== workingItem.item_id) return null;
    const changes = [];
    const add = (label, before, after) => {
      const previous = String(before ?? "").trim();
      const next = String(after ?? "").trim();
      if (previous !== next) changes.push({ label, before: previous || "未填写", after: next || "未填写" });
    };
    [["标题", "title"], ["分类标签", "category"], ["组织 / 副标题", "subtitle"], ["日期", "time"], ["摘要", "summary"], ["责任边界", "ownership"]]
      .forEach(([label, field]) => add(label, confirmedItem[field], workingItem[field]));
    const confirmedFacts = new Map((confirmedItem.facts || []).map((fact) => [fact.fact_id, fact]));
    const workingFacts = new Map((workingItem.facts || []).map((fact) => [fact.fact_id, fact]));
    new Set([...confirmedFacts.keys(), ...workingFacts.keys()]).forEach((factId) => {
      const before = confirmedFacts.get(factId);
      const after = workingFacts.get(factId);
      add(candidateFactLabel(after?.label || before?.label), before?.value, after?.value);
    });
    if (!changes.length) return null;
    return Object.freeze({
      before: changes.map((change) => `${change.label}：${change.before}`).join("；"),
      after: changes.map((change) => `${change.label}：${change.after}`).join("；"),
    });
  }

  function showCandidateDetailWorkingProposal(confirmedItem, workingItem, reason = "") {
    const projection = candidateDetailChangeProjection(confirmedItem, workingItem);
    const panel = byId("candidate-patch-proposal");
    panel.classList.toggle("hidden", !projection);
    if (!projection) return false;
    byId("candidate-patch-before").textContent = projection.before;
    byId("candidate-patch-after").textContent = projection.after;
    byId("candidate-patch-reason").textContent = reason || "这是非权威 Working 修改；确认保存前，个人资料中的已确认版本保持不变。";
    panel.scrollIntoView({ behavior: "smooth", block: "center" });
    return true;
  }

  async function initCandidateDetail() {
    const contextId = new URLSearchParams(window.location.search).get("context");
    const itemId = new URLSearchParams(window.location.search).get("item") || Demo.CANDIDATE_FIXTURES[0].item_id;
    let canonicalRevision = null;
    let candidate = null;
    if (contextId && Truth && LocalCandidateReview) {
      const database = await Truth.openDatabase();
      let current;
      try { current = await CandidateCards.readConfirmed(database, contextId); } finally { database.close(); }
      const { revisions: revisionRecords, lifecycle: lifecycleRecords } = current;
      canonicalRevision = LocalCandidateReview.latestRevision(revisionRecords, contextId);
      const item = canonicalRevision?.payload?.items?.find((candidateItem) => candidateItem.item_id === itemId);
      if (!item) throw new Error("candidate_item_not_found");
      if (LocalCandidateReview.removedItemKeys(lifecycleRecords).has(LocalCandidateReview.candidateItemKey(contextId, itemId))) throw new Error("candidate_item_removed");
      candidate = { ...item, data_class: "CANONICAL_CONFIRMED", context_id: contextId, source_refs: item.grounding_refs || [] };
    } else {
      const storedCandidate = await Demo.get(Demo.DEMO_STORES.candidates, itemId);
      const storedRecords = await localizedCandidateRecords(storedCandidate ? [storedCandidate] : []);
      const stored = storedRecords[0] || null;
      const fallback = Demo.CANDIDATE_FIXTURES.find((item) => item.item_id === itemId);
      if (!stored && !fallback) throw new Error("candidate_item_not_found");
      candidate = stored || Demo.clone(fallback);
    }
    renderCandidate(candidate);
    if (canonicalRevision) window.AriadneJobEvidenceUI.candidate(contextId, itemId);
    const removal = canonicalRevision ? createCardRemovalConfirmation(removePersonalLibraryCard, () => {
      if (!completeEmbeddedImport("personal", `candidate:${itemId}`)) returnToCardLibrary("/personal-information.html", "personal-guide");
    }) : null;
    const requestRemoval = () => removal?.open({ ...activeCandidate, revision_id: canonicalRevision.revision_id }, byId("candidate-conversation-input"));
    window.AriadneCardFiles?.mountSources(byId("candidate-source"), window.AriadneFileLibrary.sourceIds({ ...candidate, provenance: canonicalRevision?.provenance }));
    ConversationUI.renderMessages(byId("candidate-conversation-messages"), [], { empty_text: "" });
    const sourceIdFor = (record, revision) => {
      const allowed = new Set(revision?.provenance?.source_document_ids || []);
      const grounded = (record.source_refs || record.grounding_refs || []).map((ref) => ref.source_document_id).find((sourceId) => sourceId && (!allowed.size || allowed.has(sourceId)));
      return revision?.provenance?.source_document_ids?.[0] || grounded || null;
    };
    const conversationAllowed = setDetailRuntimeMode(candidate, "candidate-ai-pane", "open-direct-edit", "candidate-ai-runtime", "candidate_conversation");
    const candidateDetailSourceId = sourceIdFor(candidate, canonicalRevision);
    if (canonicalRevision && candidateDetailSourceId) {
      const database = await Truth.openDatabase();
      try {
        const card = await CandidateCards.read(database, canonicalRevision, itemId, candidateDetailSourceId);
        activeCandidateWorkingModel = card.working_model;
        showCandidateDetailWorkingProposal(activeCandidate, card.working_item || card.item);
      } finally { database.close(); }
    }
    const candidateConversationBinding = ProductShell.bindConversation({
      messages: byId("candidate-conversation-messages"),
      form: byId("candidate-conversation-form"),
      status: byId("candidate-conversation-status"),
    });
    ProductShell.bindConversationAdapter(candidateConversationBinding, {
      domain: "candidate",
      operation: "candidate_conversation",
      isAvailable: () => {
        const gate = currentOperationGate("candidate_conversation");
        return gate.authority.runtime.mode === "model" && gate.allowed && Boolean(candidateDetailSourceId && canonicalRevision);
      },
      resolveTarget: () => candidateDetailSourceId && canonicalRevision ? Object.freeze({ sourceId: candidateDetailSourceId, itemId }) : null,
      submit: ({ content, target }) => submitCandidateDetailConversation({ sourceId: target.sourceId, itemId: target.itemId, canonicalRevision, content, onRemoval: requestRemoval }),
    });
    if (conversationAllowed) {
      const form = byId("candidate-conversation-form");
      if (candidateDetailSourceId && canonicalRevision) {
        const database = await Truth.openDatabase();
        try {
          activeCandidateConversationSession = await CandidateWorkspaceConversationRuntime.resolveSession(database, candidateDetailSourceId);
          window.AriadneRuntimeSelection?.bind("candidate-conversation-form", "candidate_conversation", activeCandidateConversationSession.conversation_id);
          const restored = await restoreCandidateDetailConversation(database, activeCandidateConversationSession.conversation_id);
          renderCandidateDetailConversation(restored.messages);
          const hasActiveTurn = restored.turns.some((turn) => CandidateConversationPersistence.ACTIVE_STATES.includes(turn.state));
          const interrupted = restored.turns.at(-1)?.failure_code === "INTERRUPTED_TURN_EXPIRED";
          setCandidateDetailConversationExecutionState(hasActiveTurn ? "正在理解…" : interrupted ? "上次对话已中断，请重新发送。" : "", hasActiveTurn);
        } catch (error) {
          form.dataset.conversationUnavailable = "true";
          byId("candidate-detail-message").textContent = "当前材料的对话上下文尚不可用；不会改用本地结果。";
          byId("candidate-detail-message").classList.add("error");
          form.querySelector('button[type="submit"]').disabled = true;
        } finally { database.close(); }
      } else {
        form.dataset.conversationUnavailable = "true";
        byId("candidate-detail-message").textContent = "演示材料不建立真实模型会话。";
        form.querySelector('button[type="submit"]').disabled = true;
      }
    }
    byId("accept-candidate-patch").addEventListener("click", async () => {
      if (!activeCandidateWorkingModel || !canonicalRevision) return;
      if (document.body.classList.contains("card-editing")) {
        byId("candidate-detail-message").textContent = "请先保存或取消正在编辑的内容，再确认这组建议。";
        return;
      }
      const button = byId("accept-candidate-patch");
      button.disabled = true;
      try {
        const database = await Truth.openDatabase();
        try {
          const workingItem = activeCandidateWorkingModel.payload.items.find(item => item.item_id === itemId);
          const originalItem = canonicalRevision.payload.items.find(item => item.item_id === itemId);
          if (!workingItem || !originalItem) throw new Error("candidate_item_not_found");
          const outcome = await CandidateCards.saveCard(database, { current_revision: canonicalRevision, item_id: itemId,
            item: { ...originalItem, ...workingItem, content_origin: "USER_CONFIRMED", review_status: "CONFIRMED" }, working_model: activeCandidateWorkingModel });
          activeCandidateWorkingModel = outcome.working_models.find(model => model.source_document_id === candidateDetailSourceId) || activeCandidateWorkingModel;
          canonicalRevision = outcome.revision;
          const confirmedItem = canonicalRevision.payload.items.find((item) => item.item_id === itemId);
          activeCandidate = { ...confirmedItem, data_class: "CANONICAL_CONFIRMED", context_id: canonicalRevision.context_id, source_refs: confirmedItem.grounding_refs || [] };
        } finally { database.close(); }
        renderCandidate(activeCandidate);
        if (canonicalRevision) window.AriadneJobEvidenceUI.refresh();
        byId("candidate-patch-proposal").classList.add("hidden");
        byId("candidate-detail-message").textContent = `Working 修改已由你确认并保存为第 ${canonicalRevision.version} 个确认版本；上一版本仍保留。`;
        byId("candidate-detail-message").classList.remove("error");
        if (window.parent !== window) window.parent.postMessage({ type: "job-radar-v1-detail-updated", library: "personal", sourceKey: `candidate:${itemId}` }, window.location.origin);
      } catch (error) {
        byId("candidate-detail-message").textContent = ["candidate_working_model_stale", "context_version_conflict"].includes(String(error?.code || error?.message))
          ? "内容已经变化，请刷新后重新查看再保存。"
          : `无法保存 Working 修改：${personalErrorCopy(error)}`;
        byId("candidate-detail-message").classList.add("error");
      } finally { button.disabled = false; }
    });
    byId("reject-candidate-patch").addEventListener("click", () => {
      byId("candidate-patch-proposal").classList.add("hidden");
      byId("candidate-detail-message").textContent = "已暂不保存这版 Working 修改；个人资料中的已确认版本没有变化。";
      byId("candidate-detail-message").classList.remove("error");
    });
    const editShell = ProductShell.createDetailEditController({
      trigger: byId("open-direct-edit"), form: byId("candidate-edit-form"), preview: byId("direct-edit-preview"), window,
      onStateChange: state => document.body.classList.toggle("card-editing", state !== "closed"),
      populate: () => {
        editSnapshot = { revision: canonicalRevision, working: activeCandidateWorkingModel, item: activeCandidate };
        byId("candidate-edit-title").value = activeCandidate.title || "";
        byId("candidate-edit-category").value = activeCandidate.category || "";
        byId("candidate-edit-subtitle").value = activeCandidate.subtitle || "";
        byId("candidate-edit-time").value = activeCandidate.time || "";
        byId("candidate-edit-summary").value = activeCandidate.summary || "";
        byId("candidate-edit-facts").value = activeCandidate.facts.map((fact) => fact.value).join("\n");
      },
    });
    const draft = await window.AriadneDetailEdit.bind({
      kind: "candidate", identity: [contextId, itemId], shell: editShell,
      base: () => window.AriadneCandidateState.canonical([
        canonicalRevision?.payload.items.find(item => item.item_id === itemId) || activeCandidate,
        activeCandidateWorkingModel?.payload.items.find(item => item.item_id === itemId) || null,
      ]),
    });
    const deletePopover = createDeletePopover("candidate-delete-popover");
    window.addEventListener("message", (event) => {
      if (event.origin === window.location.origin && event.data?.type === "job-radar-v1-open-detail-edit") byId("open-direct-edit").click();
    });
    byId("open-candidate-delete").addEventListener("click", (event) => canonicalRevision ? requestRemoval() : deletePopover.open(event.currentTarget));
    document.querySelectorAll("[data-candidate-delete-scope]").forEach((button) => button.addEventListener("click", async () => {
      const scope = button.dataset.candidateDeleteScope;
      const scopeButtons = [...document.querySelectorAll("[data-candidate-delete-scope]")];
      scopeButtons.forEach((control) => { control.disabled = true; });
      const sourceId = sourceIdFor(activeCandidate, canonicalRevision);
      try {
        if (scope === "source" && canonicalRevision && String(sourceId || "").startsWith("source-candidate-")) {
          const response = await (globalThis.AriadneTransport || globalThis).fetch("/api/candidate-model-operation-state/delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ source_document_id: sourceId }),
          });
          if (!response.ok) throw new Error("candidate_model_operation_state_delete_failed");
        }
        if (canonicalRevision) {
          const database = await Truth.openDatabase();
          try {
            if (scope === "source") await LocalCandidateReview.persistSourceHardDelete(database, sourceId);
            else await LocalCandidateReview.persistRemoval(database, canonicalRevision, itemId);
          } finally { database.close(); }
        } else if (scope === "source") {
          await LocalCandidateReview.hardDeleteLegacySource(Demo, Demo.DEMO_STORES.candidates, sourceId);
        } else {
          await LocalCandidateReview.removeLegacyContext(Demo, Demo.DEMO_STORES.candidates, itemId);
        }
        const message = scope === "source" ? "已移除此文件导入的所有内容；现在可以重新导入同一文件。" : "已从个人资料中移除这张卡片；原始文件与提取记录仍然保留。";
        deletePopover.close();
        byId("candidate-detail-message").textContent = message;
        byId("candidate-detail-message").classList.remove("error");
        if (!completeEmbeddedImport("personal", `candidate:${itemId}`)) returnToCardLibrary("/personal-information.html", "personal-guide");
      } catch (error) {
        scopeButtons.forEach((control) => { control.disabled = false; });
        byId("candidate-detail-message").textContent = `无法删除：${personalErrorCopy(error)}`;
        byId("candidate-detail-message").classList.add("error");
      }
    }));
    byId("candidate-edit-form").addEventListener("submit", event => {
      event.preventDefault();
      byId("preview-direct-edit").click();
    });
    byId("preview-direct-edit").addEventListener("click", () => {
      if (!editSnapshot || editShell.current() !== "edit") return;
      const value = field => byId(`candidate-edit-${field}`).value.trim();
      pendingDirectEdit = {
        title: value("title"), category: value("category") || null, subtitle: value("subtitle") || null,
        time: value("time") || null, summary: value("summary") || null,
        facts: CardEdits.facts(editSnapshot.item.facts, value("facts")),
      };
      if (!pendingDirectEdit.title) { byId("candidate-edit-title").focus(); return; }
      const rows = window.AriadneDetailEdit.changes("candidate", editSnapshot.item, pendingDirectEdit);
      window.AriadneDetailEdit.compare(editShell.previewPanel, rows);
      if (!rows.length) pendingDirectEdit = null;
      editShell.showPreview();
    });
    byId("confirm-direct-edit").addEventListener("click", async () => {
      if (!pendingDirectEdit || editShell.previewPanel.classList.contains("hidden")) return;
      const button = byId("confirm-direct-edit");
      button.disabled = true;
      editShell.back.disabled = editShell.trigger.disabled = true;
      try {
        draft.assertCurrent();
        if (canonicalRevision) {
          if (editSnapshot.revision !== canonicalRevision) throw new Error("context_version_conflict");
          const currentWorkingModel = editSnapshot.working;
          const originalItem = canonicalRevision.payload.items.find((item) => item.item_id === itemId);
          const editedItem = { ...originalItem, ...pendingDirectEdit, content_origin: "USER_CONFIRMED", review_status: "CONFIRMED" };
          const database = await Truth.openDatabase();
          try {
            const outcome = await CandidateCards.saveCard(database, { current_revision: canonicalRevision, item_id: itemId,
              item: editedItem, working_model: currentWorkingModel });
            activeCandidateWorkingModel = outcome.working_models.find(model => model.source_document_id === candidateDetailSourceId) || currentWorkingModel;
            canonicalRevision = outcome.revision;
            const confirmedItem = canonicalRevision.payload.items.find((item) => item.item_id === itemId);
            activeCandidate = { ...confirmedItem, data_class: "CANONICAL_CONFIRMED", context_id: contextId, source_refs: confirmedItem.grounding_refs || [] };
            byId("candidate-detail-message").textContent = `修改已保存为第 ${canonicalRevision.version} 个确认版本；上一版本仍保留。`;
          } finally { database.close(); }
        } else {
          activeCandidate = { ...activeCandidate, ...pendingDirectEdit, item_version: (Number(activeCandidate.item_version) || 1) + 1, updated_at: new Date().toISOString() };
          await Demo.put(Demo.DEMO_STORES.candidates, activeCandidate);
          byId("candidate-detail-message").textContent = "修改只保存到本地演示记录；未晋升为已确认候选信息。";
        }
        renderCandidate(activeCandidate);
        byId("candidate-patch-proposal").classList.add("hidden");
        editShell.complete();
        if (canonicalRevision) window.AriadneJobEvidenceUI.refresh();
        await draft.clear();
        pendingDirectEdit = null;
        editSnapshot = null;
        byId("candidate-detail-message").classList.remove("error");
        if (window.parent !== window) window.parent.postMessage({ type: "job-radar-v1-detail-updated", library: "personal", sourceKey: `candidate:${itemId}` }, window.location.origin);
      } catch (error) {
        byId("candidate-detail-message").textContent = `保存未完成：${personalErrorCopy(error)}`;
        byId("candidate-detail-message").classList.add("error");
      } finally {
        button.disabled = false;
        editShell.back.disabled = editShell.trigger.disabled = false;
      }
    });

  }

  return Object.freeze({ initialize: ({ personal: initPersonal, "personal-import": initPersonalImport, "candidate-detail": initCandidateDetail })[page], refresh: renderPersonalLibrary, runtimeChanged() {
      if (page === "personal-import") { refreshCandidateImportGate(); renderSavedCandidatePdfSources().catch(showPersonalError); }
      if (page === "candidate-detail" && activeCandidate) setDetailRuntimeMode(activeCandidate, "candidate-ai-pane", "open-direct-edit", "candidate-ai-runtime", "candidate_conversation");
  } });
} });
