import { createRequire } from "node:module";
import { fixture, source, item, proposal } from "./candidate-card-fixture.mjs";

const require = createRequire(import.meta.url);
const Truth = require("../../public/truth-persistence-domain.js");
const Job = require("../../public/job-context-domain.js");
const Raw = require("../../public/raw-source-storage-domain.js");
const Candidate = require("../../public/job-candidate-context-domain.js");
const Manifest = require("../../data/job_intelligence_contract_v1.json");
const created_at = "2026-12-29T01:00:00Z";

export function newJob(id = "ux", title = "用户研究员") {
  const source_document_id = "synthetic-job-source-" + id;
  const requirements = [
    ["访谈", "独立组织用户访谈，并整理研究洞察。"],
    ["原型", "使用交互原型验证设计方案。"],
    ["协作", "向跨职能团队清楚地解释研究结果。"],
  ].map(([label, detail], i) => ({ requirement_id: "req-" + i, label, detail, content_origin: "MODEL_PROPOSED",
    grounding_refs: [{ source_document_id, location: "line " + (i + 1), excerpt_or_reference: detail }] }));
  const input = Truth.validateProposal({ ...proposal, proposal_id: id, proposal_type: "JOB_CONTEXT", source_document_ids: [source_document_id],
    payload: { contract_id: Job.PAYLOAD_CONTRACT, title, company: "纸间工作室", location: "广州", summary: "负责纸艺工作坊的体验研究与测试。",
      requirements, source_document_ids: [source_document_id], source_url: null, source_availability: "STRUCTURED_ONLY",
      field_provenance: Object.fromEntries(Job.EDITABLE_FIELDS.map(field => [field, "MODEL_PROPOSED"])), uncertainties: [] },
    grounding_refs: requirements.flatMap(r => r.grounding_refs), warnings: ["model_generated_non_authoritative"] });
  return Job.reviewOutcome({ proposal: input, decision: "CONFIRM", reviewed_at: created_at });
}

export async function evidenceFixture({ analysis = true } = {}) {
  const a = { ...item("a"), title: "纸风车", category: "作品", subtitle: "交互原型", time: "2026",
    summary: "用纸面原型观察折叠方式对操作的影响。",
    facts: [{ fact_id: "f1", label: "角色", value: "交互设计" }, { fact_id: "f2", label: "产出", value: "纸面原型" }] };
  const b = { ...item("b"), title: "工作坊访谈", category: "调研", summary: "整理四次访谈记录，归纳折纸工具的使用障碍。" };
  const { db, working, revision } = await fixture([a, b]);
  const file = new File(["# 纸风车\n\n" + a.summary + "\n" + b.summary], "纸风车研究.md", { type: "text/markdown" });
  const doc = Truth.validateSourceDocument({ contract_id: "ariadne-source-document-v1", source_document_id: source, source_type: "MARKDOWN",
    filename: file.name, label: null, mime_type: file.type, content_hash: await Raw.sha256Blob(file), created_at, material_type: "CANDIDATE",
    local_reference: Raw.localReferenceFor(source), batch_id: null, provenance: {}, authority: Truth.AUTHORITY.source });
  db.records.get("source_documents").set(source, doc);
  const payload = Raw.payloadEnvelopeFor(doc, file, created_at);
  db.records.get("source_documents").set(payload.source_document_id, payload);
  const job = newJob();
  db.records.get("job_context_revisions").set(job.revision.revision_id, job.revision);
  db.records.get("context_proposals").set(job.proposal.proposal_id, job.proposal);
  const snapshot = await Candidate.buildSnapshotFromDatabase(db);
  const ref = snapshot.provider_view.confirmed.find(entry => entry.title === a.title).candidate_ref;
  const record = {
    contract_id: Manifest.job_analysis_version, status: "SUCCEEDED", authority: "NON_AUTHORITATIVE_JOB_ANALYSIS",
    created_at, analysis_id: "synthetic-analysis", conversation_id: "synthetic-history",
    job_observation: { context_id: job.revision.context_id, revision_id: job.revision.revision_id, version: 1, authority: job.revision.authority },
    candidate_observation: structuredClone(snapshot),
    output: {
      fit_findings: [{ requirement_ref: "job-requirement-2", candidate_refs: [ref], assessment: "PARTIALLY_SUPPORTED",
        explanation: "纸风车项目有原型记录。", uncertainty: "还不清楚观察结果如何影响最终方案。" }],
      gap_findings: [{ requirement_ref: "job-requirement-1", candidate_refs: [], gap_type: "EVIDENCE_GAP",
        explanation: "目前仅记录了访谈整理工作，是否独立主持仍待确认。", clarification_needed: true }],
      recommendations: [{ kind: "PROJECT_IMPROVEMENT", text: "核对访谈记录，注明自己实际承担的环节。", evidence_state: "MISSING_EVIDENCE" }],
    },
  };
  if (analysis) db.records.get("job_analyses").set(record.analysis_id, record);
  return { db, job: job.revision, record, revision, working, a, b };
}
