"use strict";

// Manual edits live in the versioned unsent-draft store, separate from the
// model's Working objects, conversations and explicitly confirmed revisions.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AriadneDetailEdit = api;
}(globalThis, function (root) {
  const CONTRACT = "ariadne-card-edit-draft-v1";
  const DATABASE = "ariadne-composer-drafts-v1";
  const fields = {
    candidate: { title: "标题", category: "分类标签", subtitle: "组织 / 副标题", time: "日期", summary: "摘要", facts: "事实" },
    job: { title: "职位名称", company: "公司", location: "地点", summary: "摘要", requirements: "任职要求" },
  };
  const normalize = value => String(value ?? "").replace(/\r\n?/g, "\n").trim();
  function textFields(kind, record) {
    return Object.fromEntries(Object.keys(fields[kind]).map(key => {
      const rows = record[key];
      const value = Array.isArray(rows) ? rows.map(row => key === "facts" ? row.value : row.detail).join("\n") : rows;
      return [key, normalize(value)];
    }));
  }

  function changes(kind, before, after) {
    const a = textFields(kind, before), b = textFields(kind, after);
    const rows = [];
    for (const [key, label] of Object.entries(fields[kind])) {
      if (a[key] === b[key]) continue;
      if (!["facts", "requirements"].includes(key)) {
        rows.push({ label, before: a[key], after: b[key] });
        continue;
      }
      // Compare visible lines, including order and duplicate occurrences.
      // Do not carry these line numbers over to evidence identities.
      const left = a[key] ? a[key].split("\n") : [], right = b[key] ? b[key].split("\n") : [];
      for (let i = 0; i < Math.max(left.length, right.length); i++) {
        if (left[i] !== right[i]) rows.push({ label, index: i + 1, before: left[i] || "", after: right[i] || "" });
      }
    }
    return rows;
  }

  function node(tag, value, cls) {
    const result = document.createElement(tag);
    if (value != null) result.textContent = value;
    if (cls) result.className = cls;
    return result;
  }

  function compare(panel, rows, journal) {
    journal?.resetComparison();
    const host = panel.querySelector("[data-edit-changes]");
    const elements = rows.map(row => {
      const group = node("section", null, "edit-change");
      const header = node("h3", row.label);
      if (row.index) header.append(node("span", " " + String(row.index).padStart(2, "0")));
      const pair = node("div", null, "edit-pair");
      for (const side of ["before", "after"]) {
        const value = row[side];
        const column = node("div");
        const body = node("p", value || "—", value ? "" : "empty");
        body.dataset.i18n = "off";
        column.append(node("small", side === "before" ? "修改前" : "修改后"), body);
        const images = row[side + "Images"];
        if (images?.length) column.append(journal.gallery(images));
        pair.append(column);
      }
      group.append(header, pair);
      return group;
    });
    host.replaceChildren(...elements);
    panel.querySelector("[data-edit-apply]").disabled = !rows.length;
    if (!rows.length) host.append(node("p", "没有内容变化", "v1-source-note"));
  }

  // Latest input wins within one window. A different window's saved revision
  // never becomes our base without a fresh read. Only one write can be active.
  function writer({ persist, revision, notify }) {
    let next, writing, frozen = false;
    async function drain() {
      while (next !== undefined && !frozen) {
        const data = next;
        next = undefined;
        try {
          const saved = await persist(data, revision);
          revision = saved.revision;
          if (next === undefined) notify(data ? "saved" : "cleared");
        } catch (error) {
          const conflict = (error.code || error.message) === "WORKSPACE_VERSION_CONFLICT";
          if (conflict) frozen = true;
          notify(conflict ? "conflict" : "failed");
        }
      }
    }
    function start() {
      if (writing || frozen || next === undefined) return;
      writing = drain().finally(() => { writing = null; start(); });
    }
    return {
      send(data) {
        if (frozen) { notify("conflict"); return; }
        next = data;
        notify("saving");
        start();
      },
      flush: async () => { while (writing) await writing; },
    };
  }

  function notifier(status) {
    const labels = {
      saving: "正在保存草稿…", saved: "草稿已保存在本机", restored: "已恢复未保存的编辑",
      failed: "草稿保存失败，请保留当前页面。", conflict: "其他页面已更新草稿，本页输入仍保留。",
      unavailable: "草稿暂时无法读取，自动保存已暂停。", stale: "原内容已更新，旧草稿未自动套用。",
    };
    return state => {
      const failed = ["failed", "conflict", "unavailable"].includes(state);
      status.classList.toggle("error", failed || state === "stale");
      status.hidden = state === "cleared";
      status.textContent = labels[state] || "";
    };
  }

  const workspace = () => root.localStorage.getItem(root.AriadneContentDatabase.WORKSPACE_KEY);
  async function openDraft(kind, identity, notify) {
    const scope = workspace();
    const key = JSON.stringify([scope, CONTRACT, kind, ...identity]);
    const open = async () => {
      if (workspace() !== scope) throw Error("WORKSPACE_VERSION_CONFLICT");
      const db = await root.AriadneContentDatabase.open(DATABASE);
      if (db.workspace && db.workspace !== scope) { db.close(); throw Error("WORKSPACE_VERSION_CONFLICT"); }
      return db;
    };
    const persist = async (data, revision) => {
      const db = await open();
      try {
        return await db.putDraft(key, { draft_id: key, contract_id: CONTRACT, authority: "UNSENT_USER_DRAFT",
          updated_at: new Date().toISOString(), data }, revision);
      } finally { db.close(); }
    };
    const db = await open();
    let loaded;
    try { loaded = await db.getDraft(key); } finally { db.close(); }
    const { record, revision } = loaded;
    if (record && (record.contract_id !== CONTRACT || record.draft_id !== key || record.authority !== "UNSENT_USER_DRAFT")) {
      throw Error("WORKSPACE_DRAFT_INVALID");
    }
    return { ...writer({ persist, revision, notify }), data: record?.data, isCurrent: () => scope === workspace() };
  }

  async function bind({ kind, identity, shell, base, journal = null }) {
    const form = shell.shell;
    const controls = Object.fromEntries(Object.keys(fields[kind]).map(key => [key, document.getElementById(kind + "-edit-" + key)]));
    const status = node("div", null, "edit-draft");
    status.hidden = true;
    status.setAttribute("role", "status");
    form.before(status);
    let current = null, session = null, store = null, stale = false;
    const read = () => ({
      fields: Object.fromEntries(Object.entries(controls).map(([k, el]) => [k, el.value])),
      ...(journal ? { followup: journal.snapshot() } : {}),
    });
    const stamp = () => JSON.stringify([base(), journal?.version()]);
    const notify = notifier(status);
    const write = data => { current = data; store?.send(data); };
    const clear = async () => {
      session = null;
      if (current && !stale) write(null);
      await store?.flush();
    };
    function showStale() {
      stale = true;
      notify("stale");
      const old = node("details");
      old.append(node("summary", "查看旧草稿"));
      const contents = { ...current.fields };
      if (current.followup) {
        contents.note = current.followup.note;
        contents.entries = current.followup.entries.map(entry => [entry.text, ...entry.images.map(image => image.name)].join("\n")).join("\n");
      }
      for (const [name, text] of Object.entries(contents)) {
        const label = fields[kind][name] || { note: "备注", entries: "求职记录" }[name];
        if (!label || !text) continue;
        const p = node("p", text); p.dataset.i18n = "off";
        old.append(node("small", label), p);
      }
      const discard = node("button", "放弃旧草稿", "v1-edit-text-action");
      discard.type = "button";
      discard.onclick = async () => {
        stale = false;
        write(null);
        if (shell.current() === "edit") capture();
      };
      old.append(discard);
      status.append(old);
    }
    function begin() {
      session = { stamp: stamp(), original: read() };
      if (!current) return;
      if (current.base !== session.stamp) { showStale(); return; }
      try {
        if (journal) journal.restore(current.followup);
        for (const [k, el] of Object.entries(controls)) el.value = current.fields[k];
        notify("restored");
      } catch { showStale(); }
    }
    function capture() {
      if (!session || stale || !store || shell.current() !== "edit") return;
      const values = read();
      if (JSON.stringify(values) === JSON.stringify(session.original)) {
        if (current) write(null);
        return;
      }
      write({ base: session.stamp, ...values });
    }
    shell.trigger.disabled = true;
    try {
      store = await openDraft(kind, identity, notify);
      current = store.data;
      if (current && !Object.keys(controls).every(k => typeof current.fields?.[k] === "string")) {
        store = null;
        throw Error("WORKSPACE_DRAFT_INVALID");
      }
      if (current) {
        if (current.base === stamp() && !new URLSearchParams(location.search).has("requirement") && new URLSearchParams(location.search).get("from") !== "requirement") {
          shell.open({ focusFirst: false });
          begin();
        } else if (current.base !== stamp()) showStale();
        else notify("saved");
      }
    } catch { notify("unavailable"); }
    finally { shell.trigger.disabled = false; }
    shell.trigger.addEventListener("click", () => {
      if (shell.current() === "edit" && !session) begin();
      else if (shell.current() !== "edit") session = null;
    });
    shell.cancel.addEventListener("click", () => { void clear(); });
    form.addEventListener("input", capture);
    form.addEventListener("change", event => { if (event.target.tagName === "SELECT") capture(); });
    form.addEventListener("ariadne-journal-edit", capture);
    return {
      clear, flush: () => store?.flush(), editing: () => !!session,
      assertCurrent() {
        if (!session || (store && !store.isCurrent()) || session.stamp !== stamp()) throw Error("context_version_conflict");
      },
    };
  }
  return Object.freeze({ bind, changes, compare, writer, textFields, openDraft, notifier });
}));
