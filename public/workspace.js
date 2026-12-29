"use strict";
(function () {
  const Truth = window.AriadneTruthPersistence;
  const FileLibrary = window.AriadneFileLibrary;
  const Demo = window.JobRadarV1Demo;
  const LocalCandidateReview = window.AriadneLocalCandidateReview;
  const JobContext = window.AriadneJobContext;
  const LocalJobLifecycle = window.AriadneLocalJobLifecycle;
  const byId = id => document.getElementById(id);
  const navigation = window.AriadnePageNavigation.create({ page: "workspace" });
  const { playPendingCardReturn } = navigation;
  navigation.installMiniSidebar();
  navigation.installMenuBehavior();
  navigation.installDetailCardOverlay();
  navigation.installCardPageTransitions();
  async function readWorkspaceCounts() {
    const database = await Truth.openDatabase();
    try {
      const names = ["candidate_context_revisions", "candidate_context_lifecycle", Demo.DEMO_STORES.candidates,
        "job_context_revisions", "job_context_lifecycle", Demo.DEMO_STORES.jobs].filter(name => database.objectStoreNames.contains(name));
      const records = await new Promise((resolve, reject) => {
        if (!names.length) { resolve({}); return; }
        const values = {}, transaction = database.transaction(names, "readonly");
        for (const name of names) {
          const read = transaction.objectStore(name).getAll();
          read.onsuccess = () => { values[name] = read.result; };
        }
        transaction.oncomplete = () => resolve(values);
        transaction.onerror = transaction.onabort = () => reject(transaction.error || Error("workspace_count_read_failed"));
      });
      const candidates = LocalCandidateReview.activeConfirmedRevisions(records.candidate_context_revisions || [], records.candidate_context_lifecycle || []);
      const jobs = JobContext.activeRevisions(records.job_context_revisions || [], records.job_context_lifecycle || []);
      const canonicalIds = new Set(jobs.map(job => job.context_id));
      const removed = new Set((records.job_context_lifecycle || []).map(entry => entry.context_id));
      const legacyJobs = LocalJobLifecycle.libraryJobs(records[Demo.DEMO_STORES.jobs] || []);
      const files = await FileLibrary.metadata(database, "source_documents");
      return {
        candidateCount: candidates.reduce((count, revision) => count + (revision.payload.items || []).length, 0) + (records[Demo.DEMO_STORES.candidates] || []).length
          + FileLibrary.unorganized(files, "CANDIDATE", records.candidate_context_revisions || []).length,
        jobCount: jobs.length + legacyJobs.filter(job => !canonicalIds.has(job.job_context_id) && !removed.has(job.job_context_id)).length
          + FileLibrary.unorganized(files, "JOB", records.job_context_revisions || []).length,
      };
    } finally { database.close(); }
  }

  async function initWorkspace() {
    try {
      const { candidateCount, jobCount } = await readWorkspaceCounts();
      byId("workspace-personal-count").textContent = candidateCount ? `${candidateCount} 张资料卡片` : "尚未添加";
      byId("workspace-job-count").textContent = jobCount ? `${jobCount} 张职位卡片` : "尚未添加";
    } catch (error) {
      byId("workspace-personal-count").textContent = "暂时无法读取";
      byId("workspace-job-count").textContent = "暂时无法读取";
      throw error;
    }
    window.requestAnimationFrame(playPendingCardReturn);
  }

  initWorkspace().catch(error => {
    const message = document.querySelector(".v1-inline-message");
    if (message) { message.textContent = `页面初始化失败：${window.AriadneContentDatabase?.errorCopy(error) || error.message}`; message.classList.add("error"); }
  });
}());
