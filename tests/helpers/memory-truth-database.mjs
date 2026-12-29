import assert from "node:assert/strict";
import { createRequire } from "node:module";
const Truth = createRequire(import.meta.url)("../../public/truth-persistence-domain.js");

export function memoryDatabase() {
  const specs = new Map(Truth.STORE_SPECS.map((spec) => [spec.name, spec]));
  const records = new Map([...specs].map(([name]) => [name, new Map()]));
  return {
    records,
    objectStoreNames: { contains: (name) => records.has(name) },
    close() {},
    transaction(storeNames) {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      const staged = new Map(names.map((name) => [name, new Map(records.get(name))]));
      let completionQueued = false;
      let aborted = false;
      const tx = {
        abort() {
          if (aborted) return;
          aborted = true;
          queueMicrotask(() => tx.onabort?.());
        },
        objectStore(name) {
          const spec = specs.get(name);
          assert(spec, `unknown synthetic memory store ${name}`);
          const values = staged.get(name);
          const scheduleComplete = () => {
            if (completionQueued) return;
            completionQueued = true;
            queueMicrotask(() => {
              if (aborted) return;
              names.forEach((storeName) => records.set(storeName, staged.get(storeName)));
              tx.oncomplete?.();
            });
          };
          return {
            add(value) {
              const key = value[spec.keyPath];
              if (values.has(key)) throw new Error("ConstraintError");
              values.set(key, structuredClone(value));
              scheduleComplete();
            },
            put(value) { values.set(value[spec.keyPath], structuredClone(value)); scheduleComplete(); },
            delete(key) { values.delete(key); scheduleComplete(); },
            get(key) {
              const request = {};
              queueMicrotask(() => {
                if (aborted) return;
                request.result = values.has(key) ? structuredClone(values.get(key)) : undefined;
                request.onsuccess?.();
              });
              return request;
            },
            getAll() {
              const request = {};
              queueMicrotask(() => {
                if (aborted) return;
                request.result = [...values.values()].map((value) => structuredClone(value));
                request.onsuccess?.();
              });
              return request;
            },
          };
        },
      };
      return tx;
    },
  };
}
