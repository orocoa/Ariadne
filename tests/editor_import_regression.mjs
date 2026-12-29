import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { extractPageFunction } from './helpers/page-source.mjs';
import { fixture, proposal } from './helpers/candidate-card-fixture.mjs';
const require = createRequire(import.meta.url);
const Edits = require('../public/card-edit-domain.js');
const Candidate = require('../public/candidate-model-runtime-domain.js');
const Review = require('../public/local-candidate-review-domain.js');
const Raw = require('../public/raw-source-storage-domain.js');
const Job = require('../public/job-context-domain.js');
const Truth = require('../public/truth-persistence-domain.js');

const facts = [
  { fact_id: 'user-fact-2', label: '角色', value: '交互设计' },
  { fact_id: 'f2', label: '产出', value: '纸面原型', original: true },
  { fact_id: 'f3', label: '成果', value: '纸面原型' },
];
const edited = Edits.facts(facts, '纸面原型\n  样机试做  \n纸面原型\n纸面原型');
assert.deepEqual(edited[0], facts[1]);
assert.deepEqual(edited[2], facts[2]);
assert.equal(edited[1].label, '用户补充');
assert.notEqual(edited[1].fact_id, facts[0].fact_id);
assert.equal(new Set(edited.map(fact => fact.fact_id)).size, 4);
assert.deepEqual(Edits.facts(facts, '纸面原型\n交互设计'), [facts[1], facts[0]]);
const multiline = [{...facts[0], value: '第一行\n第二行'}];
assert.deepEqual(Edits.facts(multiline, '第一行\r\n第二行'), multiline);
assert.deepEqual(Edits.facts(facts, ''), []);
const { working } = await fixture();
const model = structuredClone(working);
model.payload.items[0].facts = facts;
const next = await Candidate.editedCandidateWorkingModel(model, 'a', {title:'A', facts:'纸面原型\n新事实'});
assert.deepEqual(next.payload.items[0].facts[0], facts[1]);
assert.deepEqual(model.payload.items[0].facts, facts);
assert.deepEqual(next.payload.items[1], working.payload.items[1]);
// Merely checking for older local reviews must not supersede model proposals.
assert.deepEqual(await Review.ensureItemProposalQueue({ transaction: () => assert.fail('passive model review write') }, [proposal]), [proposal]);

const requirement = (id, detail) => ({ requirement_id: id, detail, label: '标签-' + id,
  grounding_refs: [{ source_document_id: 'a', location: id, excerpt_or_reference: detail }], content_origin: 'HUMAN_CONFIRMED' });
const reqs = [requirement('r1','方法'), requirement('r2','分析'), requirement('r3','分析')];
const fields = {title:'职位', company:'', location:'', summary:'', requirements:'分析\n新增\n分析'};
const updated = Edits.jobFields({requirements:reqs}, name => fields[name]);
assert.deepEqual([updated.company, updated.location, updated.summary], [null, null, null]);
assert.deepEqual(updated.requirements[0], reqs[1]);
assert.deepEqual(updated.requirements[2], reqs[2]);
assert.deepEqual(updated.requirements[1].grounding_refs, []);
assert.equal(updated.requirements[1].content_origin, 'HUMAN_EDITED');
assert.deepEqual(Edits.requirements(reqs, fields.requirements), updated.requirements, 'stable across preview and save');

const file = id => ({source_document_id:id, material_type:'JOB', contract_id:'ariadne-source-document-v1',
  created_at:'2026-12-29', local_reference:'synthetic', filename:id + '.pdf'});
const archive = (id, ids) => ({...file(id), contract_id: Raw.ARCHIVE_CONTRACT, source_document_ids:ids, display_name:'职位 '+id});
const records = [file('a'),file('b'),archive('AB',['a','b'])];
const grouped = Raw.archiveOptions(records, 'JOB', [], 'b');
assert.equal(Raw.archiveSelection(grouped, 'b').id, 'AB');
assert.equal(Raw.archiveSelection(grouped, 'unknown'), null);
assert.deepEqual(Raw.archiveSelection(grouped, 'AB').source_ids, ['a','b']);
records.push(file('c'),archive('AC',['a','c']));
assert.equal(Raw.archiveSelection(Raw.archiveOptions(records, 'JOB'), 'a'), null);
assert.deepEqual(Raw.archiveSelection(Raw.archiveOptions(records, 'JOB', [], 'a'), 'a').source_ids, ['a'],
  'a shared original may only restore itself when no bundle was selected');
assert.equal(Raw.archiveSelection(Raw.archiveOptions(records, 'JOB'), 'c').id, 'AC');

const existing = { context_type: 'JOB', context_id: 'job', revision_id: 'v1', version:1,
  authority: Truth.AUTHORITY.revision, provenance:{source_document_ids:['a','b']} };
const data = {context_proposals: [], job_context_revisions: [existing], job_context_lifecycle: [], source_documents: records};
let scopes = 0;
const window = { AriadneCurrentRecords: { read: async () => { scopes++; return data; } } };
const status = new Function('window','JobContext',extractPageFunction('jobSourceImportState')+';return jobSourceImportState;')(window, Job);
assert.equal(await status(['a','b'], {}, true), 'ACTIVE');
assert.equal(scopes, 1, 'one snapshot per ordered bundle');
assert.equal(await status(['b','a'], {}, true), 'RETRY');
assert.equal(await status(['a','c'], {}, true), 'RETRY');
assert.equal(await status(['a','d'], {}, true), 'NEW');
data.context_proposals.push({proposal_type:'JOB_CONTEXT', status:'AWAITING_REVIEW', source_document_ids:['a','c'], warnings:['model_generated_non_authoritative']});
assert.equal(await status(['a','c'], {}, true), 'WORKSPACE');
assert.equal(await status(['a'], {}, true), 'RETRY');
data.job_context_lifecycle.push({ contract_id:'ariadne-job-context-lifecycle-v1', lifecycle_id:'removed', context_id:'job', state:'REMOVED', removed_from_revision_id:'v1', removed_at:'2026-12-29T00:00:00Z', reason:'USER_REMOVED', authority:Truth.AUTHORITY.lifecycle });
assert.equal(await status(['a','b'], {}, true), 'RETRY');
const prepare = new Function(extractPageFunction('mapSourceReads')+'\n'+extractPageFunction('prepareSelectedFiles')+';return prepareSelectedFiles;')();
const batch = await prepare([1,2,3,4], async n => {
  if (n === 2) throw Error('unsupported');
  if (n === 1) await new Promise(resolve=>setImmediate(resolve));
  return n;
});
assert.deepEqual(batch.prepared,[1,3,4]);
assert.equal(batch.rejected[0].message,'unsupported');
console.log('PASS row identity, optional fields, passive review, picker order, grouped links, job recovery and mixed files');
