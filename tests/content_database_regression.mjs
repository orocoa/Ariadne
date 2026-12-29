import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const Database = require("../public/content-database.js"), Content = require("../public/content-document.js");
const contract = require("../data/workspace_storage_v1.json"), Demo = require("../public/v1-demo-domain.js"), Truth = require("../public/truth-persistence-domain.js");
const name = Truth.DB_NAME, schema = contract.databases[name], workspace = crypto.randomUUID().replaceAll("-", "");
assert.deepEqual(schema, Object.fromEntries(Demo.STORES));
for (const spec of Truth.STORE_SPECS) assert.equal(schema[spec.name], spec.keyPath);
for (const store of Content.STORES) assert(Object.values(contract.databases).some(database => database[store]), store);
assert.equal(contract.databases['ariadne-job-journal-v1'].job_journal_entries, 'entry_id');
const root = await fs.mkdtemp(path.resolve(".cache/content-database-regression-"));
const serverScript = `
import faulthandler, sys
faulthandler.dump_traceback_later(20)
print('storage_server_stage=import', file=sys.stderr, flush=True)
from app import JobRadarHandler, ThreadingHTTPServer
from socketserver import TCPServer
class LoopbackServer(ThreadingHTTPServer):
    def server_bind(self):
        # HTTPServer's default getfqdn() performs DNS during construction.
        # This fixture serves only loopback; DNS is not part of storage acceptance.
        TCPServer.server_bind(self)
        self.server_name = 'localhost'
        self.server_port = self.server_address[1]
print('storage_server_stage=bind', file=sys.stderr, flush=True)
s = LoopbackServer(('127.0.0.1', 0), JobRadarHandler)
faulthandler.cancel_dump_traceback_later()
print(s.server_port, flush=True)
s.serve_forever()
`;
const child = spawn(process.env.ARIADNE_TEST_PYTHON || "python3", ["-u", "-c", serverScript], {
  env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ARIADNE_CODEX_ENABLED: "0", ARIADNE_WORKSPACE_ROOT: root }, stdio: ["ignore", "pipe", "pipe"],
});
let diagnostics = ""; child.stderr.on("data", chunk => { diagnostics += chunk; });
const originalFetch = globalThis.fetch;
// A failed participant must not leave its peer waiting until the suite timeout.
function barrier(size) {
  const waiting = [];
  let timer;
  return value => new Promise((resolve, reject) => {
    waiting.push({ resolve, reject, value });
    timer ||= setTimeout(() => waiting.forEach(item => item.reject(Error("storage_race_participant_missing"))), 10000);
    if (waiting.length === size) {
      clearTimeout(timer);
      waiting.forEach(item => item.resolve(item.value));
    }
  });
}
const localFetch = (url, options = {}) => originalFetch(url, { ...options, signal: AbortSignal.timeout(10000) });
try {
  const port = await new Promise((resolve, reject) => {
    let output = "";
    const finish = (error, port) => {
      clearTimeout(timer);
      child.stdout.off("data", onData); child.off("error", onError); child.off("exit", onExit);
      error ? reject(error) : resolve(port);
    };
    const onError = error => finish(error);
    const onExit = (code, signal) => finish(Error(`storage_test_server_exit:${code ?? signal}`));
    const onData = chunk => {
      output += String(chunk);
      if (!output.includes("\n")) return;
      const port = Number(output.trim());
      finish(Number.isInteger(port) && port > 0 && port <= 65535 ? null : Error("storage_test_server_port_invalid"), port);
    };
    const timer = setTimeout(() => finish(Error("storage_test_server_timeout")), 30000);
    child.stdout.on("data", onData); child.once("error", onError); child.once("exit", onExit);
  });
  const base = `http://127.0.0.1:${port}`;
  globalThis.fetch = (url, options) => localFetch(new URL(url, base), options);
  const call = body => fetch("/api/workspace", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const init = await call({ action: "commit", workspace, database: name, expected: Object.fromEntries(Object.keys(schema).map(name => [name, null])), writes: [], initialize: true, transaction_id: "a".repeat(32) });
  assert.equal(init.status, 200);
  await init.json();
  const db = Database.connection(workspace, name, schema);
  const transact = (stores, callback) => new Promise((resolve, reject) => {
    const tx = db.transaction(stores, "readwrite"); callback(tx);
    tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error || Error("aborted"));
  });
  const all = store => new Promise((resolve, reject) => {
    const tx = db.transaction(store), r = tx.objectStore(store).getAll();
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); tx.onerror = tx.onabort = () => reject(tx.error);
  });
  const record = { item_id: "document-1", title: "same title", summary: "\n正文\n ", facts: [{ label: "职责", value: "研究" }], additional_text: "卡片未显示的段落" };
  await transact("demo_candidate_items", tx => tx.objectStore("demo_candidate_items").add(record));
  assert.deepEqual(await all("demo_candidate_items"), [record]);
  const head = JSON.parse(await fs.readFile(path.join(root, workspace, "HEAD.json")));
  const entry = head.databases[name].demo_candidate_items[record.item_id];
  assert(entry.path.endsWith(".md"));
  assert.deepEqual(Content.decode(await fs.readFile(path.join(root, workspace, entry.path), "utf8")), record);
  assert(!JSON.stringify(head).includes(record.additional_text));
  await assert.rejects(transact("demo_ui_state", tx => { const store = tx.objectStore("demo_ui_state"); store.add({ state_id: "rollback" }); store.add({ state_id: "rollback" }); }), /Record exists/);
  assert.deepEqual(await all("demo_ui_state"), []);
  await transact("demo_candidate_items", tx => {
    const store = tx.objectStore("demo_candidate_items"), duplicate = store.add(record);
    duplicate.onerror = event => { assert.equal(duplicate.error.name, "ConstraintError"); event.preventDefault(); event.stopPropagation(); store.put({ ...record, title: "changed" }); };
  });
  assert.equal((await all("demo_candidate_items"))[0].title, "changed");
  const file = new File([new Uint8Array([0, 255, 10])], "附件.pdf", { type: "application/pdf", lastModified: 12345 });
  const serialized = await Database.serialize({ nested: [{ file }] });
  const decoded = Database.deserialize(serialized);
  assert.equal(decoded.nested[0].file.name, file.name); assert.equal(decoded.nested[0].file.lastModified, 12345);
  assert.deepEqual(new Uint8Array(await decoded.nested[0].file.arrayBuffer()), new Uint8Array(await file.arrayBuffer()));
  let stagedCount = 0;
  globalThis.fetch = (url, options) => {
    const body = options?.body && JSON.parse(options.body);
    if (body?.action === "stage_blob") stagedCount++;
    if (body?.action === "commit") assert(!options.body.includes("base64"), "commits contain references, never all original bytes");
    return localFetch(new URL(url, base), options);
  };
  await transact("source_documents", tx => tx.objectStore("source_documents").put({ source_document_id: "original", file_blob: file, byte_size: file.size }));
  assert.equal(stagedCount, 1, "originals upload separately from the atomic manifest transaction");
  let blobReads = 0;
  globalThis.fetch = (url, options) => {
    if (options?.body && JSON.parse(options.body).action === "blob") blobReads++;
    return localFetch(new URL(url, base), options);
  };
  assert.deepEqual(await db.getAllMetadata("source_documents"), [{ source_document_id: "original", byte_size: 3 }]);
  assert.equal(blobReads, 0, "listing sources must not transfer original bytes");
  const storedFile = (await all("source_documents"))[0].file_blob;
  assert.equal(blobReads, 1); assert.deepEqual(new Uint8Array(await storedFile.arrayBuffer()), new Uint8Array([0, 255, 10]));
  // Independent point reads never download the whole store, but still verify
  // the original and reject missing/uninitialized/closed workspaces.
  const actions = [];
  globalThis.fetch = (url, options) => {
    if (options?.body) actions.push(JSON.parse(options.body).action);
    return localFetch(new URL(url, base), options);
  };
  const point = await db.getRecord("source_documents", "original");
  assert.deepEqual(new Uint8Array(await point.file_blob.arrayBuffer()), new Uint8Array([0, 255, 10]));
  assert.deepEqual(actions, ["get", "blob"]);
  assert.equal(await db.getRecord("source_documents", "missing"), undefined);
  assert.equal((await db.getRecord("demo_candidate_items", record.item_id)).title, "changed");
  const unopened = Database.connection("e".repeat(32), name, schema);
  await assert.rejects(unopened.getRecord("source_documents", "original"), /NOT_INITIALIZED/);
  await assert.rejects(db.getRecord("not-a-store", "original"), /SCOPE_INVALID/);
  const temporaryConnection = Database.connection(workspace, name, schema);
  temporaryConnection.close();
  await assert.rejects(temporaryConnection.getRecord("source_documents", "original"), /CLOSED/);
  // Deliver both snapshots before either commit; retries use normal transport.
  Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
  const snapshots = barrier(2);
  globalThis.fetch = async (url, options) => {
    const body = options?.body && JSON.parse(options.body);
    const response = await localFetch(new URL(url, base), options);
    return body?.action === "read" ? snapshots(response) : response;
  };
  const race = await Promise.allSettled(["one", "two"].map(title => transact("demo_candidate_items", tx => tx.objectStore("demo_candidate_items").put({ ...record, title }))));
  assert.equal(race.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(race.find(result => result.status === "rejected").reason.code, "WORKSPACE_VERSION_CONFLICT");
  globalThis.fetch = (url, options) => localFetch(new URL(url, base), options);
  const evil = await fetch("/api/workspace", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://other.example" }, body: JSON.stringify({ action: "status", workspace, database: name }) });
  assert.equal(evil.status, 403);
  await evil.json();
  // Dedicated unsent drafts retain exact originals and retry a lost response
  // without rewriting the confirmed workspace HEAD/history.
  const draftName = 'ariadne-composer-drafts-v1', draftSchema = contract.databases[draftName];
  const draftKey = 'synthetic-draft', legacyDraft = { draft_id: draftKey, authority: 'UNSENT_USER_DRAFT', draft: { text: 'old words' }, queue: [] };
  assert.equal((await call({action:'commit',workspace,database:draftName,expected:{drafts:null},writes:[{store:'drafts',operation:'add',value:legacyDraft}],initialize:true,transaction_id:'d'.repeat(32)})).status,200);
  const draftDb = Database.connection(workspace,draftName,draftSchema), draftHead = await fs.readFile(path.join(root,workspace,'HEAD.json'));
  assert.deepEqual(await draftDb.getDraft(draftKey),{revision:0,record:legacyDraft});
  let lost = true, draftIds = [];
  globalThis.fetch = async (url,options) => {
    const payload = options?.body && JSON.parse(options.body);
    const response = await localFetch(new URL(url,base),options);
    if(payload?.action === 'draft_put') {
      draftIds.push(payload.transaction_id);
      assert(!options.body.includes('base64'),'autosaves send staged attachment references');
      if(lost) { lost=false; await response.json(); throw Error('synthetic lost success response'); }
    }
    return response;
  };
  const draft = {...legacyDraft,draft:{text:'exact new words\n ',files:[file],options:{web_search:true}},queue:[{text:'paused queued message'}]};
  assert.deepEqual(await draftDb.putDraft(draftKey,draft,0),{revision:1});
  assert.equal(draftIds.length,2); assert.equal(draftIds[0],draftIds[1]);
  const recovered = await draftDb.getDraft(draftKey);
  assert.equal(recovered.record.draft.text,draft.draft.text);
  assert.deepEqual(recovered.record.draft.options,{web_search:true});
  assert.equal(await recovered.record.draft.files[0].text(),await file.text());
  await assert.rejects(draftDb.putDraft(draftKey,legacyDraft,0),error=>error.code==='WORKSPACE_VERSION_CONFLICT');
  assert.deepEqual(await fs.readFile(path.join(root,workspace,'HEAD.json')),draftHead);
  const scoped = await db.readScope({demo_candidate_items:{keys:[record.item_id,'missing']}});
  assert.equal(scoped.demo_candidate_items.length,1);
  // Card repositories use the real scoped-read / point-read / batch-read
  // APIs too, not just the in-memory transaction fixture.
  const Cards=require("../public/local-candidate-review-domain.js"), Personal=require("../public/personal-candidate-card-domain.js");
  const cardSource='source-http-card', at='2026-11-11T05:00:00Z';
  const items=['a','b'].map(itemId=>({item_id:'http-card-'+itemId,item_type:'PROJECT',item_subtype:'project',title:itemId,summary:itemId,
    facts:[],grounding_refs:[{source_document_id:cardSource,location:'fixture',excerpt_or_reference:'synthetic'}],warnings:[],uncertainties:[]}));
  const proposal=Truth.validateProposal({contract_id:'ariadne-context-proposal-v1',proposal_id:'http-card-proposal',proposal_type:'CANDIDATE_CONTEXT',source_document_ids:[cardSource],processing_run_id:'http-card-run',runtime_snapshot_id:'http-card-snapshot',status:'AWAITING_REVIEW',created_at:at,
    payload:{contract_id:'ariadne-model-candidate-proposal-payload-v1',items},grounding_refs:items[0].grounding_refs,warnings:[],uncertainties:[],authority:Truth.AUTHORITY.proposal});
  await Truth.persistRecord(db,'context_proposals',proposal);
  const lineage={source_document_id:cardSource,processing_run_id:proposal.processing_run_id,runtime_snapshot_id:proposal.runtime_snapshot_id,proposal_ids:[proposal.proposal_id]};
  const working=await Truth.nextCandidateWorkingModel(null,{contract_id:'ariadne-candidate-working-payload-v1',material_type:'other',items},lineage,at);
  await Truth.persistCandidateWorkingModel(db,working);
  const accepted=Truth.applyWorkspaceAcceptance({working_model:working,proposals:[proposal],current_revision:null,expected_revision_version:0,context_id:'http-card-context',acceptance_id:'http-card-acceptance',revision_id:'http-card-revision',accepted_at:at});
  await Truth.persistWorkspaceAcceptance(db,accepted);
  const gap=await Truth.nextCandidateWorkingModel(working,{...working.payload,items:[items[1]]},lineage,at);
  await Truth.persistCandidateWorkingModel(db,gap);
  const cardActions=[];
  globalThis.fetch=(url,options)=>{const request=options?.body&&JSON.parse(options.body);if(request?.action)cardActions.push(request.action);return localFetch(new URL(url,base),options);};
  const repaired=await Cards.readCard(db,accepted.revision,items[0].item_id,cardSource);
  const manual=await Cards.saveCard(db,{current_revision:accepted.revision,item_id:items[0].item_id,item:{...items[0],summary:'manual'},working_model:repaired});
  assert(cardActions.includes('read_scope')&&cardActions.includes('batch_get'),'card repair/save use scoped snapshots and keyed proposal reads');
  const globalProposal={...proposal,proposal_id:'http-global-proposal',payload:{contract_id:Personal.PAYLOAD_CONTRACT,operation:'UPDATE',
    target:{context_id:manual.revision.context_id,revision_id:manual.revision.revision_id,version:manual.revision.version,item_id:items[0].item_id},items:[{...items[0],summary:'global'}]}};
  await Truth.persistRecord(db,'context_proposals',globalProposal);
  cardActions.length=0;
  const globalSave=await Personal.decide(db,globalProposal.proposal_id,'SAVE');
  assert(cardActions.includes('get'),'personal proposal lookup reads one record');
  const afterGlobal=await Cards.readCard(db,globalSave.revision,items[0].item_id,cardSource);
  assert.equal(afterGlobal.payload.items.find(item=>item.item_id===items[0].item_id).summary,'global');
  assert.equal(globalSave.revision.payload.items.find(item=>item.item_id===items[1].item_id).summary,'b','another card is unchanged through both saves');
  draftDb.close();
  db.close(); assert.throws(() => db.transaction("source_documents"), /CLOSED/);
  console.log("PASS content repository: real HTTP/disk, scope, Markdown, native-style errors, rollback, conflicts, nested original files");
} catch (error) {
  console.error("Storage test server diagnostics:\n" + diagnostics.slice(-16000));
  throw error;
} finally {
  globalThis.fetch = originalFetch;
  child.kill("SIGTERM");
  await fs.writeFile(path.join(root, "server.log"), diagnostics);
}
