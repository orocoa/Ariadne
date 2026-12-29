import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import { memoryDatabase } from './memory-truth-database.mjs';
globalThis.crypto ||= webcrypto;
const require = createRequire(import.meta.url);
const Truth = require('../../public/truth-persistence-domain.js');
const at = '2026-11-11T01:00:00Z';
export const source = 'source-card-store-synthetic';
export const item = id => ({ item_id: id, item_type: 'PROJECT', item_subtype: 'project', title: id, category: null, subtitle: null, time: null,
  summary: `confirmed-${id}`, ownership: null, facts: [], uncertainties: [], warnings: [], confidence: 'unknown',
  grounding_refs: [{ source_document_id: source, location: 'synthetic', excerpt_or_reference: id }], review_status: 'CONFIRMED', content_origin: 'USER_CONFIRMED' });
export const proposal = Truth.validateProposal({ contract_id: 'ariadne-context-proposal-v1', proposal_id: 'synthetic-card-proposal', proposal_type: 'CANDIDATE_CONTEXT',
  source_document_ids: [source], processing_run_id: 'synthetic-run', runtime_snapshot_id: 'synthetic-snapshot', status: 'AWAITING_REVIEW', created_at: at,
  payload: { contract_id: 'ariadne-model-candidate-proposal-payload-v1', items: [item('a'), item('b')] }, grounding_refs: item('a').grounding_refs,
  warnings: [], uncertainties: [], authority: Truth.AUTHORITY.proposal });
export async function fixture(items = proposal.payload.items) {
  const input = Truth.validateProposal({ ...proposal, payload: { ...proposal.payload, items } });
  const db = memoryDatabase();
  const working = await Truth.nextCandidateWorkingModel(null, { contract_id: 'ariadne-candidate-working-payload-v1', material_type: 'other', items },
    { source_document_id: source, processing_run_id: proposal.processing_run_id, runtime_snapshot_id: proposal.runtime_snapshot_id, proposal_ids: [proposal.proposal_id] }, at);
  db.records.get('context_proposals').set(input.proposal_id, input);
  db.records.get('candidate_working_models').set(working.working_model_id, working);
  db.records.get('source_documents').set(source, { source_document_id: source, original: 'intact' });
  const accepted = Truth.applyWorkspaceAcceptance({ working_model: working, proposals: [input], current_revision: null, expected_revision_version: 0,
    context_id: 'synthetic-card-context', acceptance_id: 'synthetic-acceptance', revision_id: 'synthetic-revision-1', accepted_at: '2026-11-11T01:01:00Z' });
  await Truth.persistWorkspaceAcceptance(db, accepted);
  return { db, working, revision: accepted.revision };
}
