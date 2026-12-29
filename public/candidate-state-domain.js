"use strict";

(function attach(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AriadneCandidateState = api;
}(typeof globalThis !== "undefined" ? globalThis : this, function createCandidateState() {
  // Pure current-state projection. Record versions are audit/concurrency tokens;
  // card content, identity and authority determine what the model may read.
  const canonical = value => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  const same = (left, right) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
  const itemKey = (contextId, itemId) => `${contextId}|${itemId}`;
  const sourceItemKey = (sourceId, itemId) => `${sourceId}|${itemId}`;

  function latestBy(records, keyFor, versionFor = entry => Number(entry.version || 0)) {
    const heads = new Map();
    for (const entry of records || []) {
      const key = keyFor(entry), prior = heads.get(key);
      if (key && (!prior || versionFor(entry) > versionFor(prior))) heads.set(key, entry);
    }
    return [...heads.values()];
  }
  function confirmedHeads(revisions) {
    return latestBy((revisions || []).filter(entry => entry?.context_type === "CANDIDATE"
      && entry?.authority === "AUTHORITATIVE_CONFIRMED_CONTEXT"), entry => entry.context_id);
  }
  function removedKeys(lifecycle) {
    return new Set((lifecycle || []).filter(entry => entry?.state === "REMOVED"
      && entry?.authority === "AUTHORITATIVE_USER_DECISION").map(entry => itemKey(entry.context_id, entry.item_id)));
  }
  function activeRevisions(revisions, lifecycle) {
    const removed = removedKeys(lifecycle);
    return confirmedHeads(revisions).map(revision => ({ ...revision, payload: { ...revision.payload,
      items: (revision.payload.items || []).filter(item => !removed.has(itemKey(revision.context_id, item.item_id))) } }))
      .filter(revision => revision.payload.items.length);
  }
  function sourceIds(revision, item) {
    return [...new Set([...(revision.provenance?.source_document_ids || []),
      ...(item.grounding_refs || []).map(ref => ref?.source_document_id).filter(Boolean)])];
  }
  function semanticItem(item) {
    const object = value => value && typeof value === "object" && !Array.isArray(value);
    return {
      item_type: item.item_type || item.entity_type || item.evidence_type || "OTHER",
      item_subtype: item.item_subtype || item.entity_type || null,
      category: item.category || null,
      title: item.title || item.data?.position || item.data?.name || item.data?.institution || item.claim || "未命名候选信息",
      subtitle: item.subtitle || item.data?.name || item.data?.organization || item.data?.studyType || null,
      time: item.time || item.data?.rawDate || item.data?.timeframe || null,
      summary: item.summary || item.description || item.claim || item.data?.summary || null,
      ownership: item.ownership || null,
      facts: (item.facts || []).filter(object).map(fact => ({ label: fact.label || "信息", value: fact.value || "" })).filter(fact => fact.value),
      uncertainties: (item.uncertainties || []).filter(object).map(entry => ({ question: entry.question || entry.code || "待确认", affects: entry.affects || null, status: entry.status || "OPEN" })),
    };
  }
  const sameContent = (left, right) => Boolean(left && right && same(semanticItem(left), semanticItem(right)));
  function sameCard(left, right) {
    if (!left || !right) return false;
    const content = item => Object.fromEntries(Object.entries(item).filter(([key]) => !["working_provenance", "content_origin", "review_status"].includes(key)));
    return same(content(left), content(right));
  }

  function project(input) {
    const revisions = input.candidate_context_revisions || [];
    const confirmed = activeRevisions(revisions, input.candidate_context_lifecycle);
    const removed = removedKeys(input.candidate_context_lifecycle), removedWorking = new Set(), bySourceItem = new Map();
    for (const revision of revisions) for (const item of revision.payload?.items || []) {
      if (removed.has(itemKey(revision.context_id, item.item_id)))
        for (const sourceId of sourceIds(revision, item)) removedWorking.add(sourceItemKey(sourceId, item.item_id));
    }
    for (const revision of confirmed) for (const item of revision.payload.items) {
      const entry = { revision, item };
      for (const sourceId of sourceIds(revision, item)) {
        const key = sourceItemKey(sourceId, item.item_id);
        if (!bySourceItem.has(key)) bySourceItem.set(key, []);
        bySourceItem.get(key).push(entry);
      }
    }
    const accepted = new Set((input.candidate_workspace_acceptances || []).map(entry => `${entry.working_model_id}|${entry.working_model_fingerprint}`));
    const workingHeads = latestBy(input.candidate_working_models || [], entry => entry.source_document_id);
    const pending = workingHeads.flatMap(model => {
      if (accepted.has(`${model.working_model_id}|${model.fingerprint}`)) return [];
      return (model.payload?.items || []).filter(item => {
        if (!item || typeof item !== "object" || removedWorking.has(sourceItemKey(model.source_document_id, item.item_id))) return false;
        const confirmations = bySourceItem.get(sourceItemKey(model.source_document_id, item.item_id)) || [];
        if (!confirmations.length) return true;
        // A mirror of a saved card is never a draft. Actual edits replace that
        // marker with their own provenance; sibling/source versions are irrelevant.
        return confirmations.some(confirmed => !sameContent(item, confirmed.item)
          && !(item.working_provenance?.confirmed_revision_id
            && item.working_provenance.context_id === confirmed.revision.context_id));
      }).map(item => ({ model, item }));
    });
    return { confirmed, workingHeads, pending, removed, bySourceItem };
  }

  return Object.freeze({ canonical, same, sameContent, sameCard, itemKey, sourceItemKey, latestBy, confirmedHeads,
    removedKeys, activeRevisions, sourceIds, semanticItem, project });
}));
