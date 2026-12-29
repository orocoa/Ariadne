(function (root) {
  "use strict";
  const ready = new Map();
  const Content = root.AriadneContentDocument;
  const fields = name => Object.keys(root.AriadneWorkspaceStorageContract.query_indexes?.[name] || {});
  const indexName = field => `ariadne_scope:${field}`;
  const headSpec = name => root.AriadneWorkspaceStorageContract.head_indexes?.[name];
  const headIndex = "ariadne_head";
  function pack(name, keyPath, record) {
    const packed = Content.pack(name, keyPath, record);
    if (!fields(name).length) return packed;
    const envelope = Content.STORES.includes(name) ? packed : { [keyPath]: record[keyPath], content_format: "ariadne-indexed-v1", record: packed };
    const spec = headSpec(name);
    return { ...envelope, __ariadne_query: root.AriadneContentDatabase.queryValues(name, record),
      ...(spec ? { __ariadne_head: [String(record[spec.group] || record[keyPath]), Number.isSafeInteger(record[spec.version]) ? record[spec.version] : 0, String(record[keyPath])] } : {}) };
  }
  function unpack(name, keyPath, value) {
    if (value === undefined) return value;
    return value.content_format === "ariadne-indexed-v1" ? value.record : Content.unpack(name, keyPath, value);
  }

  async function openSchemaDatabase(name, schema, version) {
    const db = await new Promise((resolve, reject) => {
      const request = version ? indexedDB.open(`ariadne-markdown::${name}`, version) : indexedDB.open(`ariadne-markdown::${name}`);
      request.onupgradeneeded = () => {
        for (const [store, keyPath] of Object.entries(schema)) {
          if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store, { keyPath });
          const target = request.transaction.objectStore(store);
          let added = false;
          for (const field of fields(store)) if (!target.indexNames.contains(indexName(field))) {
            target.createIndex(indexName(field), `__ariadne_query.${field}`, { multiEntry: true }); added = true;
          }
          if (headSpec(store) && !target.indexNames.contains(headIndex)) {
            target.createIndex(headIndex, "__ariadne_head"); added = true;
          }
          if (added) {
            const cursor = target.openCursor();
            cursor.onsuccess = () => {
              if (!cursor.result) return;
              cursor.result.update(pack(store, keyPath, unpack(store, keyPath, cursor.result.value)));
              cursor.result.continue();
            };
          }
        }
        if (!request.result.objectStoreNames.contains("__workspace")) request.result.createObjectStore("__workspace", { keyPath: "id" });
      };
      request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(Error("WORKSPACE_MIGRATION_BLOCKED"));
    });
    const names = Object.keys(schema);
    if (names.every(store => db.objectStoreNames.contains(store)) && db.objectStoreNames.contains("__workspace")) {
      // Inspect all required indexes in a single read-only transaction.
      const indexed = names.filter(name => fields(name).length || headSpec(name));
      if (!indexed.length) return db;
      const tx = db.transaction(indexed);
      if (indexed.every(name => {
        const store = tx.objectStore(name);
        return fields(name).every(field => store.indexNames.contains(indexName(field))) && (!headSpec(name) || store.indexNames.contains(headIndex));
      })) return db;
    }
    const nextVersion = db.version + 1;
    db.close();
    return openSchemaDatabase(name, schema, nextVersion);
  }

  async function initialize(name, nativeOpen) {
    const schema = root.AriadneWorkspaceStorageContract?.databases?.[name], snapshot = {};
    if (!schema) throw Error("WORKSPACE_CONTRACT_INVALID");
    const db = await openSchemaDatabase(name, schema);
    try {
      // A completed migration no longer depends on opening or decoding the old
      // database. Its records remain an untouched backup, not a second source.
      const migrated = await new Promise((resolve, reject) => {
        const tx = db.transaction("__workspace"), read = tx.objectStore("__workspace").get("migration");
        let exists = false;
        read.onsuccess = () => { exists = Boolean(read.result); };
        tx.oncomplete = () => resolve(exists);
        tx.onerror = tx.onabort = () => reject(tx.error || Error("WORKSPACE_MIGRATION_READ_FAILED"));
      });
      if (migrated) return;
      const original = await nativeOpen();
      try {
        const names = Array.from(original.objectStoreNames);
        if (names.length) await new Promise((resolve, reject) => {
          const tx = original.transaction(names);
          for (const storeName of names) {
            const store = tx.objectStore(storeName), request = store.getAll();
            if (schema[storeName] !== store.keyPath) { tx.abort(); reject(Error("WORKSPACE_MIGRATION_SCHEMA_MISMATCH")); return; }
            request.onsuccess = () => { snapshot[storeName] = request.result; };
          }
          tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error || Error("WORKSPACE_MIGRATION_READ_FAILED"));
        });
      } finally { original.close(); }
      await new Promise((resolve, reject) => {
        const tx = db.transaction([...Object.keys(schema), "__workspace"], "readwrite");
        let failure;
        const metadata = tx.objectStore("__workspace"), status = metadata.get("migration");
        status.onsuccess = () => {
          if (status.result) return;
          try {
            for (const [store, records] of Object.entries(snapshot)) for (const record of records) {
              const packed = pack(store, schema[store], record);
              if (Content.STORES.includes(store) && JSON.stringify(unpack(store, schema[store], packed)) !== JSON.stringify(record)) throw Error("WORKSPACE_MIGRATION_ROUNDTRIP_FAILED");
              tx.objectStore(store).add(packed);
            }
            metadata.add({ id: "migration", migrated_at: new Date().toISOString(), counts: Object.fromEntries(Object.entries(snapshot).map(([key, records]) => [key, records.length])) });
          } catch (error) { failure = error; tx.abort(); }
        };
        tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(failure || tx.error || Error("WORKSPACE_MIGRATION_FAILED"));
      });
    } finally { db.close(); }
  }

  function wrap(database, schema) {
    async function draftTransaction(key, write) {
      if (!database.name.endsWith("::ariadne-composer-drafts-v1") || typeof key !== "string" || !key || key.length > 4096) throw Error("WORKSPACE_DRAFT_INVALID");
      const writing = Boolean(write);
      const { expectedRevision, record } = write || {};
      if (writing && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || record?.draft_id !== key || record.authority !== "UNSENT_USER_DRAFT")) throw Error("WORKSPACE_DRAFT_INVALID");
      // Match IndexedDB put() semantics even while waiting for the revision:
      // later edits must not change the value that passed the identity check.
      const snapshot = writing ? structuredClone(record) : null;
      return new Promise((resolve, reject) => {
        const tx = database.transaction(["drafts", "__workspace"], writing ? "readwrite" : "readonly");
        const drafts = tx.objectStore("drafts"), metadata = tx.objectStore("__workspace"), id = `draft-revision:${key}`;
        const version = metadata.get(id), read = writing ? null : drafts.get(key);
        let result, failure;
        version.onsuccess = () => {
          const revision = version.result?.revision || 0;
          if (!writing) { result = { revision }; return; }
          if (revision !== expectedRevision) { failure = Error("WORKSPACE_VERSION_CONFLICT"); tx.abort(); return; }
          drafts.put(snapshot); metadata.put({ id, revision: revision + 1 }); result = { revision: revision + 1 };
        };
        tx.oncomplete = () => resolve(writing ? result : { ...result, record: read.result });
        tx.onerror = tx.onabort = () => reject(failure || tx.error || Error("WORKSPACE_DRAFT_WRITE_FAILED"));
      });
    }
    const wrapped = { name: database.name, storage: "MARKDOWN_BROWSER", objectStoreNames: database.objectStoreNames,
      close: () => database.close(),
      getDraft: key => draftTransaction(key),
      putDraft: (key, record, expectedRevision) => draftTransaction(key, { record, expectedRevision }),
      async readScope(queries) {
        queries = root.AriadneContentDatabase.scopeQueries(schema, queries);
        return new Promise((resolve, reject) => {
          const tx = database.transaction(Object.keys(queries)), output = {};
          let failure;
          try {
            for (const [name, query] of Object.entries(queries)) {
              const store = tx.objectStore(name), values = [];
              output[name] = values;
              const { where = {} } = query, first = Object.entries(where)[0];
              const decode = value => {
                const record = unpack(name, store.keyPath, value);
                return query.metadata_only ? root.AriadneContentDatabase.metadata(record) : record;
              };
              if (query.latest) {
                const group = first?.[1];
                const range = group === undefined ? null : IDBKeyRange.bound([group], [group, []]);
                const read = store.index(headIndex).openCursor(range, "prev");
                read.onsuccess = () => {
                  const cursor = read.result;
                  if (!cursor) return;
                  try { values.push(decode(cursor.value)); cursor.continue([cursor.key[0]]); }
                  catch (error) { failure = error; tx.abort(); }
                };
                continue;
              }
              const reads = query.keys ? query.keys.map(key => store.get(key)) : [first ? store.index(indexName(first[0])).getAll(first[1]) : store.getAll()];
              reads.forEach((read, index) => { read.onsuccess = () => {
                try {
                  if (query.keys) values[index] = read.result === undefined ? undefined : decode(read.result);
                  else values.push(...read.result.map(decode).filter(record => {
                    const fields = root.AriadneContentDatabase.queryValues(name, record);
                    return Object.entries(where).every(([field, value]) => fields[field].includes(value));
                  }));
                } catch (error) { failure = error; tx.abort(); }
              }; });
            }
          } catch (error) { failure = error; tx.abort(); }
          tx.oncomplete = () => resolve(Object.fromEntries(Object.entries(output).map(([name, values]) => [name, values.filter(value => value !== undefined)])));
          tx.onerror = tx.onabort = () => reject(failure || tx.error || Error("WORKSPACE_QUERY_FAILED"));
        });
      },
      async getRecord(name, key) { return (await wrapped.batchGet(name, [key]))[0]; },
      async batchGet(name, keys) {
        if (!Object.hasOwn(schema, name)) throw Error("WORKSPACE_TRANSACTION_SCOPE_INVALID");
        root.AriadneContentDatabase.validateKeys(keys);
        if (!keys.length) return [];
        return root.AriadneContentDatabase.readRecords(wrapped, name, keys);
      },
      async getRecords(name, options = {}) {
        const where = root.AriadneContentDatabase.queryWhere(name, options);
        return (await wrapped.readScope({ [name]: { where, metadata_only: options.metadata_only } }))[name];
      },
      getAllMetadata(name) { return wrapped.getRecords(name, { metadata_only: true }); },
      transaction(names, mode) {
        const tx = database.transaction(names, mode);
        let conversionError;
        return new Proxy(tx, {
          get(target, key) {
            if (key === "error") return conversionError || target.error;
            if (key !== "objectStore") return typeof target[key] === "function" ? target[key].bind(target) : target[key];
            return name => {
              const store = target.objectStore(name);
              return new Proxy(store, { get(source, method) {
                if (!["get", "getAll", "put", "add"].includes(method)) return typeof source[method] === "function" ? source[method].bind(source) : source[method];
                return value => {
                  const writing = ["put", "add"].includes(method);
                  const raw = source[method](writing ? pack(name, source.keyPath, value) : value);
                  const request = { result: undefined, error: null, onsuccess: null, onerror: null };
                  raw.onsuccess = () => {
                    try {
                      const decode = item => unpack(name, source.keyPath, item);
                      request.result = writing ? raw.result : method === "getAll" ? raw.result.map(decode) : decode(raw.result);
                    } catch (error) {
                      conversionError = request.error = error;
                      request.onerror?.({ target: request }); tx.abort(); return;
                    }
                    request.onsuccess?.({ target: request });
                  };
                  raw.onerror = event => { request.error = raw.error; request.onerror?.(event); };
                  return request;
                };
              }});
            };
          },
          set(target, key, value) { target[key] = value; return true; },
        });
      },
    };
    return wrapped;
  }

  async function open(name, nativeOpen) {
    if (!ready.has(name)) {
      const run = () => initialize(name, nativeOpen);
      ready.set(name, (navigator.locks ? navigator.locks.request(`ariadne-markdown:${name}`, run) : run()).catch(error => { ready.delete(name); throw error; }));
    }
    await ready.get(name);
    const schema = root.AriadneWorkspaceStorageContract.databases[name];
    return wrap(await openSchemaDatabase(name, schema), schema);
  }
  root.AriadneContentBrowserStorage = Object.freeze({ open });
}(globalThis));
