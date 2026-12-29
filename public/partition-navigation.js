"use strict";
(async function () {
  const pane = document.querySelector(".v1-conversation-pane, .personal-dialogue");
  if (!pane || document.getElementById("partition-navigation")) return;
  const nav = document.createElement("nav"); nav.id = "partition-navigation"; nav.className = "partition-navigation"; nav.setAttribute("aria-label", "对话分区");
  const details = document.createElement("details"), summary = document.createElement("summary"), list = document.createElement("div");
  const page = document.body.dataset.v1Page;
  summary.textContent = page === "personal-understanding" ? "个人对话" : page === "job-overview" ? "跨岗位对话" : page === "candidate-detail" ? "当前资料" : "当前岗位";
  list.className = "partition-options";
  details.append(summary, list);
  nav.append(details); pane.prepend(nav);
  function link(text, url, current = false) {
    const a = document.createElement("a"); a.textContent = text; a.href = url; a.target = "_top";
    if (current) a.setAttribute("aria-current", "page"); list.append(a);
  }
  link("个人对话", "/personal-understanding.html", page === "personal-understanding");
  link("跨岗位对话", "/job-overview.html", page === "job-overview");
  try {
    const db = await window.AriadneTruthPersistence.openDatabase();
    try {
      const Job = window.AriadneJobContext;
      const selectedFile = new URLSearchParams(location.search).get("file");
      if (selectedFile) {
        const records = await window.AriadnePersonalMemory.getAll(db, "source_documents");
        const selected = records.find(record => record.contract_id === "ariadne-source-document-v1" && record.source_document_id === selectedFile );
        const reference = document.createElement("div"); reference.className = "partition-reference";
        const text = document.createElement("span"); text.textContent = selected ? `参考原件：${selected.filename}` : "参考原件已不可用，请重新选择";
        const remove = document.createElement("button"); remove.type = "button"; remove.className = "v1-edit-text-action"; remove.textContent = "取消引用";
        remove.addEventListener("click", () => { const url = new URL(location.href); url.searchParams.delete("file"); history.replaceState(null, "", url); reference.remove(); });
        reference.append(text, remove); nav.after(reference);
      }
      if (Job) {
        const { job_context_revisions: revisions, job_context_lifecycle: lifecycle } = await Job.currentRecords(db);
        const current = new URLSearchParams(location.search).get("job");
        for (const job of Job.activeRevisions(revisions, lifecycle)) {
          const title = [job.payload.company, job.payload.title].filter(Boolean).join(" · ");
          link(title, "/job-detail.html?job=" + encodeURIComponent(job.context_id), current === job.context_id);
          if (current === job.context_id) summary.textContent = title;
        }
      }
      const Demo = window.JobRadarV1Demo, Lifecycle = window.AriadneLocalJobLifecycle;
      if (Demo && Lifecycle) {
        const jobs = Lifecycle.libraryJobs(await Demo.getAll(Demo.DEMO_STORES.jobs));
        const existing = new Set([...list.querySelectorAll("a")].map(a => new URL(a.href).searchParams.get("job")));
        for (const job of jobs) if (!existing.has(job.job_context_id)) link([job.company, job.title].filter(Boolean).join(" · "), "/job-detail.html?job=" + encodeURIComponent(job.job_context_id));
      }
    } finally { db.close(); }
    link("添加岗位", "/jd-import.html"); link("全部岗位", "/jd.html");
  } catch (error) { link("查看岗位库", "/jd.html"); }
  document.addEventListener("click", event => { if (!details.contains(event.target)) details.open = false; });
  details.addEventListener("keydown", event => { if (event.key === "Escape") { details.open = false; summary.focus(); } });
}());
