import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { evidenceFixture, newJob } from "./helpers/job-evidence-fixture.mjs";

const require = createRequire(import.meta.url);
const Evidence = require("../public/job-evidence-domain.js");
const Job = require("../public/job-context-domain.js");
const Cards = require("../public/candidate-card-repository.js");
const Database = require("../public/content-document.js");
const { serialize } = require("../public/content-database.js");
const read = ({ db, job }) => Evidence.read(db, job.context_id);
const choice = (state, id) => state.candidates.choices.find(c => c.card.item === id);
const action = { type: "action", text: "找到用户访谈结论", gap_type: "EVIDENCE_GAP", requirement_id: "req-0" };
const link = (state, id = "b") => ({ type: "link", requirement_id: "req-0", identity: choice(state, id).identity });
const store = "job_plan_revisions";

// Node 22 structuredClone(File) produces a Blob without the filename or
// lastModified. Snapshot every map entry and the complete file payload instead.
function otherDomains(db) {
  return serialize([...db.records].filter(([name]) => name !== store)
    .map(([name, records]) => [name, [...records]]));
}

{
  const f = await evidenceFixture();
  const state = await read(f);
  const [first, second] = state.jobs[0].rows;
  assert.equal(first.findings[0].gap_type, "EVIDENCE_GAP");
  assert.equal(first.evidence.size, 0);
  assert.equal(second.evidence.size, 1);
  assert.equal(state.jobs[0].recommendations.length, 1);
  assert.equal(Evidence.related(state, f.revision.context_id, "a")[0].row.number, 2);
  assert.equal(Evidence.related(state, "other", "a").length, 0);
  assert.equal([...second.evidence.values()][0].record.layer, "confirmed");
  assert.equal([...second.evidence.values()][0].record.source_ids[0], f.a.grounding_refs[0].source_document_id);
  assert.equal(f.db.records.get(store).size, 0, "reading suggestions does not save them");
  const chat = { ...f.record, analysis_id: "ordinary", created_at: "2026-12-29T03:00:00Z", output: {} };
  f.db.records.get("job_analyses").set(chat.analysis_id, chat);
  assert.equal((await read(f)).jobs[0].recommendations.length, 1, "unrelated chat does not erase analysis");
  for (const invalidate of [
    record => record.candidate_observation.aggregate_fingerprint = "different",
    record => record.candidate_observation.confirmed_manifest.reverse(),
    record => record.candidate_observation.provider_view.confirmed.reverse(),
    record => record.job_observation.revision_id = "older",
    record => record.job_observation.authority = "NON_AUTHORITATIVE_WORKING_MODEL",
    record => record.job_observation.followup = { application_revision: 1, journal_fingerprint: "[]" },
    record => record.job_observation.context_id = "other",
    record => record.status = "FAILED",
    record => record.authority = "UNVERIFIED",
  ]) {
    const copy = structuredClone(f.record);
    invalidate(copy);
    f.db.records.get("job_analyses").set(copy.analysis_id, copy);
    const changed = await read(f);
    assert.equal(changed.jobs[0].recommendations.length, 0);
    assert.equal(Evidence.related(changed, f.revision.context_id, "a").length, 0);
  }
  const unknown = structuredClone(f.record);
  unknown.output.fit_findings[0].candidate_refs = ["confirmed-candidate-999"];
  f.db.records.get("job_analyses").set(unknown.analysis_id, unknown);
  assert.equal((await read(f)).jobs[0].rows[1].evidence.size, 0, "a dangling citation cannot point at a real card");
}

{
  const f = await evidenceFixture({ analysis: false }), state = await read(f);
  const before = await otherDomains(f.db);
  await assert.rejects(Evidence.save(f.db, state, { ...link(state), identity: "unrelated" }), /CONFLICT/);
  await assert.rejects(Evidence.save(f.db, state, { ...link(state), requirement_id: "unknown" }), /CONFLICT/);
  const saved = await Evidence.save(f.db, state, link(state));
  assert.equal(saved.links.length, 1);
  assert.equal(saved.version, 1);
  await assert.rejects(Evidence.save(f.db, state, action), /CONFLICT/, "an old tab cannot overwrite this revision");
  const active = await read(f);
  await assert.rejects(Evidence.save(f.db, active, link(active)), /DUPLICATE/);
  assert.equal(Evidence.related(active, f.revision.context_id, "b")[0].evidence.changed, false);
  const next = await Evidence.save(f.db, active, action);
  assert.equal(next.previous_plan_id, saved.plan_id);
  const task = next.actions[0].action_id;
  const current = await read(f);
  await assert.rejects(Evidence.save(f.db, current, action), /DUPLICATE/);
  for (const invalid of [{ text: "   " }, { gap_type: "NO_MATCH" }, { text: "x".repeat(Evidence.MAX_TEXT + 1) }]) {
    await assert.rejects(Evidence.save(f.db, current, { ...action, ...invalid }), /INVALID/);
  }
  for (const done of [true, false, true]) {
    const update = await Evidence.save(f.db, await read(f), { type: "check", done, id: task });
    assert.equal(update.actions[0].done, done);
  }
  const text = "证据\n**Markdown** & <script>raw text</script>";
  const updated = await Evidence.save(f.db, await read(f), { ...action, gap_type: "PRESENTATION_GAP", text, id: task });
  assert.equal(updated.actions[0].text, text);
  assert.equal(updated.actions[0].done, true);
  assert.deepEqual(Database.unpack(store, "plan_id", Database.pack(store, "plan_id", updated)), updated);
  assert.equal((await Evidence.save(f.db, await read(f), { type: "remove", id: task })).actions.length, 0);
  assert.equal((await Evidence.save(f.db, await read(f), { type: "unlink", id: saved.links[0].link_id })).links.length, 0);
  assert.equal(f.db.records.get(store).size, 8);
  assert.deepEqual(f.db.records.get(store).get(saved.plan_id), saved, "old versions remain intact");
  assert.deepEqual(await otherDomains(f.db), before, "no plan operation mutates other domains");
}

{
  const f = await evidenceFixture(), state = await read(f);
  await Evidence.save(f.db, state, link(state));
  const previous = await read(f);
  const updated = await Cards.saveCard(f.db, { current_revision: f.revision, item_id: "b",
    item: { ...f.b, summary: "更新后的访谈" }, working_model: f.working });
  await assert.rejects(Evidence.save(f.db, previous, link(previous, "a")), /PERSONAL_CONTEXT_CHANGED|CONFLICT/);
  const revised = await read(f);
  assert.equal(revised.jobs[0].outdated, true);
  assert.equal(revised.jobs[0].rows[1].evidence.size, 0);
  assert.equal(Evidence.related(revised, f.revision.context_id, "b")[0].evidence.changed, true);
  const checked = await Evidence.save(f.db, revised, link(revised));
  assert.equal(checked.links.length, 1, "reconfirming updates the revision without duplicating the link");
  assert.equal(Evidence.related(await read(f), f.revision.context_id, "b")[0].evidence.changed, false);
  const removed = Cards.removalRecord(updated.revision, "b");
  f.db.records.get("candidate_context_lifecycle").set(removed.lifecycle_id, removed);
  const after = await read(f);
  assert.equal(after.jobs[0].orphaned.length, 1);
  assert.equal(Evidence.related(after, f.revision.context_id, "b").length, 0);
}

{
  const f = await evidenceFixture(), state = await read(f);
  await Evidence.save(f.db, state, link(state));
  await Evidence.save(f.db, await read(f), action);
  const other = newJob("second");
  f.db.records.get("job_context_revisions").set(other.revision.revision_id, other.revision);
  const all = await Evidence.read(f.db);
  assert.equal(all.jobs.length, 2);
  assert.equal(Evidence.related(all, f.revision.context_id, "b").length, 1, "identical wording in another job is not a link");
  const current = await read(f);
  const update = changes => {
    const proposal = Job.directEditProposal(f.job, changes);
    f.job = Job.reviewOutcome({ proposal, decision: "CONFIRM", current_revision: f.job }).revision;
    f.db.records.get("job_context_revisions").set(f.job.revision_id, f.job);
  };
  update({ requirements: [...f.job.payload.requirements].reverse() });
  await assert.rejects(Evidence.save(f.db, current, { ...action, text: "stale" }), /CONFLICT/);
  const reordered = await read(f);
  assert.equal(Evidence.related(reordered, f.revision.context_id, "b")[0].row.number, 3);
  assert.equal(reordered.jobs[0].actions[0].row.number, 3);
  update({ requirements: f.job.payload.requirements.map(r => r.requirement_id === "req-0" ? { ...r, detail: "changed" } : r) });
  const edited = await read(f);
  assert.equal(edited.jobs[0].actions[0].row, undefined);
  assert.equal(edited.jobs[0].orphaned.length, 1, "even a reused ID cannot transfer a claim");
  await Job.persistRemoval(f.db, f.job);
  await assert.rejects(Evidence.save(f.db, edited, { ...action, text: "late" }), /CONFLICT/);
  assert.equal((await read(f)).jobs.length, 0);
}

console.log("Job evidence, AI provenance, reverse lookup, immutable plans, review, edits and conflict guards passed.");
