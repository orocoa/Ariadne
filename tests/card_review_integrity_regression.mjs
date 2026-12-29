import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { memoryDatabase } from './helpers/memory-truth-database.mjs';
import { fixture, item, source, proposal as candidateProposal } from './helpers/candidate-card-fixture.mjs';

const require = createRequire(import.meta.url);
const Truth = require('../public/truth-persistence-domain.js');
const Job = require('../public/job-context-domain.js');
const Context = require('../public/job-candidate-context-domain.js');
const Cards = require('../public/candidate-card-repository.js');
const Model = require('../public/candidate-model-runtime-domain.js');
const values = (db, store) => [...db.records.get(store).values()];
const counts = db => [...db.records].map(([store, records]) => [store, records.size]);
const ref = (sourceId, label) => ({ source_document_id: sourceId, location: label, excerpt_or_reference: label });

function jobProposal(name, sourceIds) {
  const requirements = sourceIds.map(sourceId => ({
    requirement_id: 'requirement-' + sourceId, label: sourceId, detail: 'Requires ' + sourceId,
    grounding_refs: [ref(sourceId, sourceId)], content_origin: 'MODEL_PROPOSED',
  }));
  return Truth.validateProposal({
    contract_id: 'ariadne-context-proposal-v1', proposal_id: name, proposal_type: 'JOB_CONTEXT',
    source_document_ids: sourceIds, processing_run_id: 'synthetic-' + name, runtime_snapshot_id: 'snapshot',
    status: 'AWAITING_REVIEW', created_at: '2026-12-29T01:00:00Z', authority: Truth.AUTHORITY.proposal,
    payload: { contract_id: Job.PAYLOAD_CONTRACT, title: name, company: null, location: null, summary: null,
      requirements, source_document_ids: sourceIds, source_url: null, source_availability: 'STRUCTURED_ONLY',
      field_provenance: Object.fromEntries(Job.EDITABLE_FIELDS.map(field => [field, 'MODEL_PROPOSED'])), uncertainties: [] },
    grounding_refs: requirements.flatMap(entry => entry.grounding_refs), warnings: ['model_generated_non_authoritative'], uncertainties: [],
  });
}

async function importJob(db, name, sourceIds) {
  const proposal = jobProposal(name, sourceIds);
  await Truth.persistRecord(db, 'context_proposals', proposal);
  return (await Job.persistReview(db, proposal, 'CONFIRM')).revision;
}

function atNextWrite(db, store, callback) {
  const transaction = db.transaction.bind(db);
  db.transaction = (names, mode) => {
    if (mode === 'readwrite' && [names].flat().includes(store)) {
      db.transaction = transaction;
      callback();
    }
    return transaction(names, mode);
  };
}

// Sharing the first page, or reversing the same pages, does not identify a Job.
{
  const db = memoryDatabase();
  const original = await importJob(db, 'original', ['intro', 'a']);
  const different = await importJob(db, 'different', ['intro', 'b']);
  const reversed = await importJob(db, 'reversed', ['a', 'intro']);
  assert.equal(new Set([original, different, reversed].map(record => record.context_id)).size, 3);
  const revised = await importJob(db, 'revision', ['intro', 'a']);
  assert.equal(revised.previous_revision_id, original.revision_id);
  await Job.persistRemoval(db, revised);
  const returned = await importJob(db, 'new-import', ['intro', 'a']);
  assert.notEqual(returned.context_id, original.context_id);
  assert.equal(returned.version, 1);
  const active = Job.activeRevisions(values(db, 'job_context_revisions'), values(db, 'job_context_lifecycle'));
  assert.deepEqual(active.map(job => job.payload.title).sort(), ['different', 'new-import', 'reversed']);
  assert.deepEqual(db.records.get('job_context_revisions').get(original.revision_id), original);
}

// A stale direct edit must leave no stray proposal, decision or invisible revision.
{
  const db = memoryDatabase(), base = await importJob(db, 'first', ['intro']);
  const next = (await Job.persistDirectEdit(db, base, { title: 'new' })).revision;
  const before = counts(db);
  await assert.rejects(Job.persistDirectEdit(db, base, { title: 'old' }), /context_version_conflict/);
  assert.deepEqual(counts(db), before);
  await Job.persistRemoval(db, next);
  const removed = counts(db);
  await assert.rejects(Job.persistDirectEdit(db, next, { title: 'invisible' }), /job_context_already_removed/);
  assert.deepEqual(counts(db), removed);
}

// A concurrent removal must also prevent a previously prepared review from committing.
{
  const db = memoryDatabase(), base = await importJob(db, 'base', ['intro']);
  const pending = jobProposal('pending', ['intro']);
  await Truth.persistRecord(db, 'context_proposals', pending);
  const other = memoryDatabase();
  other.records.get('job_context_revisions').set(base.revision_id, base);
  const removal = await Job.persistRemoval(other, base);
  atNextWrite(db, 'context_review_decisions', () => db.records.get('job_context_lifecycle').set(removal.lifecycle_id, removal));
  await assert.rejects(Job.persistReview(db, pending, 'CONFIRM'), /job_context_already_removed/);
  assert.deepEqual(values(db, 'job_context_revisions'), [base]);
  assert.equal(db.records.get('context_proposals').get(pending.proposal_id).status, 'AWAITING_REVIEW');
  assert.equal(values(db, 'context_review_decisions').length, 1);
  const rejection = await Job.persistReview(db, pending, 'REJECT');
  assert.equal(rejection.revision, null);
}

// A proposal may be cancelled or replaced before review. Even identical run IDs
// do not authorize a stale copy to overwrite its replacement.
{
  const db = memoryDatabase(), proposal = jobProposal('stale', ['intro']);
  const replacement = { ...proposal, payload: { ...proposal.payload, title: 'replacement' } };
  await Truth.persistRecord(db, 'context_proposals', replacement);
  const before = counts(db);
  await assert.rejects(Job.persistReview(db, proposal, 'CONFIRM'), /proposal_persistence_linkage_mismatch/);
  assert.deepEqual(counts(db), before);
  assert.deepEqual(values(db, 'context_proposals'), [replacement]);
}

// Reordering and replacing lines must not assign one requirement's origin or
// grounding to another one. Explicitly authored lines carry no invented source.
{
  const proposal = jobProposal('requirements', ['first', 'second']);
  const base = Job.reviewOutcome({ proposal, decision: 'CONFIRM' }).revision;
  const [first, second] = proposal.payload.requirements;
  const edits = { requirements: [
    { ...second, grounding_refs: undefined }, { ...first, detail: 'changed', grounding_refs: [] },
    { label: 'new', detail: 'added', grounding_refs: [] },
  ] };
  const working = Job.workingSubjectFor(proposal, edits).payload;
  const direct = Job.directEditProposal(base, edits).payload;
  const review = Job.acceptedPayload(proposal, edits);
  for (const payload of [working, direct, review]) {
    const [moved, changed, added] = payload.requirements;
    assert.equal(moved.requirement_id, second.requirement_id);
    assert.deepEqual(moved.grounding_refs, second.grounding_refs);
    assert.equal(moved.content_origin, payload === review ? 'HUMAN_CONFIRMED' : 'MODEL_PROPOSED');
    assert.equal(changed.content_origin, 'HUMAN_EDITED');
    assert.equal(added.content_origin, 'HUMAN_EDITED');
    assert.deepEqual(changed.grounding_refs, []);
    assert.deepEqual(added.grounding_refs, []);
  }
  const prior = { ...proposal, payload: { ...proposal.payload, requirements: review.requirements } };
  assert.deepEqual(Job.acceptedPayload(prior, { requirements: review.requirements }).requirements, review.requirements);
  assert.equal(proposal.payload.requirements[0].detail, 'Requires first');
}

// A missing Working observation is meaningful. A new draft on the target
// invalidates it. A draft on a sibling must still survive the card save.
for (const editedId of ['a', 'b']) {
  const { db, working, revision } = await fixture();
  db.records.get('candidate_working_models').clear();
  const observed = await Cards.read(db, revision, 'a', source);
  assert.equal(observed.working_model, null);
  await Truth.persistCandidateWorkingModel(db, working);
  const changed = await Model.editedCandidateWorkingModel(working, editedId, { ...item(editedId), summary: 'new draft' });
  await Truth.persistCandidateWorkingModel(db, changed);
  const before = counts(db);
  const saving = Cards.saveCard(db, { current_revision: revision, item_id: 'a', working_model: observed.working_model,
    item: { ...item('a'), summary: 'reviewed' } });
  if (editedId === 'a') {
    await assert.rejects(saving, /candidate_working_model_stale/);
    assert.deepEqual(counts(db), before);
  } else {
    const result = await saving;
    assert.equal((await Cards.read(db, result.revision, 'b', source)).working_item.summary, 'new draft');
  }
}
// Unknown actions and cross-domain or misbound evidence cannot grant review authority.
{
  const proposal = jobProposal('job', ['a', 'b']);
  assert.throws(() => Job.reviewOutcome({ proposal, decision: 'PREVIEW' }), /job_review_decision_invalid/);
  assert.throws(() => Job.reviewOutcome({ proposal: candidateProposal, decision: 'REJECT' }), /job_review_proposal_invalid/);
  assert.throws(() => Job.reviewOutcome({ proposal: { ...proposal, source_document_ids: ['b', 'a'] }, decision: 'CONFIRM' }), /job_source_ids_invalid/);
  assert.throws(() => Job.acceptedPayload(proposal, { requirements: [
    { ...proposal.payload.requirements[0], grounding_refs: [ref('other', 'other')] },
  ] }), /job_requirement_grounding_invalid/);
}

// Deletion must also compare the absence of a draft. A first draft arriving
// while the user removes the confirmed card must not be silently hidden.
{
  const { db, revision, working } = await fixture();
  db.records.get('candidate_working_models').clear();
  atNextWrite(db, 'candidate_context_lifecycle', () => {
    db.records.get('candidate_working_models').set(working.working_model_id, working);
  });
  await assert.rejects(Cards.removeCard(db, { current_revision: revision, item_id: 'a' }), /candidate_working_model_stale/);
  assert.deepEqual(values(db, 'candidate_context_lifecycle'), []);
  assert.deepEqual(values(db, 'candidate_working_models'), [working]);
}

// Another import can win the race for a previously unseen ordered bundle.
{
  const db = memoryDatabase(), pending = jobProposal('pending', ['a', 'b']);
  await Truth.persistRecord(db, 'context_proposals', pending);
  const concurrent = Job.reviewOutcome({ proposal: jobProposal('concurrent', ['a', 'b']), decision: 'CONFIRM' });
  atNextWrite(db, 'context_review_decisions', () => {
    db.records.get('job_context_revisions').set(concurrent.revision.revision_id, concurrent.revision);
  });
  await assert.rejects(Job.persistReview(db, pending, 'CONFIRM'), /context_version_conflict/);
  assert.deepEqual(values(db, 'job_context_revisions'), [concurrent.revision]);
  assert.equal(values(db, 'context_review_decisions').length, 0);
  assert.equal(values(db, 'context_proposals')[0].status, 'AWAITING_REVIEW');
}

// Re-check the actual persisted state, not just the IDs in a prepared acceptance.
for (const change of ['cancelled', 'replaced', 'removed']) {
  const { db, revision, working } = await fixture();
  const outcome = Truth.applyWorkspaceAcceptance({ working_model: working, proposals: [candidateProposal],
    current_revision: revision, expected_revision_version: revision.version, context_id: revision.context_id,
    acceptance_id: 'acceptance-second', revision_id: 'second', accepted_at: '2026-12-29T01:00:00Z' });
  if (change === 'cancelled') {
    db.records.get('context_proposals').set(candidateProposal.proposal_id, Truth.cancelProposal(candidateProposal));
  } else if (change === 'replaced') {
    const other = structuredClone(working);
    other.payload.items[0].summary = 'not reviewed';
    db.records.get('candidate_working_models').set(working.working_model_id, other);
  } else {
    const removal = Cards.removalRecord(revision, 'a');
    db.records.get('candidate_context_lifecycle').set(removal.lifecycle_id, removal);
  }
  const before = counts(db);
  const failure = { cancelled: /workspace_acceptance_lineage_mismatch/, replaced: /candidate_working_model_stale/, removed: /candidate_item_already_removed/ };
  await assert.rejects(Truth.persistWorkspaceAcceptance(db, outcome), failure[change]);
  assert.deepEqual(counts(db), before);
}

// When only drafts exist, removing the last one is a legitimate empty profile.
// The database holds history, whereas the scoped reader returns only the head.
{
  const { db, working } = await fixture();
  db.records.get('candidate_context_revisions').clear();
  db.records.get('candidate_workspace_acceptances').clear();
  const one = await Cards.removeCard(db, { working_model: working, item_id: 'a' });
  const none = await Cards.removeCard(db, { working_model: one.working_models[0], item_id: 'b' });
  const snapshot = await Context.buildSnapshotFromDatabase(db);
  assert.equal(snapshot.working_manifest.length, 0);
  assert.equal(snapshot.confirmed_manifest.length, 0);
  assert.equal(values(db, 'candidate_working_models').length, 3);
  const history = await Context.buildSnapshot({ candidate_working_models: values(db, 'candidate_working_models') });
  assert.equal(history.aggregate_fingerprint, snapshot.aggregate_fingerprint);
  const invalid = { ...none.working_models[0], version: 1, previous_working_model_id: null };
  await assert.rejects(Context.buildSnapshot({ candidate_working_models: [invalid] }), /CANDIDATE_CONTEXT_WIRING_EMPTY/);
}

// The comparison guard must capture the same inputs as the semantic digest,
// even when the caller holds and mutates its original array during hashing.
{
  const { db } = await fixture();
  const data = Object.fromEntries([...db.records].map(([store]) => [store, values(db, store)]));
  const reading = Context.buildSnapshot(data);
  data.candidate_context_revisions[0].payload.items[0].summary = 'changed during digest';
  const snapshot = await reading;
  assert.equal(snapshot.provider_view.confirmed[0].summary, 'confirmed-a');
  const names = Context.transactionStores(snapshot, db);
  await assert.rejects(Context.assertSnapshotInto(db.transaction(names), snapshot, names), /PERSONAL_CONTEXT_CHANGED/);
}
console.log('card_review_integrity=PASS: ordered bundles, atomic review, requirement identity, draft removal, immutable read guards');
