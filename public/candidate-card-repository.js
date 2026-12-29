"use strict";

(function attach(root, factory) {
  const api = factory(root.AriadneTruthPersistence || (typeof module === "object" ? require("./truth-persistence-domain.js") : null),
    root.AriadneCandidateState || (typeof module === "object" ? require("./candidate-state-domain.js") : null),
    root.AriadneCurrentRecords || (typeof module === "object" ? require("./current-records-repository.js") : null));
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AriadneCandidateCards = api;
}(typeof globalThis !== "undefined" ? globalThis : this, function createCandidateCards(Truth, State, Records) {
  const id = prefix => `${prefix}-${globalThis.crypto.randomUUID()}`;
  const now = () => new Date().toISOString();
  const latestRevision = (revisions, contextId) => State.confirmedHeads(revisions).find(entry => entry.context_id === contextId) || null;
  const latestConfirmedRevisions = State.confirmedHeads;
  const candidateItemKey = State.itemKey, removedItemKeys = State.removedKeys;
  const getAll = Records.getAll;

  async function readConfirmed(database, contextId = null) {
    const scope = contextId ? { context_id: contextId } : {};
    const records = await Records.read(database, ["candidate_context_revisions", "candidate_context_lifecycle"], {
      candidate_context_revisions: scope, candidate_context_lifecycle: scope,
    });
    return { revisions: State.confirmedHeads(records.candidate_context_revisions), lifecycle: records.candidate_context_lifecycle,
      active: State.activeRevisions(records.candidate_context_revisions, records.candidate_context_lifecycle) };
  }

  function userEditOutcome(currentRevision, itemId, editedItem, reviewedAt = now(), proposalId = currentRevision.confirmed_from_proposal_id) {
    const current = Truth.validateContextRevision(currentRevision);
    if (current.context_type !== "CANDIDATE" || !String(editedItem?.title || "").trim()) throw new Error("candidate_user_edit_invalid");
    const itemIndex = (current.payload.items || []).findIndex((item) => item.item_id === itemId);
    if (itemIndex < 0) throw new Error("candidate_item_not_found");
    const payload = structuredClone(current.payload);
    payload.items[itemIndex] = structuredClone(editedItem);
    payload.user_edits = [...(payload.user_edits || []), { support_relation: "USER_CONFIRMED", edited_at: reviewedAt, paths: [`/items/${itemIndex}`] }];
    if (!proposalId) throw new Error("candidate_confirmed_working_lineage_missing");
    const review = Truth.validateReviewDecision({ contract_id: "ariadne-context-review-decision-v1", review_id: id("review-candidate-edit"), proposal_id: proposalId, decision: "EDIT_AND_CONFIRM", reviewed_at: reviewedAt, accepted_payload: payload, authority: Truth.AUTHORITY.review });
    const revision = Truth.validateContextRevision({ contract_id: "ariadne-context-revision-v1", context_type: "CANDIDATE", context_id: current.context_id,
      revision_id: `${current.context_id}-v${current.version + 1}-${id("revision").slice(-8)}`, version: current.version + 1,
      previous_revision_id: current.revision_id, confirmed_from_proposal_id: proposalId, review_decision_id: review.review_id,
      created_at: reviewedAt, provenance: structuredClone(current.provenance), payload, authority: Truth.AUTHORITY.revision });
    return Object.freeze({ review_decision: review, revision });
  }

  async function read(database, currentRevision, itemId, sourceId) {
    const names = ["candidate_working_models", "candidate_context_revisions", "candidate_context_lifecycle", "candidate_workspace_acceptances"];
    const records = await Records.read(database, names, {
      candidate_working_models: { source_document_id: sourceId },
      candidate_context_revisions: { context_id: currentRevision.context_id },
      candidate_context_lifecycle: { context_id: currentRevision.context_id },
      candidate_workspace_acceptances: { source_document_id: sourceId },
    });
    const revision = latestRevision(records.candidate_context_revisions, currentRevision.context_id);
    if (!revision || revision.revision_id !== currentRevision.revision_id && !State.sameCard(
      revision.payload.items.find(item => item.item_id === itemId), currentRevision.payload.items.find(item => item.item_id === itemId))) throw new Error("context_version_conflict");
    const state = State.project(records);
    if (state.removed.has(State.itemKey(revision.context_id, itemId))) throw new Error("candidate_item_already_removed");
    const item = revision.payload.items.find(entry => entry.item_id === itemId);
    if (!item) throw new Error("candidate_item_not_found");
    if (!revision.provenance.source_document_ids.includes(sourceId)) throw new Error("candidate_confirmed_working_source_mismatch");
    const acceptance = records.candidate_workspace_acceptances.find(entry => entry.acceptance_id === revision.workspace_acceptance_id
      && entry.confirmed_revision_id === revision.revision_id && entry.source_document_id === sourceId);
    return { revision, item, accepted_proposal_ids: acceptance ? Truth.validateCandidateWorkspaceAcceptance(acceptance).proposal_ids : null,
      working_model: state.workingHeads.find(model => model.source_document_id === sourceId) || null,
      working_item: state.pending.find(entry => entry.model.source_document_id === sourceId && entry.item.item_id === itemId)?.item || null };
  }

  async function prepareConversation(database, currentRevision, itemId, sourceId) {
    const card = await read(database, currentRevision, itemId, sourceId);
    if (card.working_item) return card.working_model;
    const mirror = card.working_model?.payload.items.find(item => item.item_id === itemId);
    if (State.sameContent(mirror, card.item) && State.same(mirror.grounding_refs || [], card.item.grounding_refs || [])) return card.working_model;
    const model = await Truth.synchronizeCandidateWorkingModel(card.working_model, card.revision, [itemId], sourceId, now(), true, card.accepted_proposal_ids);
    if (model.working_model_id !== card.working_model?.working_model_id)
      await Truth.persistCandidateWorkingModel(database, model, { current_revision: card.revision, item_id: itemId });
    return model;
  }

  // Compatibility adapter for callers that only need the durable source head.
  async function readCard(database, currentRevision, itemId, sourceId) {
    return (await read(database, currentRevision, itemId, sourceId)).working_model;
  }

  async function saveCard(database, { current_revision: observed, item_id: itemId, item, proposal = null, working_model, reviewed_at = now() }) {
    Truth.validateContextRevision(observed);
    if (item?.item_id !== itemId) throw new Error("candidate_item_identity_mismatch");
    const card = await read(database, observed, itemId, observed.provenance.source_document_ids[0]);
    const current = card.revision, expectedModel = card.working_model;
    // null means the editor observed no Working model. A draft created in
    // another tab after that observation still needs an explicit review.
    if (working_model === null && card.working_item) throw new Error("candidate_working_model_stale");
    if (working_model && working_model.working_model_id !== expectedModel?.working_model_id) {
      const before = working_model.payload.items.find(item => item.item_id === itemId);
      const after = expectedModel?.payload.items.find(item => item.item_id === itemId);
      if (working_model.source_document_id !== expectedModel?.source_document_id
        || !(State.sameCard(before, after) || !before && !card.working_item)) throw new Error("candidate_working_model_stale");
    }
    const proposalIds = current.confirmed_from_proposal_id ? [current.confirmed_from_proposal_id] : expectedModel?.proposal_ids || card.accepted_proposal_ids || [];
    const proposals = proposal ? [] : database.batchGet
      ? await database.batchGet("context_proposals", proposalIds) : await getAll(database, "context_proposals");
    const byId = new Map(proposals.filter(Boolean).map(entry => [entry.proposal_id, entry]));
    const lineage = proposal?.proposal_id || current.confirmed_from_proposal_id
      || proposalIds.find(proposalId => byId.get(proposalId)?.payload.items?.some(entry => entry.item_id === itemId));
    const original = proposal || byId.get(lineage);
    if (!original || !original.source_document_ids.some(sourceId => current.provenance.source_document_ids.includes(sourceId))) throw new Error("candidate_confirmed_working_lineage_missing");
    const reviewed = userEditOutcome(current, itemId, item, reviewed_at, lineage);
    const revision = proposal ? Truth.validateContextRevision({ ...reviewed.revision, provenance: {
      source_document_ids: original.source_document_ids, processing_run_id: original.processing_run_id, runtime_snapshot_id: original.runtime_snapshot_id,
    } }) : reviewed.revision;
    const outcome = { ...reviewed, revision, proposal: { ...original, status: "ACCEPTED" } };
    return Truth.persistReviewOutcome(database, outcome, { existing_review: !proposal, item_ids: [itemId],
      expected_working_model: expectedModel || { source_document_id: current.provenance.source_document_ids[0], working_model_id: null } });
  }

  function persistUserEdit(database, currentRevision, itemId, editedItem, { working_model } = {}) {
    return saveCard(database, { current_revision: currentRevision, item_id: itemId, item: editedItem, working_model });
  }

  function removalRecord(currentRevision, itemId, removedAt = now()) {
    const current = Truth.validateContextRevision(currentRevision);
    if (current.context_type !== "CANDIDATE") throw new Error("candidate_context_removal_type_invalid");
    if (!(current.payload.items || []).some((item) => item.item_id === itemId)) throw new Error("candidate_item_not_found");
    return Truth.validateCandidateContextLifecycle({
      contract_id: "ariadne-candidate-context-lifecycle-v1",
      lifecycle_id: id("candidate-context-removal"),
      context_id: current.context_id,
      item_id: itemId,
      state: "REMOVED",
      removed_from_revision_id: current.revision_id,
      removed_at: removedAt,
      reason: "USER_REMOVED",
      authority: Truth.AUTHORITY.lifecycle,
    });
  }

  async function removeCard(database, { current_revision = null, working_model = null, item_id: itemId }) {
    const records = await Records.read(database, ["candidate_context_revisions", "candidate_working_models"]);
    const revisions = records.candidate_context_revisions, models = records.candidate_working_models;
    const current = current_revision ? latestRevision(revisions, current_revision.context_id)
      : latestConfirmedRevisions(revisions).find(revision => revision.provenance.source_document_ids.includes(working_model?.source_document_id) && revision.payload.items.some(item => item.item_id === itemId));
    if (current_revision && !State.sameCard(current?.payload.items.find(item => item.item_id === itemId),
      current_revision.payload.items.find(item => item.item_id === itemId))) throw new Error("context_version_conflict");
    const removal = current ? removalRecord(current, itemId) : null;
    const sourceIds = new Set(current?.provenance.source_document_ids || [working_model?.source_document_id]);
    const modelsForCard = entries => State.latestBy(entries, entry => entry.source_document_id)
      .filter(model => sourceIds.has(model.source_document_id) && model.payload.items.some(item => item.item_id === itemId));
    const relevant = modelsForCard(models);
    if (!removal && !relevant.length) throw new Error("candidate_item_not_found");
    const replacements = await Promise.all(relevant.map(model => Truth.nextCandidateWorkingModel(model,
      { ...structuredClone(model.payload), items: model.payload.items.filter(item => item.item_id !== itemId) }, {
        source_document_id: model.source_document_id, processing_run_id: model.processing_run_id,
        runtime_snapshot_id: model.runtime_snapshot_id, proposal_ids: model.proposal_ids,
      }, now())));
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(["candidate_context_revisions", "candidate_context_lifecycle", "candidate_working_models"], "readwrite");
      let contractError = null, pending = 3;
      const records = {};
      const abortWith = error => { if (!contractError) { contractError = error; transaction.abort(); } };
      for (const store of ["candidate_context_revisions", "candidate_context_lifecycle", "candidate_working_models"]) {
        const request = transaction.objectStore(store).getAll();
        request.onsuccess = () => {
          records[store] = request.result || [];
          if (--pending || contractError) return;
          const latest = current && latestRevision(records.candidate_context_revisions, current.context_id);
          if (current && latest?.revision_id !== current.revision_id) return abortWith(new Error("context_version_conflict"));
          if (removal && removedItemKeys(records.candidate_context_lifecycle).has(candidateItemKey(current.context_id, itemId))) return abortWith(new Error("candidate_item_already_removed"));
          // Compare both membership and versions. A concurrent first draft
          // can appear on a source where there was no Working record at all.
          const heads = new Map(modelsForCard(records.candidate_working_models).map(model => [model.source_document_id, model]));
          if (heads.size !== relevant.length || relevant.some(model => heads.get(model.source_document_id)?.working_model_id !== model.working_model_id)) {
            return abortWith(new Error("candidate_working_model_stale"));
          }
          if (working_model) {
            const head = heads.get(working_model.source_document_id);
            if (!State.sameCard(head?.payload.items.find(item => item.item_id === itemId), working_model.payload.items.find(item => item.item_id === itemId))) return abortWith(new Error("candidate_working_model_stale"));
          }
          // A newly confirmed card must not be removed as an unconfirmed draft.
          if (!current && latestConfirmedRevisions(records.candidate_context_revisions).some(revision => revision.provenance.source_document_ids.includes(working_model?.source_document_id) && revision.payload.items.some(item => item.item_id === itemId))) return abortWith(new Error("context_version_conflict"));
          replacements.forEach(model => transaction.objectStore("candidate_working_models").add(structuredClone(model)));
          if (removal) transaction.objectStore("candidate_context_lifecycle").add(structuredClone(removal));
        };
        request.onerror = () => abortWith(request.error || new Error("candidate_card_removal_read_failed"));
      }
      transaction.oncomplete = () => resolve({ removal, working_models: replacements });
      transaction.onerror = () => reject(contractError || transaction.error || new Error("candidate_context_removal_failed"));
      transaction.onabort = () => reject(contractError || transaction.error || new Error("candidate_context_removal_aborted"));
    });
  }

  async function persistRemoval(database, currentRevision, itemId) {
    return (await removeCard(database, { current_revision: currentRevision, item_id: itemId })).removal;
  }

  return Object.freeze({ getAll, latestRevision, latestConfirmedRevisions, candidateItemKey, removedItemKeys,
    activeConfirmedRevisions: State.activeRevisions, userEditOutcome, readConfirmed, read, readCard, prepareConversation,
    saveCard, persistUserEdit, removalRecord, removeCard, persistRemoval });
}));
