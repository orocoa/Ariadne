"use strict";

(function attach(root, factory) {
  const dependency = (name, file) => root[name] || (typeof module === "object" ? require(file) : null);
  const api = factory(
    dependency("AriadneJobIntelligenceContract", "../data/job_intelligence_contract_v1.json"),
    dependency("AriadneJobContext", "./job-context-domain.js"),
    dependency("AriadneJobCandidateContext", "./job-candidate-context-domain.js"),
    dependency("AriadneCurrentRecords", "./current-records-repository.js"),
    dependency("AriadneJobJournal", "./job-journal-domain.js"),
    dependency("AriadneCandidateState", "./candidate-state-domain.js")
  );
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AriadneJobEvidence = api;
}(globalThis, function createJobEvidence(Contract, Jobs, Candidate, Records, Journal, State) {
  const PLAN = "job_plan_revisions", VERSION = "ariadne-job-plan-v1";
  const JOB_STORES = ["job_context_revisions", "job_context_lifecycle", PLAN];
  const MAX_TEXT = 2000;
  const gaps = Object.freeze([...Contract.gap_types]);
  const ensure = (condition, code = "JOB_PLAN_INVALID") => { if (!condition) throw Error(code); };
  const nonempty = value => typeof value === "string" && !!value.trim();
  const unique = values => values.every(nonempty) && new Set(values).size === values.length;
  const requirementStamp = ({ requirement_id, detail, label }) => ({ requirement_id, detail, label });
  const isRequirement = r => r && [r.requirement_id, r.detail, r.label].every(nonempty);
  const matchRequirement = (a, b) => a?.requirement_id === b?.requirement_id && a?.detail === b?.detail && a?.label === b?.label;
  const byJob = (records, key) => records.filter(r => r.job_context_id === key);

  function validatePlan(plan) {
    ensure(plan?.contract_id === VERSION && plan.authority === "USER_JOB_PLAN" && nonempty(plan.job_context_id));
    ensure(nonempty(plan.plan_id) && nonempty(plan.job_revision_id) && Number.isSafeInteger(plan.version) && plan.version > 0);
    ensure(plan.version === 1 ? plan.previous_plan_id === null : nonempty(plan.previous_plan_id));
    ensure(Array.isArray(plan.links) && Array.isArray(plan.actions));
    ensure(unique(plan.links.map(link => link.link_id)) && unique(plan.actions.map(action => action.action_id)));
    for (const link of plan.links) {
      ensure(isRequirement(link.requirement) && nonempty(link.identity) && nonempty(link.semantic_hash));
      ensure(Array.isArray(link.source_ids) && link.source_ids.every(nonempty));
    }
    for (const action of plan.actions) {
      ensure(nonempty(action.text) && action.text.length <= MAX_TEXT && typeof action.done === "boolean");
      ensure(gaps.includes(action.gap_type) && (action.requirement === null || isRequirement(action.requirement)));
    }
    return plan;
  }

  function head(records, jobId) {
    const plan = Records.heads(PLAN, byJob(records[PLAN] || [], jobId))[0];
    return plan ? validatePlan(plan) : null;
  }

  // The model sees turn-local references, never the IDs of the user's cards.
  // Resolve them inside the exact observed manifests, never by title or rank.
  function catalogue(records, snapshot) {
    const cards = new Map(), identities = new Map(), references = new Map();
    for (const entry of Candidate.confirmedRecords(records)) {
      if (entry.item_id && entry.lineage.context_id) cards.set(entry.identity, { context: entry.lineage.context_id, item: entry.item_id });
    }
    for (const layer of ["confirmed", "working"]) {
      snapshot[layer + "_manifest"].forEach((entry, i) => {
        const content = snapshot.provider_view[layer][i];
        const record = { ...entry, layer, content, card: cards.get(entry.identity) || null };
        ensure(!identities.has(entry.identity) && !references.has(content.candidate_ref), "JOB_EVIDENCE_AMBIGUOUS");
        references.set(content.candidate_ref, record);
        identities.set(entry.identity, record);
      });
    }
    return { identities, references, choices: [...identities.values()].filter(r => r.card) };
  }

  function currentAnalysis(history, revision, snapshot, followup) {
    const analyses = history.filter(a => a.contract_id === Contract.job_analysis_version && a.status === "SUCCEEDED"
      && a.authority === "NON_AUTHORITATIVE_JOB_ANALYSIS" && a.job_observation?.context_id === revision.context_id
      && ["fit_findings", "gap_findings", "recommendations"].some(name => a.output?.[name]?.length))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const analysis = analyses.find(a => {
      const job = a.job_observation, candidate = a.candidate_observation;
      // A conversation may use journal text and application notes even when
      // the job fields have not changed. Never reuse findings after either edit.
      if (job.followup ? !State.same(job.followup, followup) : followup.application_revision || followup.journal_fingerprint !== "[]") return false;
      if (job.authority !== revision.authority || job.revision_id !== revision.revision_id || job.version !== revision.version
        || !Candidate.observationsMatch(candidate, snapshot)) return false;
      return ["confirmed", "working"].every(layer => {
        const saved = candidate[layer + "_manifest"], current = snapshot[layer + "_manifest"];
        return Array.isArray(saved) && saved.length === current.length && candidate.provider_view?.[layer]?.length === current.length
          && saved.every((entry, index) => entry.identity === current[index].identity && entry.semantic_hash === current[index].semantic_hash
            && State.same(entry.source_ids, current[index].source_ids)
            && candidate.provider_view[layer][index]?.candidate_ref === snapshot.provider_view[layer][index]?.candidate_ref);
      });
    });
    return { analysis, outdated: !analysis && analyses.length > 0 };
  }

  function projectJob(revision, plan, history, snapshot, candidates, followup) {
    const requirements = Jobs.validateJobPayload(revision.payload).requirements;
    ensure(unique(requirements.map(r => r.requirement_id)), "JOB_REQUIREMENT_AMBIGUOUS");
    const { analysis, outdated } = currentAnalysis(history, revision, snapshot, followup);
    const rows = requirements.map((requirement, i) => ({
      requirement, number: i + 1, findings: [], evidence: new Map(),
    }));
    const orphaned = [];
    for (const link of plan?.links || []) {
      const row = rows.find(r => matchRequirement(r.requirement, link.requirement));
      const record = candidates.identities.get(link.identity);
      if (!row || !record?.card) { orphaned.push(link); continue; }
      const changed = record.semantic_hash !== link.semantic_hash || !State.same(link.source_ids, record.source_ids);
      row.evidence.set(link.identity, { record, link, changed, suggested: false });
    }
    const output = analysis?.output;
    const rowByRef = new Map(rows.map(row => ["job-requirement-" + row.number, row]));
    for (const finding of [...(output?.fit_findings || []), ...(output?.gap_findings || [])]) {
      const row = rowByRef.get(finding.requirement_ref);
      if (!row || !nonempty(finding.explanation) || !Array.isArray(finding.candidate_refs)
        || !(gaps.includes(finding.gap_type) || Contract.fit_assessments.includes(finding.assessment))) continue;
      const cited = finding.candidate_refs.map(ref => candidates.references.get(ref));
      if (cited.some(record => !record)) continue;
      row.findings.push(finding);
      for (const record of cited) {
        const evidence = row.evidence.get(record.identity) || { record };
        row.evidence.set(record.identity, { ...evidence, suggested: true });
      }
    }
    const actions = (plan?.actions || []).map(action => ({
      ...action, row: rows.find(row => matchRequirement(row.requirement, action.requirement)),
    }));
    const recommendations = (output?.recommendations || []).filter(entry => nonempty(entry?.text));
    return { revision, plan, rows, orphaned, actions, recommendations, outdated };
  }

  async function read(db, jobId = null) {
    const scope = jobId ? {
      job_context_revisions: { context_id: jobId }, job_context_lifecycle: { context_id: jobId },
      job_plan_revisions: { job_context_id: jobId },
      applications: { job_context_id: jobId }, job_journal_entries: { job_context_id: jobId },
    } : {};
    const records = await Records.read(db, [...JOB_STORES, "applications", Journal.STORE, ...Candidate.READ_STORES], scope);
    const revisions = Jobs.activeRevisions(records.job_context_revisions, records.job_context_lifecycle);
    const snapshot = await Candidate.buildSnapshot(records);
    const candidates = catalogue(records, snapshot);
    const where = jobId ? { job_context_id: jobId } : { candidate_fingerprint: snapshot.aggregate_fingerprint };
    const history = !revisions.length ? [] : db.getRecords ? await db.getRecords("job_analyses", { where })
      : await Records.getAll(db, "job_analyses");
    const jobs = revisions.map(revision => {
      const id = revision.context_id;
      const followup = {
        application_revision: byJob(records.applications, id)[0]?.revision || 0,
        journal_fingerprint: Journal.fingerprint(byJob(records[Journal.STORE], id).filter(entry => !entry.deleted_at)),
      };
      return projectJob(revision, head(records, id), history, snapshot, candidates, followup);
    });
    return { jobs, candidates, snapshot, sources: records.source_documents, workspace: db.workspace };
  }

  function related(state, context, item) {
    const links = [];
    for (const job of state.jobs) for (const row of job.rows) {
      for (const evidence of row.evidence.values()) {
        if (evidence.record.card?.context === context && evidence.record.card.item === item) {
          links.push({ job: job.revision, row, evidence });
        }
      }
    }
    return links;
  }

  function nextPlan(state, change) {
    ensure(state.jobs.length === 1, "JOB_PLAN_CONFLICT");
    const { plan: base, revision, rows } = state.jobs[0];
    const now = new Date().toISOString();
    const links = [...(base?.links || [])], actions = [...(base?.actions || [])];
    const row = rows.find(entry => entry.requirement.requirement_id === change.requirement_id);
    ensure(!change.requirement_id || row, "JOB_PLAN_CONFLICT");
    const requirement = row ? requirementStamp(row.requirement) : null;
    if (change.type === "link") {
      const record = state.candidates.identities.get(change.identity);
      ensure(record?.card && row, "JOB_PLAN_CONFLICT");
      const current = row.evidence.get(record.identity);
      ensure(!current?.link || current.changed, "JOB_PLAN_DUPLICATE");
      const link = { requirement, identity: record.identity, semantic_hash: record.semantic_hash, source_ids: [...record.source_ids],
        link_id: current?.link?.link_id || crypto.randomUUID(), updated_at: now };
      if (current?.link) links[links.indexOf(current.link)] = link;
      else links.push(link);
    } else if (change.type === "unlink") {
      const index = links.findIndex(entry => entry.link_id === change.id);
      ensure(index >= 0, "JOB_PLAN_CONFLICT");
      links.splice(index, 1);
    } else if (change.type === "action") {
      const index = actions.findIndex(entry => entry.action_id === change.id);
      ensure(!change.id || index >= 0, "JOB_PLAN_CONFLICT");
      ensure(nonempty(change.text) && change.text.trim().length <= MAX_TEXT, "JOB_PLAN_TEXT_INVALID");
      const action = { action_id: change.id || crypto.randomUUID(), text: change.text.trim(), gap_type: change.gap_type,
        requirement, done: actions[index]?.done || false, updated_at: now };
      ensure(!actions.some(old => old.action_id !== action.action_id && old.text === action.text
        && old.gap_type === action.gap_type && matchRequirement(old.requirement, action.requirement)), "JOB_PLAN_DUPLICATE");
      if (change.id) actions[index] = action;
      else actions.push(action);
    } else {
      const index = actions.findIndex(entry => entry.action_id === change.id);
      ensure(index >= 0, "JOB_PLAN_CONFLICT");
      if (change.type === "remove") actions.splice(index, 1);
      else {
        ensure(change.type === "check" && typeof change.done === "boolean");
        actions[index] = { ...actions[index], done: change.done, updated_at: now };
      }
    }
    return validatePlan({
      contract_id: VERSION, plan_id: crypto.randomUUID(), previous_plan_id: base?.plan_id || null, version: (base?.version || 0) + 1,
      job_context_id: revision.context_id, job_revision_id: revision.revision_id, authority: "USER_JOB_PLAN", links, actions, created_at: now,
    });
  }

  async function save(db, state, change) {
    ensure(state.workspace === db.workspace, "JOB_PLAN_CONFLICT");
    const plan = nextPlan(state, change);
    const guard = change.type === "link" ? Candidate.transactionStores(state.snapshot, db) : [];
    const tx = db.transaction([...JOB_STORES, ...guard], "readwrite");
    const operation = new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve(plan);
      tx.onabort = tx.onerror = () => reject(tx.error || Error("JOB_PLAN_CONFLICT"));
      const records = {};
      for (const name of JOB_STORES) {
        const read = tx.objectStore(name).getAll();
        read.onsuccess = () => {
          records[name] = read.result;
          if (Object.keys(records).length !== JOB_STORES.length) return;
          try {
            const job = Jobs.activeRevisions(records.job_context_revisions, records.job_context_lifecycle)
              .find(r => r.context_id === plan.job_context_id);
            const current = head(records, plan.job_context_id);
            ensure(job?.revision_id === plan.job_revision_id && (current?.plan_id || null) === plan.previous_plan_id, "JOB_PLAN_CONFLICT");
            tx.objectStore(PLAN).add(plan);
          } catch (error) { reject(error); tx.abort(); }
        };
      }
    });
    await Promise.all([operation, ...(guard.length ? [Candidate.assertSnapshotInto(tx, state.snapshot, guard)] : [])]);
    return plan;
  }

  return Object.freeze({ gaps, MAX_TEXT, read, related, save, nextPlan, validatePlan });
}));
