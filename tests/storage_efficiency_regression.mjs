// Mechanical reuse only: immutable Blob identity never crosses workspace/name.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const D = require('../public/content-database.js');
const Job = require('../public/job-conversation-persistence-domain.js');
const originalFetch = globalThis.fetch;
let stages = 0, transferred = 0, fail = false;
const blob = new Blob(['synthetic immutable attachment bytes'], { type: 'text/plain' });
try {
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    assert.equal(request.action, 'stage_blob');
    stages++; transferred += Buffer.byteLength(options.body);
    if (fail) return new Response('{"error":"WORKSPACE_STORAGE_UNAVAILABLE"}', { status: 503 });
    return Response.json({ $blob: 'file', path: 'originals/verified/' + request.filename, sha256: 'synthetic-digest', type: 'text/plain' });
  };
  const first = await D.serialize({ filename: 'source.txt', file: blob }, 'a'.repeat(32));
  const initialBytes = transferred;
  const copies = await Promise.all(Array.from({ length: 20 }, () => D.serialize({ filename: 'source.txt', file: blob }, 'a'.repeat(32))));
  assert.equal(stages, 1); assert.equal(transferred, initialBytes);
  assert(copies.every(copy => copy.file.path === first.file.path));
  first.file.path = 'mutated caller copy';
  assert.equal((await D.serialize({ filename: 'source.txt', file: blob }, 'a'.repeat(32))).file.path, 'originals/verified/source.txt');
  await D.serialize({ filename: 'renamed.txt', file: blob }, 'a'.repeat(32));
  await D.serialize({ filename: 'source.txt', file: blob }, 'b'.repeat(32));
  await D.serialize({ filename: 'source.txt', file: new Blob([blob]) }, 'a'.repeat(32));
  assert.equal(stages, 4, 'different names, workspaces and Blob identities must be staged independently');
  fail = true;
  const retry = new Blob(['retry bytes']);
  await assert.rejects(D.serialize(retry, 'a'.repeat(32)), error => error.code === 'WORKSPACE_STORAGE_UNAVAILABLE');
  fail = false; await D.serialize(retry, 'a'.repeat(32));
  assert.equal(stages, 6, 'failed staging is never cached');
  const inline = await D.serialize(blob);
  assert.equal(Buffer.from(inline.data, 'base64').toString(), await blob.text());
  assert.equal(stages, 6, 'browser serialization remains self-contained');

  const calls = [];
  const db = { getRecord: async (store, key) => { calls.push(['get', store, key]); return undefined; },
    getRecords: async store => { calls.push(['query', store]); return []; },
    transaction() { assert.fail('an independent read must not scan an entire store transaction'); } };
  assert.equal(await Job.get(db, 'job_conversation_sessions', 'session-1'), null);
  assert.deepEqual(await Job.getAll(db, 'job_conversation_messages'), []);
  assert.deepEqual(calls, [['get', 'job_conversation_sessions', 'session-1'], ['query', 'job_conversation_messages']]);
  console.log(JSON.stringify({ result: 'PASS', repeatedSaves: 21, stagedTransfers: 1, transferredBytes: initialBytes,
    workspaceAndFilenameIsolation: true, failedStageRetry: true, pointReads: true }));
} finally { globalThis.fetch = originalFetch; }
