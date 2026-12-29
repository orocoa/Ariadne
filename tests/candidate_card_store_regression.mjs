import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import { memoryDatabase } from './helpers/memory-truth-database.mjs';
globalThis.crypto ||= webcrypto;
const require = createRequire(import.meta.url);
const Truth = require('../public/truth-persistence-domain.js');
const Cards = require('../public/candidate-card-repository.js');
const Model = require('../public/candidate-model-runtime-domain.js');
const Personal = require('../public/personal-candidate-card-domain.js');
import { fixture, source, item, proposal } from './helpers/candidate-card-fixture.mjs';
const head = db => [...db.records.get('candidate_working_models').values()].sort((a,b) => b.version-a.version)[0];
const summary = (model,id) => model.payload.items.find(item => item.item_id===id)?.summary;

// Saving A must not confirm another card's pending edit, for both v2 and v1 bases.
{
  const { db, working, revision } = await fixture();
  const b = await Model.editedCandidateWorkingModel(working, 'b', { ...item('b'), summary: 'unreviewed-b' }, '2026-11-11T01:02:00Z');
  await Truth.persistCandidateWorkingModel(db,b);
  const a = await Model.editedCandidateWorkingModel(b, 'a', { ...item('a'), summary: 'reviewed-a' }, '2026-11-11T01:03:00Z');
  await Truth.persistCandidateWorkingModel(db,a);
  const result = await Cards.saveCard(db,{ current_revision:revision, item_id:'a', item:{...item('a'),summary:'reviewed-a'}, working_model:a });
  assert.equal(summary(result.revision,'a'),'reviewed-a');
  assert.equal(summary(result.revision,'b'),'confirmed-b');
  assert.equal(summary(head(db),'b'),'unreviewed-b','other pending draft survives');
  assert.equal(summary(await Cards.readCard(db,result.revision,'b',source),'b'),'unreviewed-b','reopening an unchanged card preserves its pending draft');
  assert.equal(summary(head(db),'a'),'reviewed-a');
  const second = await Cards.saveCard(db,{current_revision:result.revision,item_id:'a',item:{...item('a'),summary:'manual-a'},working_model:head(db)});
  assert.equal(summary(second.revision,'b'),'confirmed-b');
  assert.equal(summary(head(db),'b'),'unreviewed-b');
  const counts = [...db.records].map(([store,rows])=>[store,rows.size]);
  await assert.rejects(Cards.saveCard(db,{current_revision:revision,item_id:'a',item:item('a'),working_model:a}),/context_version_conflict|candidate_working_model_stale/);
  assert.deepEqual([...db.records].map(([store,rows])=>[store,rows.size]),counts,'conflict writes nothing');
}

// A global-chat save is immediately the same content used by detail conversations.
{
  const { db, working, revision } = await fixture();
  const p = Truth.validateProposal({ ...proposal, proposal_id:'personal-update',payload:{contract_id:Personal.PAYLOAD_CONTRACT,operation:'UPDATE',
    target:{context_id:revision.context_id,revision_id:revision.revision_id,version:revision.version,item_id:'a'},items:[{...item('a'),summary:'global-confirmed-a'}]} });
  db.records.get('context_proposals').set(p.proposal_id,p);
  const result = await Personal.decide(db,p.proposal_id,'SAVE');
  assert.equal(summary(head(db),'a'),'global-confirmed-a');
  assert.equal(summary(await Model.synchronizedCandidateWorkingModel(working,result.revision,'a',source),'a'),'global-confirmed-a','legacy stale projection is repaired');
  assert.equal((await Model.synchronizedCandidateWorkingModel(head(db),result.revision,'a',source)).working_model_id,head(db).working_model_id,'reopen adds no duplicate version');
  // A newer draft on another card must survive a subsequent global save.
  const b=await Model.editedCandidateWorkingModel(head(db),'b',{...item('b'),summary:'still-unreviewed-b'});
  await Truth.persistCandidateWorkingModel(db,b);
  const p2={...p,proposal_id:'personal-update-2',payload:{...p.payload,target:{...p.payload.target,revision_id:result.revision.revision_id,version:result.revision.version},items:[{...item('a'),summary:'global-confirmed-a-2'}]}};
  db.records.get('context_proposals').set(p2.proposal_id,p2);
  await Personal.decide(db,p2.proposal_id,'SAVE');
  assert.equal(summary(head(db),'b'),'still-unreviewed-b');
}

// Confirmed and import-Working removal use one operation, preserve originals and
// history, and prevent a late edit or conversation from bringing a card back.
{
  const { db, working, revision } = await fixture();
  await Cards.removeCard(db,{working_model:working,item_id:'a'});
  assert.equal(head(db).payload.items.some(item=>item.item_id==='a'),false);
  assert.equal(Cards.activeConfirmedRevisions([...db.records.get('candidate_context_revisions').values()],[...db.records.get('candidate_context_lifecycle').values()])[0].payload.items.length,1);
  assert.deepEqual(db.records.get('source_documents').get(source),{source_document_id:source,original:'intact'});
  assert.equal(db.records.get('candidate_context_revisions').size,1);
  await assert.rejects(Cards.saveCard(db,{current_revision:revision,item_id:'a',item:item('a'),working_model:head(db)}),/candidate_item_already_removed/);
  const onlyDraft = await Model.editedCandidateWorkingModel(head(db),'b',{...item('b'),summary:'draft-b'});
  await Truth.persistCandidateWorkingModel(db,onlyDraft);
  db.records.get('candidate_context_revisions').clear(); // fresh import fixture, no confirmed cards
  await Cards.removeCard(db,{working_model:onlyDraft,item_id:'b'});
  assert.equal(head(db).payload.items.length,0,'last unsaved card can be removed');
  assert.equal(db.records.get('source_documents').size,1);
}

// Confirmation vs concurrent Working changes is an atomic compare-and-swap.
{
  const {db,working,revision}=await fixture();
  const concurrent=await Model.editedCandidateWorkingModel(working,'b',{...item('b'),summary:'concurrent-b'});
  const transact=db.transaction.bind(db);
  db.transaction=(stores,mode)=>{
    if(mode==='readwrite' && Array.isArray(stores) && stores.includes('context_review_decisions')) db.records.get('candidate_working_models').set(concurrent.working_model_id,concurrent);
    return transact(stores,mode);
  };
  await assert.rejects(Cards.saveCard(db,{current_revision:revision,item_id:'a',item:{...item('a'),summary:'must-not-save'},working_model:working}),/candidate_working_model_stale/);
  assert.equal(db.records.get('candidate_context_revisions').size,1);
  assert.equal(db.records.get('context_review_decisions').size,0);
  assert.equal(summary(head(db),'b'),'concurrent-b');
}
// Preparing a legacy missing Working item must not race with removal or a
// newer confirmation. Those operations may leave the Working head unchanged.
for (const change of ['removed', 'confirmed']) {
  const { db, working, revision } = await fixture();
  const gap = await Truth.nextCandidateWorkingModel(working, { ...working.payload, items: [working.payload.items[1]] }, {
    source_document_id: source, processing_run_id: working.processing_run_id,
    runtime_snapshot_id: working.runtime_snapshot_id, proposal_ids: working.proposal_ids,
  }, '2026-11-11T01:02:00Z');
  await Truth.persistCandidateWorkingModel(db, gap);
  const transact = db.transaction.bind(db);
  let raced = false;
  db.transaction = (stores, mode) => {
    const names = Array.isArray(stores) ? stores : [stores];
    if (!raced && mode === 'readwrite' && names.includes('candidate_working_models')) {
      raced = true;
      if (change === 'removed') {
        const removal = Cards.removalRecord(revision, 'a');
        db.records.get('candidate_context_lifecycle').set(removal.lifecycle_id, removal);
      } else {
        const next = Cards.userEditOutcome(revision, 'a', { ...item('a'), summary: 'newer-confirmation' }, '2026-11-11T01:03:00Z', proposal.proposal_id).revision;
        db.records.get('candidate_context_revisions').set(next.revision_id, next);
      }
    }
    return transact(stores, mode);
  };
  await assert.rejects(Cards.prepareConversation(db, revision, 'a', source), change === 'removed' ? /candidate_item_already_removed/ : /context_version_conflict/);
  assert(raced, 'the competing operation must reach the write boundary');
  assert.equal(head(db).working_model_id, gap.working_model_id, 'stale read repair writes nothing');
  assert(!head(db).payload.items.some(entry => entry.item_id === 'a'), 'an old read cannot restore a removed or superseded card');
}
console.log('candidate_card_store=PASS: card scope, shared chat/detail reads, atomic conflicts, removal and preserved originals');
