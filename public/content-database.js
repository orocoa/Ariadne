(function (root, factory) {
  const content = root.AriadneContentDocument || (typeof module === "object" && module.exports ? require("./content-document.js") : null);
  const contract = root.AriadneWorkspaceStorageContract || (typeof module === "object" && module.exports ? require("../data/workspace_storage_v1.json") : null);
  const api = factory(content, contract);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AriadneContentDatabase = api;
}(globalThis, function (Content, Contract) {
  "use strict";
  const WORKSPACE_KEY = "ariadne-content-workspace-v1";
  const connections = new Map();
  const stagedBlobs = new WeakMap();
  let contractPromise;
  const clone = value => value === undefined ? undefined : structuredClone(value);
  const local = () => {
    if (!globalThis.AriadneProduct) throw Error("PRODUCT_CONFIG_REQUIRED");
    return globalThis.AriadneProduct.storage === "filesystem";
  };
  const canonical = value => JSON.stringify(value, (_key, item) => item && !Array.isArray(item) && typeof item === "object"
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);

  function errorCopy(error) {
    const code = String(error?.code || error?.message || error || "");
    if (!code.startsWith("WORKSPACE_")) return null;
    return code === "WORKSPACE_VERSION_CONFLICT" ? "内容已在其他页面更新，请刷新后再保存。"
      : ["WORKSPACE_FILE_CHANGED", "WORKSPACE_SOURCE_HASH_MISMATCH"].includes(code) ? "文件内容与保存记录不一致，请保留原文件并核对；本次没有覆盖它。"
      : code === "WORKSPACE_FILE_MISSING" ? "工作区中的文件暂时找不到，请恢复原文件后重试。"
      : code.startsWith("WORKSPACE_MIGRATION") ? "工作区迁移未完成，旧记录仍保留，请重试或检查迁移记录。"
      : "无法完成工作区读写，请检查本机服务和磁盘空间，重连后刷新核对。";
  }

  function storageError(code) {
    return Object.assign(new Error(errorCopy(code) || errorCopy("WORKSPACE_STORAGE_UNAVAILABLE")), { code });
  }

  function workspaceId() {
    let value = localStorage.getItem(WORKSPACE_KEY);
    if (!value) { value = crypto.randomUUID().replaceAll("-", ""); localStorage.setItem(WORKSPACE_KEY, value); }
    if (!/^[a-f0-9]{32}$/.test(value)) throw Error("WORKSPACE_ID_INVALID");
    return value;
  }

  async function request(payload, signal = undefined) {
    if (["commit", "draft_put"].includes(payload?.action)) payload = { ...payload, transaction_id: crypto.randomUUID().replaceAll("-", "") };
    const options = payload ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal } : { cache: "no-store", signal };
    if (payload?.action === "draft_put" && payload.record?.contract_id === "ariadne-card-edit-draft-v1"
        && new TextEncoder().encode(options.body).length < 60000) options.keepalive = true;
    let response, result;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { response = await fetch("/api/workspace", options); result = await response.json(); break; }
      catch (error) {
        // A lost response may follow a successful save. Retry exactly the same
        // transaction ID; server receipts prevent a duplicate Human Save.
        if (attempt || !["commit", "draft_put"].includes(payload?.action)) throw storageError("WORKSPACE_STORAGE_UNAVAILABLE");
      }
    }
    if (!response.ok) throw storageError(result.error || "WORKSPACE_STORAGE_UNAVAILABLE");
    return result;
  }

  function workspaceContract() {
    // Concurrent opens share one request. A temporary outage must not poison
    // every subsequent open in this tab with a permanently rejected promise.
    return contractPromise ||= request().then(contract => {
      if (contract?.contract_id !== "ariadne-workspace-storage-v1" || !contract.databases) throw Error("WORKSPACE_CONTRACT_INVALID");
      return contract;
    }).catch(error => { contractPromise = undefined; throw error; });
  }

  async function serialize(item, workspace = null, filename = null) {
      if (item instanceof Blob) {
        const encode = async () => {
          const bytes = new Uint8Array(await item.arrayBuffer());
          let binary = "";
          for (let offset = 0; offset < bytes.length; offset += 16384) binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
          const value = { $blob: "base64", data: btoa(binary), type: item.type,
            ...(typeof item.name === "string" ? { name: item.name, lastModified: item.lastModified ?? 0 } : {}) };
          return workspace ? request({ action: "stage_blob", workspace, database: "job-radar-local-first-v1", value, filename }) : value;
        };
        if (!workspace) return encode();
        // Blob bytes are immutable. Reuse only the same object's staged file
        // in the same workspace/name; every commit still verifies its hash.
        let staged = stagedBlobs.get(item);
        if (!staged) stagedBlobs.set(item, staged = new Map());
        const key = JSON.stringify([workspace, item.name || filename || null]);
        if (!staged.has(key)) staged.set(key, encode().catch(error => { staged.delete(key); throw error; }));
        return clone(await staged.get(key));
      }
      if (Array.isArray(item)) return Promise.all(item.map(value => serialize(value, workspace)));
      if (item && typeof item === "object") return Object.fromEntries(await Promise.all(Object.entries(item).map(async ([key, value]) => [key, await serialize(value, workspace, item.filename || item.name || null)])));
      return item;
  }

  function deserialize(item) {
    if (item?.$blob === "base64") {
      const bytes = Uint8Array.from(atob(item.data), character => character.charCodeAt(0));
      return typeof item.name === "string" ? new File([bytes], item.name, { type: item.type, lastModified: item.lastModified }) : new Blob([bytes], { type: item.type });
    }
    if (Array.isArray(item)) return item.map(deserialize);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).map(([key, value]) => [key, deserialize(value)]));
    return item;
  }

  async function hydrate(item, workspace, database, signal = undefined) {
    if (item instanceof Blob) return item;
    if (item?.$blob === "file") return deserialize(await request({ action: "blob", workspace, database, entry: item }, signal));
    if (Array.isArray(item)) return Promise.all(item.map(value => hydrate(value, workspace, database, signal)));
    if (item && typeof item === "object") return Object.fromEntries(await Promise.all(Object.entries(item).map(async ([key, value]) => [key, await hydrate(value, workspace, database, signal)])));
    return item;
  }

  function metadata(item) {
    if (item instanceof Blob || item?.$blob === "file") return undefined;
    if (Array.isArray(item)) return item.map(metadata);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).filter(([, value]) => !(value instanceof Blob) && value?.$blob !== "file").map(([key, value]) => [key, metadata(value)]));
    return item;
  }

  function queryWhere(name, { where = {}, job_context_id: jobId = null, metadata_only: metadataOnly = false } = {}) {
    const fields = Contract.query_indexes?.[name] || {};
    if (!where || Array.isArray(where) || typeof where !== "object" || typeof metadataOnly !== "boolean") throw Error("WORKSPACE_QUERY_INVALID");
    where = { ...where };
    if (jobId !== null) {
      if (Object.hasOwn(where, "job_context_id") && where.job_context_id !== jobId) throw Error("WORKSPACE_QUERY_INVALID");
      where.job_context_id = jobId;
    }
    if (Object.entries(where).some(([field, value]) => !Object.hasOwn(fields, field) || typeof value !== "string" || !value || value.length > 1024)) throw Error("WORKSPACE_QUERY_INVALID");
    return where;
  }

  function queryValues(name, record) {
    return Object.fromEntries(Object.entries(Contract.query_indexes?.[name] || {}).map(([field, path]) => {
      const value = path.split(".").reduce((value, key) => value?.[key], record);
      return [field, Array.isArray(value) ? value : typeof value === "string" || Number.isSafeInteger(value) ? [String(value)] : []];
    }));
  }

  function validateKeys(keys) {
    if (!Array.isArray(keys) || keys.length > 1000 || keys.some(key => typeof key !== "string" || !key || key.length > 1024)) throw Error("WORKSPACE_RECORD_ID_INVALID");
  }

  function scopeQuery(name, query) {
    if (!query || typeof query !== "object" || Array.isArray(query)
      || Object.keys(query).some(key => !["keys", "where", "latest", "metadata_only"].includes(key))
      || Object.hasOwn(query, "keys") === Object.hasOwn(query, "where")
      || query.latest !== undefined && typeof query.latest !== "boolean"
      || query.metadata_only !== undefined && typeof query.metadata_only !== "boolean") throw Error("WORKSPACE_QUERY_INVALID");
    const head = Contract.head_indexes?.[name];
    const where = Object.hasOwn(query, "where") ? queryWhere(name, query) : {};
    if (query.latest && (!head || Object.hasOwn(query, "keys") || Object.keys(where).some(key => key !== head.group))) throw Error("WORKSPACE_QUERY_INVALID");
    if (!Object.hasOwn(query, "keys")) return { ...query, where };
    validateKeys(query.keys);
    return { ...query, keys: [...query.keys] };
  }

  function scopeQueries(schema, queries) {
    if (!queries || typeof queries !== "object" || Array.isArray(queries)) throw Error("WORKSPACE_QUERY_INVALID");
    const entries = Object.entries(queries);
    if (!entries.length || entries.length > 16) throw Error("WORKSPACE_QUERY_INVALID");
    return Object.fromEntries(entries.map(([name, query]) => {
      if (!Object.hasOwn(schema, name)) throw Error("WORKSPACE_TRANSACTION_SCOPE_INVALID");
      return [name, scopeQuery(name, query)];
    }));
  }

  function locked(name, callback) {
    return globalThis.navigator?.locks ? navigator.locks.request(name, callback) : callback();
  }

  // Shared Promise boundary for native IndexedDB and the file adapter. A read
  // succeeds only when its transaction completes; startup/abort failures settle
  // callers even when no individual request has run yet.
  function readRecords(database, name, keys = null) {
    return new Promise((resolve, reject) => {
      const tx = database.transaction(name, "readonly"), store = tx.objectStore(name);
      const selected = keys === null ? [null] : keys;
      const values = new Array(selected.length);
      selected.forEach((key, index) => {
        const read = keys === null ? store.getAll() : store.get(key);
        read.onsuccess = () => { values[index] = read.result; };
        read.onerror = () => reject(read.error || tx.error || Error("WORKSPACE_READ_FAILED"));
      });
      tx.oncomplete = () => resolve(keys === null ? values[0] || [] : values);
      tx.onerror = tx.onabort = () => reject(tx.error || Error("WORKSPACE_READ_FAILED"));
    });
  }

  function openNative(database) {
    const schema = Contract?.databases?.[database];
    if (!schema) return Promise.reject(Error("WORKSPACE_CONTRACT_INVALID"));
    const open = version => new Promise((resolve, reject) => {
      const request = version ? indexedDB.open(database, version) : indexedDB.open(database);
      request.onupgradeneeded = () => {
        for (const [name, keyPath] of Object.entries(schema)) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath });
      };
      request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
      request.onerror = () => reject(request.error); request.onblocked = () => reject(Error("WORKSPACE_MIGRATION_BLOCKED"));
    });
    return open().then(db => {
      if (Object.keys(schema).every(name => db.objectStoreNames.contains(name))) return db;
      const version = db.version + 1; db.close(); return open(version);
    });
  }

  function legacySnapshot(database) {
    const names = Array.from(database.objectStoreNames);
    if (!names.length) return Promise.resolve({});
    return new Promise((resolve, reject) => {
      const snapshot = {}, transaction = database.transaction(names, "readonly");
      for (const name of names) {
        const read = transaction.objectStore(name).getAll();
        read.onsuccess = () => { snapshot[name] = read.result; };
      }
      transaction.oncomplete = () => resolve(snapshot);
      transaction.onerror = transaction.onabort = () => reject(transaction.error || Error("WORKSPACE_MIGRATION_READ_FAILED"));
    });
  }

  async function migrate(workspace, database, schema, nativeOpen) {
    const status = await request({ action: "status", workspace, database });
    if (status.initialized) return;
    const original = await nativeOpen();
    let snapshot;
    try { snapshot = await legacySnapshot(original); } finally { original.close(); }
    if (Object.keys(snapshot).some(name => !Object.hasOwn(schema, name) && snapshot[name].length)) throw Error("WORKSPACE_MIGRATION_UNKNOWN_STORE");
    const writes = [], counts = {};
    for (const [store, keyPath] of Object.entries(schema)) {
      const records = snapshot[store] || [];
      counts[store] = records.length;
      for (const record of records) {
        const packed = Content.pack(store, keyPath, record);
        if (canonical(Content.unpack(store, keyPath, packed)) !== canonical(record)) throw Error("WORKSPACE_MIGRATION_ROUNDTRIP_FAILED");
        writes.push({ store, operation: "add", value: await serialize(packed, workspace) });
      }
    }
    await request({ action: "commit", workspace, database, expected: Object.fromEntries(Object.keys(schema).map(name => [name, null])), writes, initialize: true });
    // Browser records remain untouched as a dated migration backup. Subsequent
    // reads and writes use only the document library, never a dual-write sync.
    localStorage.setItem(`${WORKSPACE_KEY}:migration:${database}`, JSON.stringify({ migrated_at: new Date().toISOString(), counts }));
  }

  // A deliberately small transaction interface used by the existing domain
  // repositories: get/getAll/add/put/delete, callbacks and abort. It is not an
  // IndexedDB implementation (no cursors, indexes, schema changes or key ranges).
  // Domain version checks run against one snapshot; the server commits its
  // complete write set only if every read store still has that version.
  function connection(workspace, database, schema) {
    let closed = false;
    const lockName = `${WORKSPACE_KEY}:${workspace}:${database}`;
    const names = Object.keys(schema);
    const objectStoreNames = Object.assign([...names], { contains: name => Object.hasOwn(schema, name) });
    const databaseConnection = {
      name: database, workspace, objectStoreNames, storage: "MARKDOWN_FILES", close() { closed = true; },
      async getDraft(key) {
        if (closed) throw Error("WORKSPACE_CONNECTION_CLOSED");
        const result = await request({ action: "draft_get", workspace, database, key });
        return { revision: result.revision, record: await hydrate(deserialize(result.record), workspace, database) };
      },
      async putDraft(key, record, expectedRevision) {
        if (closed) throw Error("WORKSPACE_CONNECTION_CLOSED");
        return request({ action: "draft_put", workspace, database, key, record: await serialize(record, workspace), expected_revision: expectedRevision });
      },
      async readScope(queries) {
        if (closed) throw Error("WORKSPACE_CONNECTION_CLOSED");
        queries = scopeQueries(schema, queries);
        const read = await request({ action: "read_scope", workspace, database, queries });
        if (!read.initialized) throw Error("WORKSPACE_NOT_INITIALIZED");
        return Object.fromEntries(Object.entries(read.stores).map(([name, records]) => [name, records.map(record => {
          const value = Content.unpack(name, schema[name], deserialize(record));
          return queries[name].metadata_only ? metadata(value) : value;
        })]));
      },
      async getRecord(name, key) {
        if (closed) throw Error("WORKSPACE_CONNECTION_CLOSED");
        if (!Object.hasOwn(schema, name)) throw Error("WORKSPACE_TRANSACTION_SCOPE_INVALID");
        if (typeof key !== "string" || !key) throw Error("WORKSPACE_RECORD_ID_INVALID");
        const read = await request({ action: "get", workspace, database, store: name, key });
        if (!read.initialized) throw Error("WORKSPACE_NOT_INITIALIZED");
        if (read.record == null) return undefined;
        return hydrate(Content.unpack(name, schema[name], deserialize(read.record)), workspace, database);
      },
      async batchGet(name, keys) {
        if (closed) throw Error("WORKSPACE_CONNECTION_CLOSED");
        if (!Object.hasOwn(schema, name)) throw Error("WORKSPACE_TRANSACTION_SCOPE_INVALID");
        validateKeys(keys);
        if (!keys.length) return [];
        const read = await request({ action: "batch_get", workspace, database, store: name, keys });
        if (!read.initialized) throw Error("WORKSPACE_NOT_INITIALIZED");
        return read.records.map(value => value == null ? undefined : Content.unpack(name, schema[name], deserialize(value)));
      },
      async getRecords(name, options = {}) {
        if (closed) throw Error("WORKSPACE_CONNECTION_CLOSED");
        if (!Object.hasOwn(schema, name)) throw Error("WORKSPACE_TRANSACTION_SCOPE_INVALID");
        const where = queryWhere(name, options), metadataOnly = options.metadata_only ?? false;
        const read = await request({ action: "query", workspace, database, store: name, where, metadata_only: metadataOnly });
        if (!read.initialized) throw Error("WORKSPACE_NOT_INITIALIZED");
        const records = read.records.map(value => Content.unpack(name, schema[name], deserialize(value)));
        return metadataOnly ? records.map(metadata) : records;
      },
      getAllMetadata(name) {
        return databaseConnection.getRecords(name, { metadata_only: true });
      },
      transaction(selected, mode = "readonly") {
        if (closed) throw Error("WORKSPACE_CONNECTION_CLOSED");
        const stores = typeof selected === "string" ? [selected] : [...selected];
        if (!stores.length || stores.some(name => !Object.hasOwn(schema, name)) || !["readonly", "readwrite"].includes(mode)) throw Error("WORKSPACE_TRANSACTION_INVALID");
        const queue = [], writes = [], pendingRequests = new Set();
        const readController = new AbortController();
        let state = "pending", failure = null, snapshot, failed = false;
        const fail = (error, notifyError = true) => {
          if (failed || state === "complete") return;
          failed = true; failure = error; state = "aborted";
          readController.abort();
          for (const req of pendingRequests) {
            req.error = error;
            queueMicrotask(() => req.onerror?.({ target: req, preventDefault() {}, stopPropagation() {} }));
          }
          pendingRequests.clear(); queue.length = 0;
          queueMicrotask(() => { if (notifyError) tx.onerror?.({ target: tx }); });
          queueMicrotask(() => tx.onabort?.({ target: tx }));
        };
        const tx = {
          oncomplete: null, onerror: null, onabort: null,
          get error() { return failure; },
          abort() {
            if (["committing", "complete"].includes(state)) throw new DOMException("Save has already started", "InvalidStateError");
            fail(new DOMException("Transaction aborted", "AbortError"), false);
          },
          objectStore(name) {
            if (!stores.includes(name)) throw Error("WORKSPACE_TRANSACTION_SCOPE_INVALID");
            function enqueue(operation, input) {
              if (!["pending", "running"].includes(state)) throw Error("WORKSPACE_TRANSACTION_INACTIVE");
              if (["add", "put", "delete", "clear"].includes(operation) && mode !== "readwrite") throw new DOMException("Read only", "ReadOnlyError");
              const value = clone(input);
              const req = { result: undefined, error: null, onsuccess: null, onerror: null };
              pendingRequests.add(req);
              queue.push({ name, operation, input: value, req });
              return req;
            }
            return { keyPath: schema[name], get: key => enqueue("get", key), getAll: () => enqueue("getAll"), getAllMetadata: () => enqueue("getAllMetadata"),
              add: value => enqueue("add", value), put: value => enqueue("put", value), delete: key => enqueue("delete", key), clear: () => enqueue("clear") };
          },
        };
        // Defer so callers can install callbacks and enqueue their first reads.
        setTimeout(() => locked(lockName, async () => {
          try {
            if (state === "aborted") return;
            const read = await request({ action: "read", workspace, database, stores, metadata_only: true }, readController.signal);
            if (!read.initialized) throw Error("WORKSPACE_NOT_INITIALIZED");
            snapshot = Object.fromEntries(stores.map(name => [name, new Map(read.stores[name].map(value => {
              const record = Content.unpack(name, schema[name], deserialize(value));
              return [record[schema[name]], record];
            }))]));
            if (state === "aborted") return;
            state = "running";
            while (queue.length && state !== "aborted") {
              const { name, operation, input, req } = queue.shift(), records = snapshot[name];
              try {
                if (operation === "get") req.result = await hydrate(clone(records.get(input)), workspace, database, readController.signal);
                else if (operation === "getAll") req.result = await hydrate([...records.keys()].sort().map(key => clone(records.get(key))), workspace, database, readController.signal);
                else if (operation === "getAllMetadata") req.result = [...records.keys()].sort().map(key => metadata(clone(records.get(key))));
                else if (operation === "clear") {
                  for (const key of records.keys()) writes.push({ store: name, operation: "delete", key });
                  records.clear();
                }
                else {
                  const key = operation === "delete" ? input : input?.[schema[name]];
                  if (typeof key !== "string" || !key) throw Error("WORKSPACE_RECORD_ID_INVALID");
                  if (operation === "add" && records.has(key)) throw new DOMException("Record exists", "ConstraintError");
                  if (operation === "delete") records.delete(key); else records.set(key, clone(input));
                  writes.push({ store: name, operation, ...(operation === "delete" ? { key } : { value: Content.pack(name, schema[name], input) }) });
                  req.result = operation === "delete" ? undefined : key;
                }
              } catch (error) {
                if (state === "aborted") return;
                req.error = error;
                pendingRequests.delete(req);
                let prevented = false;
                req.onerror?.({ target: req, preventDefault() { prevented = true; }, stopPropagation() {} });
                if (!prevented) throw error;
                continue;
              }
              if (state === "aborted") return;
              pendingRequests.delete(req);
              req.onsuccess?.({ target: req });
            }
            if (state === "aborted") return;
            // Freeze the request set before the first asynchronous file stage.
            // Accepting more writes now would silently drop them at commit.
            state = "preparing";
            const outbound = [];
            for (const write of writes) {
              outbound.push(write.value ? { ...write, value: await serialize(write.value, workspace) } : write);
              if (state === "aborted") return;
            }
            if (writes.length) {
              state = "committing";
              await request({ action: "commit", workspace, database, expected: read.versions, writes: outbound });
            }
            state = "complete"; tx.oncomplete?.({ target: tx });
          } catch (error) { fail(error); }
        }).catch(fail), 0);
        return tx;
      },
    };
    return databaseConnection;
  }

  async function open(database, nativeOpen = () => openNative(database)) {
    if (!local()) return globalThis.AriadneContentBrowserStorage.open(database, nativeOpen);
    const workspace = workspaceId(), key = `${workspace}:${database}`;
    if (!connections.has(key)) connections.set(key, (async () => {
      const contract = await workspaceContract();
      if (!Object.hasOwn(contract.databases, database)) throw Error("WORKSPACE_CONTRACT_INVALID");
      const schema = contract.databases[database];
      await locked(`${WORKSPACE_KEY}:${workspace}:${database}`, () => migrate(workspace, database, schema, nativeOpen));
      return schema;
    })().catch(error => { connections.delete(key); throw error; }));
    return connection(workspace, database, await connections.get(key));
  }

  return Object.freeze({ open, connection, serialize, deserialize, readRecords, metadata, queryWhere, queryValues, scopeQuery, scopeQueries, validateKeys, errorCopy, WORKSPACE_KEY });
}));
