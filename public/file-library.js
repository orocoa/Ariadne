"use strict";
// Original-file controls live inside personal/job cards, never a separate library.
window.AriadneCardFiles = (() => {
  const Library = window.AriadneFileLibrary, Raw = window.AriadneRawSourceStorage;
  const generations = new WeakMap();
  let dialog, previewUrl, generation = 0;
  const text = (tag, value, className) => { const node = document.createElement(tag); node.textContent = value; if (className) node.className = className; return node; };
  async function metadata() {
    const db = await window.AriadneTruthPersistence.openDatabase();
    try { return await Library.metadata(db, "source_documents"); } finally { db.close(); }
  }
  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement("dialog"); dialog.className = "file-dialog file-preview"; dialog.id = "card-file-preview";
    dialog.setAttribute("aria-labelledby", "card-file-title");
    dialog.innerHTML = '<header class="v1-edit-actions"><h2 id="card-file-title"></h2><button type="button" class="v1-edit-text-action" data-close>关闭</button></header><div class="file-preview-content"></div><footer class="v1-edit-actions"></footer><p class="v1-inline-message" role="status"></p>';
    dialog.querySelector("[data-close]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => { generation++; if (previewUrl) URL.revokeObjectURL(previewUrl); previewUrl = null; dialog.querySelector(".file-preview-content").replaceChildren(); dialog.querySelector("footer").replaceChildren(); });
    document.body.append(dialog); return dialog;
  }
  async function preview(row, { detail = false, viewOnly = false } = {}) {
    const surface = ensureDialog(), current = ++generation;
    if (previewUrl) URL.revokeObjectURL(previewUrl); previewUrl = null;
    surface.querySelector("h2").textContent = row.filename;
    const content = surface.querySelector(".file-preview-content"), footer = surface.querySelector("footer"), status = surface.querySelector("[role=status]");
    content.textContent = "正在读取原件…"; footer.replaceChildren(); status.textContent = ""; status.classList.remove("error");
    const personal = row.material_type === "CANDIDATE";
    const destination = detail ? new URL(location.href) : new URL("/personal-understanding.html", location.origin);
    destination.searchParams.set("file", row.id);
    if (!viewOnly && (personal || detail)) {
      const use = text("a", "用于对话", "v1-detail-edit-button"); use.href = destination.pathname + destination.search; footer.append(use);
    } else if (!viewOnly) {
      const organize = text("a", "整理职位", "v1-detail-edit-button"); organize.href = "/jd-import.html?source=" + encodeURIComponent(row.id); footer.append(organize);
    }
    if (personal && !detail && !viewOnly) {
      const organize = text("a", "整理资料", "v1-detail-edit-button"); organize.href = "/personal-import.html?source=" + encodeURIComponent(row.id); footer.append(organize);
    }
    surface.showModal();
    let db;
    try {
      db = await window.AriadneTruthPersistence.openDatabase();
      const resolved = await Raw.resolveRawSource(db, row.source);
      if (current !== generation) return;
      let view;
      if (["image/png", "image/jpeg"].includes(row.source.mime_type)) {
        previewUrl = URL.createObjectURL(resolved.blob); view = document.createElement("img"); view.src = previewUrl; view.alt = row.filename;
      } else if (row.source.mime_type === "application/pdf") {
        previewUrl = URL.createObjectURL(resolved.blob); view = document.createElement("object"); view.type = "application/pdf"; view.data = previewUrl; view.setAttribute("aria-label", row.filename); view.textContent = "当前环境无法预览 PDF，可下载原件查看。";
      } else if (["text/plain", "text/markdown"].includes(row.source.mime_type)) {
        view = text("pre", await resolved.blob.text()); if (current !== generation) return;
      } else { view = text("p", "Word 原件已保存，可下载后打开。"); }
      content.replaceChildren(view);
      const download = text("button", "下载原件", "v1-edit-text-action"); download.type = "button";
      download.addEventListener("click", () => {
        const url = URL.createObjectURL(resolved.blob), link = document.createElement("a"); link.href = url; link.download = row.filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      }); footer.append(download);
    } catch (error) {
      if (current === generation) { content.replaceChildren(); status.textContent = "原件读取失败，请检查本机文件后重试。"; status.classList.add("error"); }
    } finally { db?.close(); }
  }
  async function mountSources(host, ids, sourceRecords) {
    if (!host) return;
    const section = host.closest(".v1-detail-block"); section.hidden = true;
    if (!ids.length) return;
    const list = document.createElement("div"); list.className = "card-source-files v1-edit-actions"; host.append(list);
    try {
      const rows = Library.entries(sourceRecords ?? await metadata()), byId = new Map(rows.map(row => [row.id, row]));
      for (const id of [...new Set(ids)]) {
        const row = byId.get(id); if (!row) continue;
        const button = text("button", row.filename, "v1-edit-text-action"); button.type = "button"; button.setAttribute("aria-label", "查看原件 " + row.filename);
        button.addEventListener("click", () => preview(row, { detail: true })); list.append(button);
      }
      section.hidden = !list.childElementCount;
    } catch (error) { list.textContent = "原件目录读取失败，请刷新重试。"; section.hidden = false; }
  }
  async function mountLibrary(grid, type, revisions, sourceRecords) {
    const current = (generations.get(grid) || 0) + 1; generations.set(grid, current);
    const records = sourceRecords ?? await metadata(); if (generations.get(grid) !== current || !grid.isConnected) return;
    const names = new Map();
    if (type === "JOB") {
      for (const option of Raw.archiveOptions(records, type)) {
        for (const id of option.source_ids) names.set(id,
          !names.has(id) && option.source_ids.length === 1 ? option.display_name : "");
      }
    }
    for (const row of Library.unorganized(records, type, revisions)) {
      const title = names.get(row.id) || row.filename;
      const article = document.createElement("article"); article.className = "v1-library-card";
      const button = document.createElement("button"); button.type = "button"; button.className = "v1-candidate-card card-source-card" + (type === "JOB" ? " job" : ""); button.dataset.sourceOnly = "";
      button.setAttribute("aria-label", "查看原件 " + title);
      const top = document.createElement("div"); top.className = "v1-card-top"; top.append(text("span", Library.CATEGORIES[row.category], "v1-type-chip"));
      button.append(top, text("h3", title), text("p", "已保存原件", "personal-meta"));
      button.addEventListener("click", () => preview(row)); article.append(button); grid.append(article);
    }
  }
  window.addEventListener("pagehide", () => { generation++; if (previewUrl) URL.revokeObjectURL(previewUrl); }, { once: true });
  return Object.freeze({ mountSources, mountLibrary, preview });
})();
