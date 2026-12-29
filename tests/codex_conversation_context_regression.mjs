import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url), Context = require("../public/personal-context-domain.js");
const records = Array.from({ length: 58 }, (_, index) => ({ candidate_ref: `confirmed-candidate-${index + 1}`, authority: "CONFIRMED", item_type: index === 57 ? "EDUCATION" : "PROJECT", title: index === 57 ? "设计学历" : `项目 ${index + 1}`, summary: "完整职责与原始说明。".repeat(50) }));
const snapshot = { aggregate_fingerprint: `sha256:${"a".repeat(64)}`, provider_view: { confirmed: records, working: [], policy: "preserve authority" }, confirmed_manifest: records.map((_, index) => ({ identity: `card-${index}` })), working_manifest: [], personal_history_blockers: [] };
const selected = Context.select(snapshot, "请谈谈我的背景");
assert.equal(selected.context_coverage.included_records, 58);
assert.equal(selected.context_coverage.truncated_records, 0);
assert.deepEqual(selected.provider_view.confirmed.at(-1), records.at(-1));

const failed = { turn_id: "old-attempt", human_message: "更自然一点", status: "FAILED" }, retry = { ...failed, turn_id: "retry" };
const succeeded = { ...failed, turn_id: "done", status: "SUCCEEDED", output: { message: "自然回答" } };
assert.deepEqual(Context.conversationTurns([failed, retry]), [retry]);
assert.deepEqual(Context.conversationTurns([failed, retry, succeeded]), [succeeded]);
assert.deepEqual(Context.conversationTurns([failed, retry], "更自然一点"), []);
assert.equal(Context.conversationTurns([succeeded, { ...succeeded, turn_id: "new" }]).length, 2, "successful repeated questions remain distinct");
assert.equal(failed.turn_id, "old-attempt", "presentation never rewrites original attempts");

const long = Array.from({ length: 50 }, (_, index) => ({ human_message: `问题 ${index}`, status: "SUCCEEDED", output: { message: `${index}:` + "original complete text ".repeat(1000) } }));
const originalLong = structuredClone(long);
assert.throws(() => Context.boundedHistory(long, 64000), /HISTORY_LIMIT/);
const recent = Context.boundedHistory(long, 64000, { readHistory: true });
assert(Context.bytes(recent) <= 64000 && recent.length < long.length);
assert.equal(recent.at(-1).assistant, long.at(-1).output.message);
assert.deepEqual(long, originalLong, "original archive is intact");

let closed = 0, writes = 0;
globalThis.localStorage = { getItem: () => "a".repeat(32) };
globalThis.AriadneTruthPersistence = { openDatabase: async () => ({ close() { closed++; }, transaction() { writes++; throw Error("unexpected mutation"); } }) };
globalThis.AriadneJobCandidateContext = { buildSnapshotFromDatabase: async () => snapshot };
const stores = {
  source_documents: [], job_context_revisions: [], job_context_lifecycle: [], context_proposals: [],
  conversation_messages: [{ role: "USER", content: "不要强调建筑背景，只说设计硕士", created_at: "2026-11-10" }, { role: "ASSISTANT", content: "Architecture is important", created_at: "2026-11-10" }],
  job_conversation_messages: [{ role: "USER", content: "记得作品集", created_at: "2026-11-11" }],
  personal_conversation_turns: [{ human_message: "另一分区对话", status: "SUCCEEDED", output: { message: "不属于职位概况的回复" }, created_at: "2026-11-10" }],
  job_overview_turns: long.map((turn, index) => ({ ...turn, created_at: `2026-11-11T${String(index).padStart(2, "0")}` })),
};
globalThis.AriadneJobContext = { activeRevisions: entries => entries };
globalThis.AriadnePersonalMemory = { getAll: async (_, name) => stores[name] };
const request = { runtime_snapshot: { operation: "JOB_OVERVIEW_TURN", execution_settings: { scope: "overview" } }, context: { personal_context: { source_token: "a".repeat(64) } } };
const data = await Context.conversationData(request);
assert.equal(data.materials.length, 58);
assert(data.user_utterances.some(entry => entry.text.includes("不要强调建筑")));
assert(!data.user_utterances.some(entry => entry.text === "Architecture is important"));
assert.equal(data.history.length, 50);
assert(!JSON.stringify(data.history).includes("不属于职位概况的回复"));
stores.job_conversation_messages.push({role:"USER",conversation_id:"job-a",turn_id:"turn-a",text:"卡片 A 的问题"}, {role:"ASSISTANT",conversation_id:"job-a",turn_id:"turn-a",text:"卡片 A 的原始回答"}, {role:"USER",conversation_id:"job-b",turn_id:"turn-b",text:"卡片 B 的问题"});
const card = await Context.conversationData({...request, conversation:{conversation_id:"job-a"}});
assert.deepEqual(card.history, [{human:"卡片 A 的问题",assistant:"卡片 A 的原始回答"}]);
await assert.rejects(Context.conversationData({ ...request, context: { personal_context: { source_token: "b".repeat(64) } } }), /CONTEXT_CHANGED/);
assert.equal(closed, 3); assert.equal(writes, 0);
const original = (id, type) => ({ contract_id:"ariadne-source-document-v1",source_document_id:id,material_type:type,filename:`${id}.pdf`,mime_type:"application/pdf",content_hash:`sha256:${"d".repeat(64)}`,local_reference:"stored" });
stores.source_documents = [original("resume", "CANDIDATE"), original("job-a-source", "JOB"), original("job-b-source", "JOB"), {source_document_id:"raw-source-payload-v1::resume",file_blob:"not metadata"}];
snapshot.confirmed_manifest.at(-1).source_ids = ["resume", "not-available", "resume"];
stores.job_context_revisions = [
  {context_id:"job-a",provenance:{source_document_ids:["job-a-source"]}},
  {context_id:"job-b",provenance:{source_document_ids:["job-b-source"]}},
];
const scopedFiles = await Context.conversationData({...request, runtime_snapshot:{operation:"JOB_DISCUSSION_TURN",execution_settings:{scope:"job-a"}}, observation:{job_context_id:"job-a"}});
assert.deepEqual(scopedFiles.files.map(entry=>entry.source_document_id), ["resume", "job-a-source"], "shared resume plus current job, no other job originals");
assert.deepEqual(scopedFiles.material_sources["confirmed-candidate-58"], ["resume"], "source links use the material manifest, deduplicated and restricted to available personal originals");
const personalFiles = await Context.conversationData({...request, runtime_snapshot:{operation:"PERSONAL_UNDERSTANDING_TURN"}});
assert.deepEqual(personalFiles.files.map(entry=>entry.source_document_id), ["resume"]);
assert.deepEqual((await Context.conversationData(request)).files.map(entry=>entry.source_document_id), ["resume","job-a-source","job-b-source"], "cross-job dialogue can read saved originals even before card analysis");
assert(!JSON.stringify(scopedFiles.files).includes("file_blob"), "catalog carries metadata only");
globalThis.location = {search:"?file=resume"};
const focused = await Context.conversationData({...request,runtime_snapshot:{operation:"PERSONAL_UNDERSTANDING_TURN"}});
assert.equal(focused.files.filter(file=>file.selected).length,1);
assert.equal(focused.files.find(file=>file.selected).source_document_id,"resume");
globalThis.location.search="?file=job-b-source";
await assert.rejects(Context.conversationData({...request,runtime_snapshot:{operation:"PERSONAL_UNDERSTANDING_TURN"}}),/REFERENCE_FILE_UNAVAILABLE/);
delete globalThis.location;
console.log("Complete evidence, cross-surface Human guidance, scoped long-history reads, retries and version guards PASS");
