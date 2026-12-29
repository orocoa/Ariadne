"use strict";
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AriadneFileLibrary = api;
}(globalThis, function () {
  const LABEL_CONTRACT = "ariadne-file-label-v1";
  const CATEGORIES = Object.freeze({ resume: "简历", portfolio: "作品集", project_description: "项目", job: "职位原件", other: "其他" });
  function metadata(db, name) {
    if (!db.objectStoreNames.contains(name)) return Promise.resolve([]);
    if (name === "source_documents" && db.getAllMetadata) return db.getAllMetadata(name);
    return new Promise((resolve, reject) => {
      const read = db.transaction(name, "readonly").objectStore(name).getAll();
      read.onsuccess = () => resolve(read.result || []); read.onerror = () => reject(read.error);
    });
  }
  function entries(records) {
    const labels = new Map(records.filter(record => record.contract_id === LABEL_CONTRACT).map(record => [record.target_source_id, record]));
    return records.filter(record => record.contract_id === "ariadne-source-document-v1" && record.local_reference).map(source => {
      const label = labels.get(source.source_document_id);
      const category = source.material_type === "JOB" ? "job" : label?.category || source.provenance?.candidate_material_type || "other";
      return { source, id: source.source_document_id, filename: source.filename, category: CATEGORIES[category] ? category : "other",
        created_at: source.created_at, material_type: source.material_type };
    }).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || a.filename.localeCompare(b.filename));
  }
  function filter(entries, query = "", category = "all") {
    const terms = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
    return entries.filter(entry => (category === "all" || entry.category === category)
      && terms.every(term => `${entry.filename} ${CATEGORIES[entry.category]}`.toLocaleLowerCase().includes(term)));
  }
  function sourceIds(record) {
    return [...new Set([...(record?.provenance?.source_document_ids || []), ...(record?.source_document_ids || []),
      ...(record?.grounding_refs || record?.source_refs || []).map(ref => ref.source_document_id),
      ...(record?.payload?.items || []).flatMap(item => sourceIds(item))].filter(Boolean))];
  }
  function unorganized(records, materialType, revisions) {
    // Historical revisions count too: removing a card must not resurrect it
    // as an unorganized file. Durable originals remain in storage.
    const represented = new Set(revisions.flatMap(sourceIds));
    return entries(records).filter(entry => entry.material_type === materialType && !represented.has(entry.id));
  }
  async function categorize(db, source, category) {
    if (source?.contract_id !== "ariadne-source-document-v1" || source.material_type !== "CANDIDATE" || !CATEGORIES[category] || category === "job") throw Error("FILE_CATEGORY_INVALID");
    const record = { contract_id: LABEL_CONTRACT, source_document_id: `file-label-v1::${source.source_document_id}`,
      target_source_id: source.source_document_id, category, updated_at: new Date().toISOString() };
    await new Promise((resolve, reject) => {
      const tx = db.transaction("source_documents", "readwrite"), store = tx.objectStore("source_documents");
      let error;
      const read = store.get(source.source_document_id);
      read.onsuccess = () => {
        if (read.result?.content_hash !== source.content_hash) { error = Error("FILE_CHANGED"); tx.abort(); return; }
        store.put(record);
      };
      tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(error || tx.error);
    });
    return record;
  }
  return Object.freeze({ CATEGORIES, LABEL_CONTRACT, metadata, entries, filter, categorize, sourceIds, unorganized });
}));
