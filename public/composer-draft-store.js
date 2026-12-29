"use strict";
(function (root) {
  const DATABASE = "ariadne-composer-drafts-v1";
  const revisions = new Map();
  const identity = (db, key) => JSON.stringify([db.workspace || db.name, key]);
  async function open(key) {
    const db = await root.AriadneContentDatabase.open(DATABASE);
    let scope;
    try { scope = JSON.parse(key); } catch (_) { /* Older draft keys are opaque. */ }
    if (db.workspace && Array.isArray(scope) && scope[0] && scope[0] !== db.workspace) {
      db.close(); throw Error("WORKSPACE_VERSION_CONFLICT");
    }
    return db;
  }
  async function load(key) {
    const db = await open(key);
    try {
      if (db.getDraft) {
        const saved = await db.getDraft(key);
        revisions.set(identity(db, key), saved.revision);
        return saved.record;
      }
      if (db.getRecord) return await db.getRecord("drafts", key);
      return await new Promise((resolve, reject) => {
        const read = db.transaction("drafts").objectStore("drafts").get(key);
        read.onsuccess = () => resolve(read.result); read.onerror = () => reject(read.error);
      });
    } finally { db.close(); }
  }
  async function save(key, data) {
    const db = await open(key);
    try {
      const record = { ...data, draft_id: key, authority: "UNSENT_USER_DRAFT", updated_at: new Date().toISOString() };
      if (db.putDraft) {
        const id = identity(db, key);
        if (!revisions.has(id)) revisions.set(id, (await db.getDraft(key)).revision);
        const saved = await db.putDraft(key, record, revisions.get(id));
        revisions.set(id, saved.revision);
        return;
      }
      await new Promise((resolve, reject) => {
        const tx = db.transaction("drafts", "readwrite");
        tx.objectStore("drafts").put(record);
        tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error || Error("COMPOSER_DRAFT_WRITE_FAILED"));
      });
    } finally { db.close(); }
  }
  root.AriadneComposerDraftStore = { load, save };
}(globalThis));
