import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire(import.meta.url), Library = require("../public/file-library-domain.js");
const source = (id, filename, material_type = "CANDIDATE") => ({ contract_id:"ariadne-source-document-v1",source_document_id:id,filename,material_type,local_reference:"saved",created_at:"2026-11-11",content_hash:"sha256:original" });
const original = source("resume", "中文 Resume 原件.pdf"), project = source("project", "项目.txt");
const records = [original, project, source("job", "岗位.pdf", "JOB"), {source_document_id:"raw-source-payload-v1::resume",record_type:"ARIADNE_CANONICAL_RAW_SOURCE_V1",file_blob:"bytes"}];
const rows = Library.entries(records);
assert.equal(rows.length, 3);
assert.equal(rows.find(row=>row.id==="resume").category, "other", "filename does not invent a category");
assert.equal(Library.filter(rows,"中文 resume").length, 1);
assert.equal(Library.filter(rows,"", "job").length, 1);
let saved;
const db = { objectStoreNames:{contains:()=>true}, getAllMetadata:async()=>records,
  transaction(name, mode) { assert.equal(name,"source_documents"); assert.equal(mode,"readwrite"); const tx={objectStore:()=>({ get(){const read={};queueMicrotask(()=>{read.result=original;read.onsuccess();queueMicrotask(()=>tx.oncomplete?.());});return read;},put(record){saved=record;} }),abort(){tx.onabort?.();}};return tx; } };
await Library.categorize(db, original, "resume");
assert.equal(saved.contract_id, Library.LABEL_CONTRACT);
assert.equal(saved.target_source_id, original.source_document_id);
assert.equal(original.content_hash, "sha256:original");
assert.equal(Library.entries([...records,saved]).find(row=>row.id==="resume").category,"resume");
assert.deepEqual(await Library.metadata(db,"source_documents"),records,"metadata path avoids loading original blobs");
const revision = { provenance:{source_document_ids:["resume"]}, payload:{items:[{grounding_refs:[{source_document_id:"project"}]}]} };
assert.deepEqual(Library.sourceIds(revision), ["resume","project"]);
assert.equal(Library.unorganized(records,"CANDIDATE",[revision]).length,0,"confirmed or historically removed cards never reappear as raw file cards");
assert.deepEqual(Library.unorganized(records,"JOB",[revision]).map(row=>row.id),["job"],"unorganized files stay in their own personal/job partition");
assert.deepEqual(Library.unorganized(records,"CANDIDATE",[]).map(row=>row.id).sort(),["project","resume"]);
await assert.rejects(Library.categorize(db, records[2], "resume"),/CATEGORY_INVALID/);
await assert.rejects(Library.categorize(db, original, "job"),/CATEGORY_INVALID/);
for (const name of ["personal-information", "jd", "candidate-detail", "job-detail"]) {
  const html = readFileSync(new URL(`../public/${name}.html`, import.meta.url), "utf8");
  assert.ok(html.indexOf('/raw-source-storage-domain.js') < html.indexOf('/file-library.js') && html.includes('/raw-source-storage-domain.js'), `${name} loads the original reader before card controls`);
  assert.ok(!html.includes('href="/files.html"'), `${name} uses cards instead of a second library`);
}
console.log("Original file identities, metadata-only listing, user categories and filename lookup PASS");
