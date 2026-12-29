"use strict";

(function attach(root, factory) {
  const api = factory(root.AriadneWorkspaceStorageContract || (typeof module === "object" ? require("../data/workspace_storage_v1.json") : null));
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AriadneCurrentRecords = api;
}(typeof globalThis !== "undefined" ? globalThis : this, function createCurrentRecords(Contract) {
  const headSpec = name => Contract.head_indexes?.[name];
  function heads(name, records) {
    const spec = headSpec(name);
    if (!spec) return records;
    const latest = new Map();
    for (const record of records) {
      const key = record[spec.group], prior = latest.get(key);
      if (!prior || record[spec.version] > prior[spec.version]) latest.set(key, record);
    }
    return [...latest.values()];
  }
  function getAll(database, name) {
    if (database.objectStoreNames?.contains && !database.objectStoreNames.contains(name)) return Promise.resolve([]);
    if (name === "source_documents" && database.getAllMetadata) return database.getAllMetadata(name);
    if (database.getRecords) return database.getRecords(name);
    return new Promise((resolve, reject) => {
      const tx = database.transaction(name, "readonly"), request = tx.objectStore(name).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || Error("current_records_read_failed"));
    });
  }
  async function read(database, names, scope = {}, { history = [] } = {}) {
    const present = names.filter(name => !database.objectStoreNames?.contains || database.objectStoreNames.contains(name));
    const queries = Object.fromEntries(present.map(name => [name, {
      where: scope[name] || {}, ...(headSpec(name) && !history.includes(name) ? { latest: true } : {}),
      ...(name === "source_documents" ? { metadata_only: true } : {}),
    }]));
    const records = database.readScope ? await database.readScope(queries)
      : Object.fromEntries(await Promise.all(present.map(async name => {
        const values = (await getAll(database, name)).filter(record => Object.entries(scope[name] || {}).every(([key, value]) => record[key] === value));
        return [name, history.includes(name) ? values : heads(name, values)];
      })));
    for (const name of names) records[name] ||= [];
    // A removal retains the exact historical source/item identity even if a
    // later context head no longer contains that card. These are point reads
    // of immutable records, never another scan of the revision history.
    if (records.candidate_context_revisions && records.candidate_context_lifecycle) {
      const known = new Set(records.candidate_context_revisions.map(record => record.revision_id));
      const ids = [...new Set(records.candidate_context_lifecycle.map(record => record.removed_from_revision_id).filter(id => id && !known.has(id)))];
      if (ids.length) {
        const missing = database.batchGet ? await database.batchGet("candidate_context_revisions", ids)
          : (await getAll(database, "candidate_context_revisions")).filter(record => ids.includes(record.revision_id));
        records.candidate_context_revisions.push(...missing.filter(Boolean));
      }
    }
    return records;
  }
  return Object.freeze({ heads, getAll, read });
}));
