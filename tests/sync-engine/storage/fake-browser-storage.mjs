/* global queueMicrotask, setTimeout, structuredClone */
// Deterministic doubles for the browser storage APIs the legacy drivers use: indexedDB (object stores with
// keyPath, transactions, injected request faults, close), localStorage (quota, corrupt values) and OPFS
// (directory handles, writable streams that commit on close, injected faults). Only the environment is
// faked; IndexedDbDriver and OpfsDriver under test are the real dist code.

function domError(name, message = name) {
  const error = new Error(message);
  error.name = name;
  return error;
}

/** Faults: `inject(operation, errorName, { store, times })` makes the next matching operation(s) fail. */
function createFaultList() {
  const faults = [];
  return {
    inject(operation, errorName, { store, times = 1 } = {}) {
      faults.push({ operation, errorName, store, times });
    },
    take(operation, store) {
      const index = faults.findIndex((fault) => fault.operation === operation && (!fault.store || fault.store === store));
      if (index < 0) return null;
      const fault = faults[index];
      fault.times -= 1;
      if (fault.times <= 0) faults.splice(index, 1);
      return domError(fault.errorName);
    },
  };
}

export function createFakeIndexedDB() {
  const databases = new Map();
  const faults = createFaultList();
  let openFailure = null;
  const openConnections = new Set();

  function makeRequest() {
    return { result: undefined, error: null, onsuccess: null, onerror: null };
  }

  function createDatabaseHandle(name, state) {
    let closed = false;
    const db = {
      name,
      version: state.version,
      objectStoreNames: { contains: (storeName) => state.stores.has(storeName) },
      createObjectStore(storeName, options = {}) {
        const store = { keyPath: options.keyPath ?? null, records: new Map(), indexes: new Map() };
        state.stores.set(storeName, store);
        return {
          createIndex(indexName, keyPath, indexOptions) {
            store.indexes.set(indexName, { keyPath, ...indexOptions });
          },
        };
      },
      close() {
        closed = true;
        openConnections.delete(db);
      },
      transaction(storeNames, mode = "readonly") {
        if (closed) throw domError("InvalidStateError", "The database connection is closing.");
        const scope = Array.isArray(storeNames) ? storeNames : [storeNames];
        let pending = 0;
        let failed = false;
        let finished = false;
        const tx = {
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore(storeName) {
            if (!scope.includes(storeName)) throw domError("NotFoundError", `${storeName} is not in the transaction scope`);
            const store = state.stores.get(storeName);
            const run = (operation, work) => {
              if (finished) throw domError("TransactionInactiveError");
              const request = makeRequest();
              pending += 1;
              const fault = faults.take(operation, storeName);
              let result;
              if (!fault) result = work();
              queueMicrotask(() => {
                pending -= 1;
                if (fault) {
                  request.error = fault;
                  tx.error = fault;
                  failed = true;
                  request.onerror?.({ target: request });
                } else {
                  request.result = result;
                  request.onsuccess?.({ target: request });
                }
                settle();
              });
              return request;
            };
            const writable = () => {
              if (mode !== "readwrite") throw domError("ReadOnlyError");
            };
            return {
              get: (key) => run("get", () => structuredClone(store.records.get(key))),
              getAll: () => run("getAll", () => [...store.records.values()].map((value) => structuredClone(value))),
              put: (value) => {
                writable();
                const key = store.keyPath ? value?.[store.keyPath] : undefined;
                if (key === undefined) throw domError("DataError", "Evaluating the object store's key path did not yield a value.");
                return run("put", () => {
                  store.records.set(key, structuredClone(value));
                  return key;
                });
              },
              delete: (key) => {
                writable();
                return run("delete", () => {
                  store.records.delete(key);
                });
              },
              clear: () => {
                writable();
                return run("clear", () => {
                  store.records.clear();
                });
              },
            };
          },
          abort() {
            finished = true;
            tx.error = domError("AbortError");
            setTimeout(() => tx.onabort?.({}), 0);
          },
        };
        function settle() {
          if (pending > 0 || finished) return;
          setTimeout(() => {
            if (pending > 0 || finished) return;
            finished = true;
            if (failed) tx.onerror?.({ target: tx });
            else tx.oncomplete?.({ target: tx });
          }, 0);
        }
        queueMicrotask(settle);
        return tx;
      },
    };
    openConnections.add(db);
    return db;
  }

  const factory = {
    open(name, version = 1) {
      const request = { ...makeRequest(), onupgradeneeded: null, onblocked: null };
      queueMicrotask(() => {
        if (openFailure) {
          request.error = domError(openFailure);
          openFailure = null;
          request.onerror?.({ target: request });
          return;
        }
        let state = databases.get(name);
        const oldVersion = state ? state.version : 0;
        if (!state) {
          state = { version, stores: new Map() };
          databases.set(name, state);
        }
        request.result = createDatabaseHandle(name, state);
        if (version > oldVersion) {
          state.version = version;
          request.onupgradeneeded?.({ oldVersion, newVersion: version });
        }
        request.onsuccess?.({ target: request });
      });
      return request;
    },
  };

  return {
    factory,
    databases,
    openConnections,
    injectFault: faults.inject,
    failNextOpen(errorName = "SecurityError") {
      openFailure = errorName;
    },
    /** Raw access for corruption scenarios. */
    records(databaseName, storeName) {
      return databases.get(databaseName)?.stores.get(storeName)?.records;
    },
  };
}

export function createFakeLocalStorage({ quotaBytes = Infinity } = {}) {
  const items = new Map();
  const usedBytes = () => [...items].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  return {
    items,
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem(key, value) {
      const text = String(value);
      const next = usedBytes() - (items.get(key)?.length ?? 0) + (items.has(key) ? 0 : key.length) + text.length;
      if (next > quotaBytes) throw domError("QuotaExceededError", "The quota has been exceeded.");
      items.set(key, text);
    },
    removeItem: (key) => items.delete(key),
    corrupt(key, raw) {
      items.set(key, raw);
    },
  };
}

export function createFakeOpfs() {
  const files = new Map();
  const faults = createFaultList();
  const root = {
    async getFileHandle(name, options = {}) {
      const fault = faults.take("getFileHandle", name);
      if (fault) throw fault;
      if (!files.has(name)) {
        if (!options.create) throw domError("NotFoundError", `${name} not found`);
        files.set(name, "");
      }
      return {
        name,
        async getFile() {
          return { text: async () => files.get(name) };
        },
        async createWritable() {
          const createFault = faults.take("createWritable", name);
          if (createFault) throw createFault;
          let buffer = "";
          return {
            async write(data) {
              const writeFault = faults.take("write", name);
              if (writeFault) throw writeFault;
              buffer += data;
            },
            async close() {
              const closeFault = faults.take("close", name);
              if (closeFault) throw closeFault; // the swap file is discarded: the old content stays
              files.set(name, buffer);
            },
          };
        },
      };
    },
    async removeEntry(name) {
      const fault = faults.take("removeEntry", name);
      if (fault) throw fault;
      if (!files.has(name)) throw domError("NotFoundError", `${name} not found`);
      files.delete(name);
    },
    async *keys() {
      for (const name of [...files.keys()]) yield name;
    },
  };
  return {
    files,
    root,
    injectFault: faults.inject,
    storage: { getDirectory: async () => root },
  };
}

/** Replaces globals for the duration of `run`, restoring the original property descriptors afterwards. */
export async function withGlobals(replacements, run) {
  const saved = new Map();
  for (const [name, value] of Object.entries(replacements)) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true, enumerable: false });
  }
  try {
    return await run();
  } finally {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}
