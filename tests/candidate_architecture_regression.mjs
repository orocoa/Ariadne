import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fixture, item, source } from './helpers/candidate-card-fixture.mjs';
const require = createRequire(import.meta.url);
const Cards = require('../public/candidate-card-repository.js');
const Context = require('../public/job-candidate-context-domain.js');
const Model = require('../public/candidate-model-runtime-domain.js');
const Truth = require('../public/truth-persistence-domain.js');
const Memory = require('../public/personal-memory-domain.js');
const records = db => Object.fromEntries([...db.records].map(([name, rows]) => [name, [...rows.values()]]));
const sizes = db => [...db.records].map(([name, rows]) => [name, rows.size]);

// Looking at a card never creates business records, materializes a missing
// projection, or changes the model context. Explicit conversation preparation
// may create a projection, without creating a second copy of confirmed content.
{
  const { db, revision } = await fixture();
  db.records.get('candidate_working_models').clear();
  const before = await Context.buildSnapshot(records(db)), counts = sizes(db);
  const card = await Cards.read(db, revision, 'a', source);
  assert.equal(card.working_model, null);
  assert.equal(card.working_item, null);
  assert.deepEqual(sizes(db), counts);
  const model = await Cards.prepareConversation(db, revision, 'a', source);
  assert.equal(model.payload.items[0].summary, item('a').summary);
  const after = await Context.buildSnapshot(records(db));
  assert.equal(after.aggregate_fingerprint, before.aggregate_fingerprint);
  assert.equal(after.working_manifest.length, 0);
  const prepared = sizes(db);
  await Cards.prepareConversation(db, revision, 'a', source);
  assert.deepEqual(sizes(db), prepared, 'repeated preparation is idempotent');
}

// Saving a sibling cannot turn already confirmed cards into drafts or disable
// a saved Human correction. Actual unconfirmed content remains available.
{
  const { db, working, revision } = await fixture();
  const original = await Context.buildSnapshot(records(db));
  const evidence = Context.confirmedRecords(records(db));
  const binding = evidence.find(entry => entry.item_id === 'a');
  const memory = { contract_id: 'ariadne-personal-memory-revision-v1', authority: Memory.REVISION_AUTHORITY,
    memory_id: 'preference', revision_id: 'preference-1', version: 1, decision_id: 'human-save', status: 'ACTIVE',
    kind: 'CORRECTION', text: '介绍时不要提建筑背景，使用设计硕士背景。', created_at: revision.created_at,
    related_identities: [binding.identity], evidence_bindings: [{ identity: binding.identity, semantic: binding.semantic, lineage: binding.lineage }] };
  db.records.get('personal_memory_revisions').set(memory.revision_id, memory);
  const before = await Context.buildSnapshot(records(db));
  const a = await Model.editedCandidateWorkingModel(working, 'a', { ...item('a'), summary: 'unconfirmed-a' }, '2026-11-11T01:02:00Z');
  await Truth.persistCandidateWorkingModel(db, a);
  assert.equal((await Context.buildSnapshot(records(db))).working_manifest.length, 1);
  const saved = await Cards.saveCard(db, { current_revision: revision, item_id: 'b', item: item('b'), working_model: a });
  assert.equal((await Cards.read(db, saved.revision, 'a', source)).working_item.summary, 'unconfirmed-a');
  const snapshot = await Context.buildSnapshot(records(db));
  assert.equal(snapshot.working_manifest.length, 1);
  assert.equal(snapshot.saved_personal_memories.length, 1);
  assert.equal(Memory.active(records(db).personal_memory_revisions, []).length, 1, 'provenance is not a memory expiry rule');
  assert.equal(before.confirmed_fingerprint, snapshot.confirmed_fingerprint, 'no-op sibling save preserves semantic identity');
  assert.notEqual(before.aggregate_fingerprint, snapshot.aggregate_fingerprint, 'a real draft changes context');
  assert.notEqual(before.aggregate_fingerprint, original.aggregate_fingerprint, 'a saved correction changes context');
  const retracted = { ...memory, revision_id: 'preference-2', version: 2, status: 'RETRACTED', decision_id: 'human-retract' };
  db.records.get('personal_memory_revisions').set(retracted.revision_id, retracted);
  assert.equal(Memory.active(records(db).personal_memory_revisions).length, 0, 'explicit retraction remains authoritative');
}
console.log('candidate_architecture=PASS: pure reads, idempotent preparation, per-card drafts, independent Human memory and semantic context');

// Source-wide history is retained, but a sibling's edit must neither block a
// still-current card nor invalidate a pending correction about that card.
{
  const { db, revision, working } = await fixture();
  const evidence = Context.confirmedRecords(records(db)).map((entry, index) => ({ ...entry, ref: `card-${index}` }));
  const target = evidence.find(entry => entry.item_id === 'a'), quote = '介绍时使用设计硕士背景。';
  const proposal = Memory.createProposal({ operation: 'ADD', kind: 'PREFERENCE', text: quote, human_quote: quote,
    reason: '用户明确要求', target_memory_ref: null, related_refs: [target.ref] }, { human_message: quote, origin: {}, evidence });
  await Memory.write(db, 'personal_memory_proposals', proposal);
  const b = await Cards.saveCard(db, { current_revision: revision, item_id: 'b', item: { ...item('b'), summary: 'new-b' }, working_model: working });
  await Memory.decide(db, proposal.proposal_id, 'SAVE');
  const a = await Cards.saveCard(db, { current_revision: revision, item_id: 'a', item: { ...item('a'), summary: 'new-a' }, working_model: working });
  assert.equal(a.revision.version, b.revision.version + 1);
  assert.equal(a.revision.payload.items.find(item => item.item_id === 'b').summary, 'new-b');
  const before = sizes(db);
  await assert.rejects(Cards.saveCard(db, { current_revision: revision, item_id: 'a', item: item('a'), working_model: working }), /context_version_conflict/);
  assert.deepEqual(sizes(db), before, 'a changed target still rejects stale edits atomically');
}
