"use strict";

(function attachLocalCandidateReview(root, factory) {
  const truth = root.AriadneTruthPersistence || (typeof module === "object" && module.exports ? require("./truth-persistence-domain.js") : null);
  const lifecycle = root.AriadneLocalContextLifecycle || (typeof module === "object" && module.exports ? require("./local-context-lifecycle-domain.js") : null);
  const rawSource = root.AriadneRawSourceStorage || (typeof module === "object" && module.exports ? require("./raw-source-storage-domain.js") : null);
  const cards = root.AriadneCandidateCards || (typeof module === "object" && module.exports ? require("./candidate-card-repository.js") : null);
  const api = factory(truth, lifecycle, rawSource, cards);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AriadneLocalCandidateReview = api;
}(typeof globalThis !== "undefined" ? globalThis : this, function createLocalCandidateReview(Truth, Lifecycle, RawSource, Cards) {
  if (!Truth || !Lifecycle || !RawSource) throw new Error("candidate_review_dependencies_required");
  const id = (prefix) => `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
  const now = () => new Date().toISOString();

  const getAll = Cards.getAll;
  const safeIdPart = (value) => String(value || "item").replace(/[^a-z0-9_-]+/gi, "-").replace(/^-|-$/g, "");
  function contextIdFor(proposal) {
    const itemId = proposal?.payload?.items?.[0]?.item_id;
    return `candidate-context-${safeIdPart(proposal.source_document_ids[0])}-${safeIdPart(itemId)}`;
  }
  const { latestRevision, latestConfirmedRevisions, candidateItemKey, removedItemKeys, activeConfirmedRevisions,
    userEditOutcome, readCard, saveCard, persistUserEdit, removalRecord, removeCard, persistRemoval } = Cards;
  function splitPendingProposal(proposal) {
    const items = proposal?.payload?.items || [];
    if (proposal?.status !== "AWAITING_REVIEW" || items.length <= 1) return [proposal];
    return items.map((item, index) => Truth.validateProposal({
      ...structuredClone(proposal),
      proposal_id: `${proposal.proposal_id}-item-${index + 1}-${safeIdPart(item.item_id)}`,
      payload: { ...structuredClone(proposal.payload), items: [structuredClone(item)], manual_review_required: item.confidence === "low" || Boolean(item.warnings?.length), unstructured_evidence_reason: null },
      grounding_refs: structuredClone(item.grounding_refs || proposal.grounding_refs),
      warnings: [...new Set([...(proposal.warnings || []), ...(item.warnings || [])])],
      uncertainties: structuredClone(item.uncertainties || []),
    }));
  }
  function ensureItemProposalQueue(database, proposals) {
    const targets = (proposals || []).filter(proposal =>
      proposal.proposal_type === "CANDIDATE_CONTEXT" && proposal.payload?.contract_id === "ariadne-local-candidate-proposal-payload-v1"
      && proposal.status === "AWAITING_REVIEW" && proposal.payload.items?.length > 1);
    if (!targets.length) return Promise.resolve(proposals || []);
    const replacements = targets.flatMap(splitPendingProposal);
    const targetIds = new Set(targets.map((proposal) => proposal.proposal_id));
    return new Promise((resolve, reject) => {
      const transaction = database.transaction("context_proposals", "readwrite");
      const store = transaction.objectStore("context_proposals");
      targets.forEach((proposal) => store.put(structuredClone({ ...proposal, status: "SUPERSEDED" })));
      replacements.forEach((proposal) => store.put(structuredClone(proposal)));
      transaction.oncomplete = () => resolve([...(proposals || []).filter((proposal) => !targetIds.has(proposal.proposal_id)), ...replacements]);
      transaction.onerror = () => reject(transaction.error || new Error("candidate_review_queue_migration_failed"));
      transaction.onabort = () => reject(transaction.error || new Error("candidate_review_queue_migration_aborted"));
    });
  }
  function reviewDecision(proposal, decision, acceptedPayload, reviewedAt = now()) {
    if (decision === "CONFIRM" && !proposal.payload.items?.length) throw new Error("empty_manual_proposal_confirm_forbidden");
    return Truth.validateReviewDecision({ contract_id: "ariadne-context-review-decision-v1", review_id: id("review-candidate"), proposal_id: proposal.proposal_id, decision, reviewed_at: reviewedAt, accepted_payload: decision === "REJECT" ? null : acceptedPayload, authority: Truth.AUTHORITY.review });
  }
  function editedPayload(proposal, items) {
    if (!Array.isArray(items) || !items.length || items.some((item) => !String(item.title || "").trim())) throw new Error("edited_candidate_items_required");
    return { ...structuredClone(proposal.payload), items: structuredClone(items), manual_review_required: false, unstructured_evidence_reason: null, user_edits: [{ support_relation: "USER_CONFIRMED", edited_at: now(), paths: items.flatMap((_, index) => [`/items/${index}`]) }] };
  }
  function outcomeFor({ proposal, decision, acceptedPayload, currentRevision }) {
    const review = reviewDecision(proposal, decision, acceptedPayload);
    if (decision === "REJECT") return Truth.applyReviewDecision({ proposal, review_decision: review });
    const contextId = contextIdFor(proposal);
    return Truth.applyReviewDecision({ proposal, review_decision: review, current_revision: currentRevision, expected_version: currentRevision?.version || 0, context_id: contextId, revision_id: `${contextId}-v${(currentRevision?.version || 0) + 1}-${id("revision").slice(-8)}` });
  }
  async function persistDecision(database, proposal, decision, acceptedPayload) {
    const revisions = await getAll(database, "candidate_context_revisions");
    const currentRevision = latestRevision(revisions, contextIdFor(proposal));
    const outcome = outcomeFor({ proposal, decision, acceptedPayload, currentRevision });
    return Truth.persistReviewOutcome(database, outcome);
  }

  function sourceImportState(sourceId, records) {
    const sourceExists = (records.source_documents || []).some((source) => source.source_document_id === sourceId);
    if (!sourceExists) return "NEW";
    const proposals = (records.context_proposals || []).filter((proposal) => proposal.proposal_type === "CANDIDATE_CONTEXT" && proposal.source_document_ids?.includes(sourceId));
    const activeFromSource = activeConfirmedRevisions(records.candidate_context_revisions || [], records.candidate_context_lifecycle || []).some((revision) => revision.provenance?.source_document_ids?.includes(sourceId));
    const runs = (records.processing_runs || []).filter((run) => run.source_document_id === sourceId).sort((a, b) => String(b.finished_at || b.started_at || "").localeCompare(String(a.finished_at || a.started_at || "")));
    const state = Lifecycle.deriveSourceState({
      sourceExists,
      hasPending: proposals.some((proposal) => proposal.status === "AWAITING_REVIEW"),
      hasActive: activeFromSource || proposals.some((proposal) => ["ACCEPTED", "REJECTED"].includes(proposal.status)),
      lastRunStatus: runs[0]?.status || null,
    });
    return state === "ACTIVE" && isFullyCompletedSource(sourceId, records) ? "COMPLETED" : state;
  }

  function isFullyCompletedSource(sourceId, records) {
    const source = (records.source_documents || []).find((record) => record.source_document_id === sourceId);
    if (!source?.local_reference) return false;
    const proposals = (records.context_proposals || []).filter((proposal) => proposal.proposal_type === "CANDIDATE_CONTEXT" && proposal.source_document_ids?.includes(sourceId));
    if (proposals.some((proposal) => proposal.status === "AWAITING_REVIEW")) return false;
    const hasConfirmedRevision = latestConfirmedRevisions(records.candidate_context_revisions || []).some((revision) => revision.provenance?.source_document_ids?.includes(sourceId));
    if (!hasConfirmedRevision) return false;
    const succeededOperations = new Set((records.processing_runs || []).filter((run) => run.source_document_id === sourceId && run.status === "SUCCEEDED").map((run) => run.operation_type));
    return succeededOperations.has("CANDIDATE_LOCAL_EXTRACTION") && succeededOperations.has("CANDIDATE_LOCAL_DETERMINISTIC_STRUCTURING");
  }

  function legacySourceIdFor(record) {
    return (record?.source_refs || []).map((ref) => ref.source_document_id).find(Boolean)
      || record?.imported_from?.source_document_id
      || null;
  }

  async function removeLegacyContext(storage, storeName, itemId) {
    const record = await storage.get(storeName, itemId);
    if (!record) throw new Error("candidate_item_not_found");
    await storage.remove(storeName, itemId);
    return record;
  }

  async function hardDeleteLegacySource(storage, storeName, sourceId, sourceStoreName = "source_documents") {
    if (!String(sourceId || "").trim()) throw new Error("candidate_source_identity_required");
    const records = await storage.getAll(storeName);
    const related = Lifecycle.recordsForSource(records, sourceId, legacySourceIdFor);
    if (!related.length) throw new Error("candidate_source_not_found");
    await Promise.all(related.map((record) => storage.remove(storeName, record.item_id)));
    await storage.remove(sourceStoreName, sourceId);
    return Object.freeze({ source_document_id: sourceId, removed_item_ids: related.map((record) => record.item_id) });
  }

  function sourceHardDeletePlan(records, sourceId) {
    if (!String(sourceId || "").trim()) throw new Error("candidate_source_identity_required");
    const sourceRecords = records.source_documents || [];
    const proposals = (records.context_proposals || []).filter((proposal) => proposal.source_document_ids?.includes(sourceId));
    const proposalIds = new Set(proposals.map((proposal) => proposal.proposal_id));
    const revisions = (records.candidate_context_revisions || []).filter((revision) => revision.provenance?.source_document_ids?.includes(sourceId));
    const revisionIds = new Set(revisions.map((revision) => revision.revision_id));
    const contextIds = new Set(revisions.map((revision) => revision.context_id));
    const conversationSessions = (records.conversation_sessions || []).filter((session) => session.source_document_id === sourceId);
    const conversationIds = new Set(conversationSessions.map((session) => session.conversation_id));
    return Object.freeze({
      source_documents: sourceRecords.filter((source) => source.source_document_id === sourceId || RawSource.isPayloadRecordFor(source, sourceId) || RawSource.isArchiveRecordFor(source, sourceId)).map((source) => source.source_document_id),
      extraction_artifacts: (records.extraction_artifacts || []).filter((artifact) => artifact.source_document_id === sourceId).map((artifact) => artifact.artifact_id),
      processing_runs: (records.processing_runs || []).filter((run) => run.source_document_id === sourceId).map((run) => run.run_id),
      context_proposals: proposals.map((proposal) => proposal.proposal_id),
      context_review_decisions: (records.context_review_decisions || []).filter((review) => proposalIds.has(review.proposal_id)).map((review) => review.review_id),
      candidate_working_models: (records.candidate_working_models || []).filter((model) => model.source_document_id === sourceId).map((model) => model.working_model_id),
      candidate_workspace_acceptances: (records.candidate_workspace_acceptances || []).filter((acceptance) => acceptance.source_document_id === sourceId).map((acceptance) => acceptance.acceptance_id),
      candidate_context_revisions: [...revisionIds],
      candidate_context_lifecycle: (records.candidate_context_lifecycle || []).filter((record) => contextIds.has(record.context_id) || revisionIds.has(record.removed_from_revision_id)).map((record) => record.lifecycle_id),
      conversation_sessions: conversationSessions.map((session) => session.conversation_id),
      conversation_messages: (records.conversation_messages || []).filter((message) => conversationIds.has(message.conversation_id)).map((message) => message.message_id),
      conversation_turn_executions: (records.conversation_turn_executions || []).filter((turn) => conversationIds.has(turn.conversation_id)).map((turn) => turn.execution_id),
      candidate_actions: (records.candidate_actions || []).filter((action) => conversationIds.has(action.conversation_id)).map((action) => action.action_id),
    });
  }

  function persistSourceHardDelete(database, sourceId) {
    const stores = ["source_documents", "extraction_artifacts", "processing_runs", "context_proposals", "context_review_decisions", "candidate_working_models", "candidate_workspace_acceptances", "candidate_context_revisions", "candidate_context_lifecycle", "conversation_sessions", "conversation_messages", "conversation_turn_executions", "candidate_actions"];
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(stores, "readwrite");
      const records = {};
      let pending = stores.length;
      let contractError = null;
      const abortWith = (error) => { if (contractError) return; contractError = error; transaction.abort(); };
      const deleteWhenReady = () => {
        pending -= 1;
        if (pending) return;
        const plan = sourceHardDeletePlan(records, sourceId);
        if (!plan.source_documents.length) return abortWith(new Error("candidate_source_not_found"));
        Object.entries(plan).forEach(([storeName, keys]) => keys.forEach((key) => transaction.objectStore(storeName).delete(key)));
        transaction.__candidateDeletePlan = plan;
      };
      stores.forEach((storeName) => {
        const request = transaction.objectStore(storeName).getAll();
        request.onsuccess = () => { records[storeName] = request.result || []; deleteWhenReady(); };
        request.onerror = () => abortWith(request.error || new Error("candidate_source_delete_read_failed"));
      });
      transaction.oncomplete = () => resolve(transaction.__candidateDeletePlan);
      transaction.onerror = () => reject(contractError || transaction.error || new Error("candidate_source_delete_failed"));
      transaction.onabort = () => reject(contractError || transaction.error || new Error("candidate_source_delete_aborted"));
    });
  }

  return Object.freeze({ getAll, contextIdFor, latestRevision, latestConfirmedRevisions, candidateItemKey, removedItemKeys, activeConfirmedRevisions, splitPendingProposal, ensureItemProposalQueue, reviewDecision, editedPayload, outcomeFor, persistDecision, userEditOutcome, readCard, prepareConversation: Cards.prepareConversation, saveCard, persistUserEdit, removalRecord, removeCard, persistRemoval, sourceImportState, isFullyCompletedSource, legacySourceIdFor, removeLegacyContext, hardDeleteLegacySource, sourceHardDeletePlan, persistSourceHardDelete });
}));
