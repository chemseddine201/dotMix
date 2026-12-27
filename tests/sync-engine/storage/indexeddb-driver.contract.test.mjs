// Contract tests for the legacy v1 IndexedDbDriver against a fake indexedDB/localStorage: schema, durability
// across restart, mutation-log states, quota, request faults, corruption, open failure and shutdown.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { IndexedDbDriver } from "../../../packages/sync/dist/storage/indexeddb.js";
import { createFakeIndexedDB, createFakeLocalStorage, withGlobals } from "./fake-browser-storage.mjs";

const DB = "mix_sync_db";
let keyCounter = 0;
const uniqueKey = (label) => `${label}-${(keyCounter += 1)}`;

function mutation(idStr, storeKey, state = "pending") {
  return { id: { timestamp: 1, clientId: "c", sequence: Number(idStr.replace(/\D/g, "")) || 1 }, idStr, storeKey, op: "set", payload: { v: idStr }, state };
}

async function withBrowser(options, run) {
  const idb = createFakeIndexedDB();
  const localStorage = createFakeLocalStorage(options.localStorage);
  return withGlobals({ indexedDB: options.noIndexedDb ? undefined : idb.factory, localStorage }, () => run({ idb, localStorage }));
}

describe("IndexedDbDriver (legacy v1) contract", () => {
  it("creates the v1 schema: snapshots by key, mutation_log by idStr with storeKey and state indexes", async () => {
    await withBrowser({}, async ({ idb }) => {
      const driver = new IndexedDbDriver();
      await driver.init();
      const stores = idb.databases.get(DB).stores;
      assert.deepEqual([...stores.keys()].sort(), ["mutation_log", "snapshots"]);
      assert.equal(stores.get("snapshots").keyPath, "key");
      assert.equal(stores.get("mutation_log").keyPath, "idStr");
      assert.deepEqual([...stores.get("mutation_log").indexes.keys()].sort(), ["by_state", "by_storeKey"]);
      assert.equal(driver.name, "indexeddb");
      driver.close();
    });
  });

  it("persists snapshots durably across a restart and mirrors them to localStorage", async () => {
    await withBrowser({}, async ({ idb, localStorage }) => {
      const key = uniqueKey("snap");
      const first = new IndexedDbDriver();
      await first.init();
      await first.setItem(key, { rows: [1, 2] });
      assert.deepEqual(idb.records(DB, "snapshots").get(key), { key, value: { rows: [1, 2] } });
      assert.equal(localStorage.getItem(`mix_sync_snap:${key}`), JSON.stringify({ rows: [1, 2] }));
      first.close();

      const restarted = new IndexedDbDriver();
      await restarted.init();
      assert.deepEqual(await restarted.getItem(key), { rows: [1, 2] });
      assert.deepEqual(restarted.getItemSync(key), { rows: [1, 2] });
      await restarted.removeItem(key);
      assert.equal(idb.records(DB, "snapshots").has(key), false);
      assert.equal(localStorage.getItem(`mix_sync_snap:${key}`), null);
      assert.equal(await restarted.getItem(key), null);
      restarted.close();
    });
  });

  it("returns clones, so callers cannot change stored state by mutating a read value", async () => {
    await withBrowser({}, async () => {
      const key = uniqueKey("clone");
      const driver = new IndexedDbDriver();
      await driver.init();
      await driver.setItem(key, { n: 1 });
      const read = driver.getItemSync(key);
      read.n = 99;
      assert.deepEqual(driver.getItemSync(key), { n: 1 });
      driver.close();
    });
  });

  it("keeps the mutation log: pending by store, committed and rejected leave pending, and it survives restart", async () => {
    await withBrowser({}, async () => {
      const driver = new IndexedDbDriver();
      await driver.init();
      await driver.clear();
      for (const [id, store] of [["m1", "a"], ["m2", "a"], ["m3", "b"], ["m4", "a"]]) await driver.appendMutation(mutation(id, store));
      assert.deepEqual((await driver.getPendingMutations("a")).map((m) => m.idStr).sort(), ["m1", "m2", "m4"]);
      await driver.markMutationsCommitted(["m1", "unknown-id"]);
      await driver.markMutationsCommitted([]);
      await driver.markMutationRejected("m2");
      await driver.markMutationRejected("also-unknown");
      driver.close();

      const restarted = new IndexedDbDriver();
      await restarted.init();
      assert.deepEqual((await restarted.getPendingMutations()).map((m) => m.idStr).sort(), ["m3", "m4"]);
      assert.deepEqual((await restarted.getPendingMutations("a")).map((m) => m.idStr), ["m4"]);
      await restarted.clear();
      assert.deepEqual(await restarted.getPendingMutations(), []);
      restarted.close();
    });
  });

  it("still persists to IndexedDB when localStorage is over quota", async () => {
    await withBrowser({ localStorage: { quotaBytes: 16 } }, async ({ idb, localStorage }) => {
      const key = uniqueKey("quota-ls");
      const driver = new IndexedDbDriver();
      await driver.init();
      await driver.setItem(key, { big: "x".repeat(100) });
      assert.equal(localStorage.getItem(`mix_sync_snap:${key}`), null);
      assert.deepEqual(idb.records(DB, "snapshots").get(key).value, { big: "x".repeat(100) });
      driver.close();
    });
  });

  it("rejects a snapshot or mutation write that IndexedDB refuses (quota) and does not store it durably", async () => {
    await withBrowser({}, async ({ idb }) => {
      const key = uniqueKey("quota-idb");
      const driver = new IndexedDbDriver();
      await driver.init();
      idb.injectFault("put", "QuotaExceededError", { store: "snapshots" });
      await assert.rejects(driver.setItem(key, { n: 1 }), { name: "QuotaExceededError" });
      assert.equal(idb.records(DB, "snapshots").has(key), false);

      idb.injectFault("put", "QuotaExceededError", { store: "mutation_log" });
      await assert.rejects(driver.appendMutation(mutation("q1", "a")), { name: "QuotaExceededError" });
      assert.equal(idb.records(DB, "mutation_log").has("q1"), false);
      driver.close();
    });
  });

  it("degrades request faults: read errors fall back, log reads return empty, state updates still resolve", async () => {
    await withBrowser({}, async ({ idb, localStorage }) => {
      const key = uniqueKey("fault");
      const driver = new IndexedDbDriver();
      await driver.init();
      await driver.clear();
      await driver.setItem(key, { n: 1 });
      await driver.appendMutation(mutation("f1", "a"));

      idb.injectFault("get", "UnknownError", { store: "snapshots" });
      assert.deepEqual(await driver.getItem(key), { n: 1 }, "a failed read answers from the mirror");
      localStorage.corrupt(`mix_sync_snap:${key}`, "{");
      idb.injectFault("getAll", "UnknownError", { store: "mutation_log" });
      assert.deepEqual(await driver.getPendingMutations(), [], "a failed log read is reported as an empty log");
      idb.injectFault("get", "UnknownError", { store: "mutation_log" });
      await driver.markMutationsCommitted(["f1"]);
      idb.injectFault("get", "UnknownError", { store: "mutation_log" });
      await driver.markMutationRejected("f1");
      assert.deepEqual((await driver.getPendingMutations()).map((m) => m.idStr), ["f1"], "failed state updates leave the mutation pending");

      idb.injectFault("delete", "UnknownError", { store: "snapshots" });
      await assert.rejects(driver.removeItem(key), { name: "UnknownError" });
      idb.injectFault("clear", "UnknownError", { store: "mutation_log" });
      await assert.rejects(driver.clear(), { name: "UnknownError" });
      driver.close();
    });
  });

  it("falls through corrupted records: a snapshot row without a value and an unparsable mirror", async () => {
    await withBrowser({}, async ({ idb, localStorage }) => {
      const key = uniqueKey("corrupt");
      const driver = new IndexedDbDriver();
      await driver.init();
      await driver.clear();
      idb.records(DB, "snapshots").set(key, { key });
      localStorage.corrupt(`mix_sync_snap:${key}`, "{not json");
      assert.equal(await driver.getItem(key), null);
      assert.equal(driver.getItemSync(key), null);

      localStorage.corrupt(`mix_sync_snap:${key}`, JSON.stringify({ recovered: true }));
      assert.deepEqual(await driver.getItem(key), { recovered: true }, "a parsable mirror is used when the row is unusable");
      driver.close();
    });
  });

  it("falls back to the shared in-memory driver when opening fails or indexedDB is missing", async () => {
    await withBrowser({}, async ({ idb }) => {
      const key = uniqueKey("fallback");
      idb.failNextOpen("SecurityError");
      const driver = new IndexedDbDriver();
      await driver.init();
      await driver.clear();
      await driver.setItem(key, { n: 1 });
      assert.equal(idb.databases.has(DB), false, "nothing reached IndexedDB");
      assert.deepEqual(await driver.getItem(key), { n: 1 });
      await driver.appendMutation(mutation("fb1", "a"));
      await driver.markMutationsCommitted(["fb1"]);
      await driver.appendMutation(mutation("fb2", "a"));
      await driver.markMutationRejected("fb2");
      await driver.appendMutation(mutation("fb3", "b"));
      assert.deepEqual((await driver.getPendingMutations()).map((m) => m.idStr), ["fb3"]);
      await driver.removeItem(key);
      assert.equal(await driver.getItem(key), null);
      await driver.clear();
    });
    await withBrowser({ noIndexedDb: true }, async () => {
      const key = uniqueKey("no-idb");
      const driver = new IndexedDbDriver();
      await driver.init();
      await driver.setItem(key, "v");
      assert.equal(await driver.getItem(key), "v");
      await driver.clear();
    });
  });

  it("reopens transparently after close (shutdown) and keeps writing durably", async () => {
    await withBrowser({}, async ({ idb }) => {
      const key = uniqueKey("reopen");
      const driver = new IndexedDbDriver();
      await driver.init();
      driver.close();
      driver.close();
      await driver.setItem(key, { after: "close" });
      assert.deepEqual(idb.records(DB, "snapshots").get(key).value, { after: "close" });
      assert.equal(idb.openConnections.size, 1, "exactly one connection is open again");
      driver.close();
    });
  });
});
