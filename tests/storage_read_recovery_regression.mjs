// Actual repositories over the file adapter: every read failure must settle.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const D = require('../public/content-database.js');
const C = require('../data/workspace_storage_v1.json');
const Job = require('../public/job-conversation-persistence-domain.js');
const Candidate = require('../public/candidate-conversation-persistence-domain.js');
const name = 'job-radar-local-first-v1';
const database = () => D.connection('a'.repeat(32), name, C.databases[name]);
const originalFetch = globalThis.fetch;
const bounded = promise => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('READ_DID_NOT_SETTLE')), 1000); })]).finally(() => clearTimeout(timer));
};
try {
  // Opening multiple repositories during startup shares one request, but
  // another open must be able to recover once the service is available.
  globalThis.AriadneProduct = { storage: 'filesystem' };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => 'a'.repeat(32) } });
  let contractCalls = 0;
  globalThis.fetch = async (_url, options) => {
    if (!options.body) {
      contractCalls++;
      if (contractCalls === 1) throw Error('temporary disconnect');
      if (contractCalls === 2) return Response.json({ contract_id: 'wrong' });
      return Response.json(C);
    }
    assert.equal(JSON.parse(options.body).action, 'status');
    return Response.json({ initialized: true });
  };
  const openPair = () => Promise.all([D.open(name), D.open('ariadne-composer-drafts-v1')]);
  await assert.rejects(bounded(openPair()), error => error.code === 'WORKSPACE_STORAGE_UNAVAILABLE');
  await assert.rejects(bounded(openPair()), /WORKSPACE_CONTRACT_INVALID/);
  const opened = await bounded(openPair());
  assert.equal(contractCalls, 3);
  for (const connection of opened) connection.close();
  await assert.rejects(database().readScope({ __workspace: { where: {} } }), /WORKSPACE_TRANSACTION_SCOPE_INVALID/);
  await assert.rejects(database().readScope({}), /WORKSPACE_QUERY_INVALID/);
  await assert.rejects(database().readScope({ source_documents: { keys: Array(1001).fill('a') } }), /WORKSPACE_RECORD_ID_INVALID/);

  for (const fetcher of [async () => { throw Error('synthetic disconnect'); }, async () => new Response('{"error":"WORKSPACE_FILE_CHANGED"}', { status: 409 })]) {
    globalThis.fetch = fetcher;
    const db = database();
    await assert.rejects(bounded(Job.getAll(db, 'job_conversation_messages')), error => error.code?.startsWith('WORKSPACE_'));
    await assert.rejects(bounded(Job.get(db, 'job_conversation_sessions', 'missing')), error => error.code?.startsWith('WORKSPACE_'));
    await assert.rejects(bounded(Candidate.restoreConversation(db, 'synthetic-conversation')), error => error.code?.startsWith('WORKSPACE_'));
    await assert.rejects(bounded(D.readRecords(db, 'demo_ui_state')), error => error.code?.startsWith('WORKSPACE_'));
    db.close();
  }

  let started, aborted = false;
  const began = new Promise(resolve => { started = resolve; });
  globalThis.fetch = (_url, options) => new Promise((_, reject) => {
    options.signal.addEventListener('abort', () => { aborted = true; reject(Error('aborted')); }, { once: true });
    started();
  });
  const db = database(), tx = db.transaction('demo_ui_state');
  const requests = [tx.objectStore('demo_ui_state').get('a'), tx.objectStore('demo_ui_state').getAll()];
  let aborts = 0;
  tx.onabort = () => { aborts++; };
  const outcomes = requests.map(request => new Promise(resolve => { request.onerror = () => resolve(request.error.name); }));
  await began;
  tx.abort();
  assert.deepEqual(await bounded(Promise.all(outcomes)), ['AbortError', 'AbortError']);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(aborts, 1); assert.equal(aborted, true, 'aborting a read releases its transport and lock');

  let commits = 0;
  globalThis.fetch = async (_url, options) => {
    const payload = JSON.parse(options.body);
    if (payload.action === 'commit') commits++;
    return new Response(JSON.stringify({ initialized: true, stores: { demo_ui_state: [{ state_id: 'a', value: 'original' }] }, versions: { demo_ui_state: 'version' } }));
  };
  const next = database().transaction('demo_ui_state', 'readwrite'), store = next.objectStore('demo_ui_state');
  const first = store.get('a'), second = store.put({ state_id: 'a', value: 'must not persist' });
  first.onsuccess = () => next.abort();
  const secondError = new Promise(resolve => { second.onerror = () => resolve(second.error.name); });
  assert.equal(await bounded(secondError), 'AbortError');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(commits, 0);
  // Synchronous writes from request callbacks still join the transaction.
  // A write after file staging begins must fail immediately, never disappear
  // behind an otherwise successful commit. Aborting here remains allowed.
  for (const abort of [false, true]) {
    let reachedStage, releaseStage;
    const stage = new Promise(resolve => { reachedStage = resolve; });
    const resume = new Promise(resolve => { releaseStage = resolve; });
    const writes = [];
    globalThis.fetch = async (_url, options) => {
      const payload = JSON.parse(options.body);
      if (payload.action === 'stage_blob') {
        reachedStage();
        await resume;
        return Response.json({ $blob: 'file', path: 'originals/test' });
      }
      if (payload.action === 'commit') {
        writes.push(...payload.writes);
        return Response.json({ ok: true });
      }
      return Response.json({ initialized: true, stores: { source_documents: [] }, versions: { source_documents: 'v1' } });
    };
    const saving = database().transaction('source_documents', 'readwrite');
    const sources = saving.objectStore('source_documents');
    const finished = new Promise((resolve, reject) => {
      saving.oncomplete = () => resolve('complete');
      saving.onabort = () => resolve('aborted');
      saving.onerror = () => reject(saving.error);
    });
    const staged = sources.put({ source_document_id: 'a', file_blob: new Blob(['sample']) });
    staged.onsuccess = () => sources.put({ source_document_id: 'b' });
    await bounded(stage);
    assert.throws(() => sources.put({ source_document_id: 'late' }), /WORKSPACE_TRANSACTION_INACTIVE/);
    if (abort) saving.abort();
    releaseStage();
    assert.equal(await bounded(finished), abort ? 'aborted' : 'complete');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(writes.map(write => write.value.source_document_id), abort ? [] : ['a', 'b']);
  }
  console.log('PASS storage recovery: reconnect, scoped reads, aborted requests, staged-file transaction boundaries');
} finally { globalThis.fetch = originalFetch; }
