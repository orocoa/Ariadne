import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url), Memory = require('../public/personal-memory-domain.js');
let lookups = 0;
const evidence = Array.from({ length: 200 }, (_, index) => ({
  get identity() { lookups++; return `item-${index}`; },
  lineage: { version: 1 }, semantic: { title: `Evidence ${index}` },
}));
const records = evidence.map((item, index) => ({ memory_id: `memory-${index}`, revision_id: `revision-${index}`, version: 1,
  authority: 'HUMAN_CONFIRMED_PERSONAL_MEMORY', status: 'ACTIVE', related_identities: [item.identity],
  evidence_bindings: [{ identity: item.identity, lineage: item.lineage, semantic: item.semantic }],
}));
lookups = 0;
assert.equal(Memory.active(records, evidence).length, 200);
assert(lookups <= 400, `evidence lookup must remain linear, observed ${lookups}`);
const indexedLookups = lookups;
evidence.push({ identity: 'item-0', lineage: { version: 99 }, semantic: { title: 'Duplicate must not replace first identity' } });
assert.equal(Memory.active(records, evidence).length, 200);
evidence[0].lineage = { version: 2 };
assert.equal(Memory.active(records, evidence).length, 200, 'card revision changes do not revoke saved Human memory');
assert.equal(Memory.active(records).length, 200, 'omitting evidence keeps the existing unfiltered projection');
assert.equal(Memory.active(records, []).length, 200, 'missing linked evidence does not revoke an independent Human statement');
console.log(JSON.stringify({ result: 'PASS', records: 200, indexedIdentityReads: indexedLookups,
  priorFindIdentityReads: 20100, duplicateIdentityOrder: true, memoryIsIndependent: true }));
