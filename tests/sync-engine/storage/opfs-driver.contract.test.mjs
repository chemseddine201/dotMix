// Contract tests for the legacy OpfsDriver against a fake OPFS root (writes commit on close) and a fake
// indexedDB for its fallback: round trip, corruption, partial writes, quota, removal faults, unavailability.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { OpfsDriver } from "../../../packages/sync/dist/storage/opfs.js";
import { createFakeIndexedDB, createFakeLocalStorage, createFakeOpfs, withGlobals } from "./fake-browser-storage.mjs";

let keyCounter = 0;
const uniqueKey = (label) => `${label}-${(keyCounter += 1)}`;

async function withOpfs(run, { navigatorValue } = {}) {
  const opfs = createFakeOpfs();
  const idb = createFakeIndexedDB();
  const navigator = navigatorValue === undefined ? { storage: opfs.storage } : navigatorValue;
  return withGlobals({ navigator, indexedDB: idb.factory, localStorage: createFakeLocalStorage() }, () => run({ opfs, idb }));
}

describe("OpfsDriver (legacy) contract", () => {
  it("stores snapshots as snapshot_<key>.json files and reads them back after restart", async () => {
    await withOpfs(async ({ opfs }) => {
      const key = uniqueKey("snap");
      const driver = new OpfsDriver();
      await driver.init();
      assert.equal(driver.name, "opfs");
      await driver.setItem(key, { rows: [1] });
      assert.equal(opfs.files.get(`snapshot_${key}.json`), JSON.stringify({ rows: [1] }));
      const restarted = new OpfsDriver();
      await restarted.init();
      assert.deepEqual(await restarted.getItem(key), { rows: [1] });
      await restarted.removeItem(key);
      assert.equal(opfs.files.has(`snapshot_${key}.json`), false);
      assert.equal(await restarted.getItem(key), null);
    });
  });

  it("answers null for a missing file and for a corrupted (unparsable or empty) file instead of throwing", async () => {
    await withOpfs(async ({ opfs }) => {
      const driver = new OpfsDriver();
      await driver.init();
      assert.equal(await driver.getItem(uniqueKey("missing")), null);
      const corrupted = uniqueKey("corrupt");
      opfs.files.set(`snapshot_${corrupted}.json`, '{"rows": [1');
      assert.equal(await driver.getItem(corrupted), null);
      const empty = uniqueKey("empty");
      opfs.files.set(`snapshot_${empty}.json`, "");
      assert.equal(await driver.getItem(empty), null);
    });
  });

  it("keeps the previous file when a write is interrupted (stream close fails) or the quota is exceeded", async () => {
    await withOpfs(async ({ opfs }) => {
      const key = uniqueKey("partial");
      const file = `snapshot_${key}.json`;
      const driver = new OpfsDriver();
      await driver.init();
      await driver.setItem(key, { version: 1 });

      opfs.injectFault("close", "AbortError", { store: file });
      await driver.setItem(key, { version: 2 });
      assert.equal(opfs.files.get(file), JSON.stringify({ version: 1 }), "an interrupted write never leaves a half-written file");

      opfs.injectFault("write", "QuotaExceededError", { store: file });
      await driver.setItem(key, { version: 3 });
      assert.equal(opfs.files.get(file), JSON.stringify({ version: 1 }));

      opfs.injectFault("createWritable", "NoModificationAllowedError", { store: file });
      await driver.setItem(key, { version: 4 });
      assert.equal(opfs.files.get(file), JSON.stringify({ version: 1 }));
    });
  });

  it("returns the latest successfully stored value after an OPFS write fell back to IndexedDB", async () => {
    await withOpfs(async ({ opfs }) => {
      const key = uniqueKey("stale");
      const driver = new OpfsDriver();
      await driver.init();
      await driver.setItem(key, { version: 1 });
      opfs.injectFault("close", "AbortError", { store: `snapshot_${key}.json` });
      await driver.setItem(key, { version: 2 });
      assert.deepEqual(await driver.getItem(key), { version: 2 });
      const restarted = new OpfsDriver();
      await restarted.init();
      assert.deepEqual(await restarted.getItem(key), { version: 2 }, "the fallback copy still wins after a restart");
      await restarted.setItem(key, { version: 3 });
      assert.deepEqual(await restarted.getItem(key), { version: 3 }, "a later successful OPFS write wins over the old fallback copy");
      await restarted.setItem(key, null);
      assert.equal(await restarted.getItem(key), null);
    });
  });

  it("does not resurrect a deleted value when removing the OPFS file fails", async () => {
    await withOpfs(async ({ opfs }) => {
      const key = uniqueKey("resurrect");
      const driver = new OpfsDriver();
      await driver.init();
      await driver.setItem(key, { version: 1 });
      opfs.injectFault("removeEntry", "InvalidModificationError", { store: `snapshot_${key}.json` });
      await driver.removeItem(key);
      assert.equal(await driver.getItem(key), null);
      const restarted = new OpfsDriver();
      await restarted.init();
      assert.equal(await restarted.getItem(key), null, "the deletion survives a restart");
      await restarted.setItem(key, { version: 2 });
      assert.deepEqual(await restarted.getItem(key), { version: 2 }, "writing again after the deletion is visible");
    });
  });

  it("does not resurrect a value deleted after an OPFS write fell back to IndexedDB", async () => {
    await withOpfs(async ({ opfs }) => {
      const key = uniqueKey("fallback-delete");
      const driver = new OpfsDriver();
      await driver.init();
      await driver.setItem(key, { version: 1 });
      opfs.injectFault("close", "AbortError", { store: `snapshot_${key}.json` });
      await driver.setItem(key, { version: 2 });
      await driver.removeItem(key);
      assert.equal(await driver.getItem(key), null);
    });
  });

  it("removal faults fall back to the IndexedDB driver and clear() empties both stores", async () => {
    await withOpfs(async ({ opfs }) => {
      const driver = new OpfsDriver();
      await driver.init();
      await driver.removeItem(uniqueKey("never-written"));
      const keep = uniqueKey("a");
      const other = uniqueKey("b");
      await driver.setItem(keep, 1);
      await driver.setItem(other, 2);
      opfs.injectFault("removeEntry", "InvalidModificationError");
      await driver.clear();
      assert.equal(opfs.files.size, 2, "a failing entry removal stops the OPFS sweep without throwing");
      await driver.clear();
      assert.equal(opfs.files.size, 0);
    });
  });

  it("forwards the mutation log to the IndexedDB driver", async () => {
    await withOpfs(async ({ idb }) => {
      const driver = new OpfsDriver();
      await driver.init();
      await driver.clear();
      const base = { id: { timestamp: 1, clientId: "c", sequence: 1 }, op: "set", payload: {}, state: "pending" };
      await driver.appendMutation({ ...base, idStr: "o1", storeKey: "a" });
      await driver.appendMutation({ ...base, idStr: "o2", storeKey: "b" });
      await driver.appendMutation({ ...base, idStr: "o3", storeKey: "a" });
      await driver.markMutationsCommitted(["o1"]);
      await driver.markMutationRejected("o2");
      assert.deepEqual((await driver.getPendingMutations("a")).map((m) => m.idStr), ["o3"]);
      assert.ok(idb.records("mix_sync_db", "mutation_log").has("o3"), "the log lives in IndexedDB");
      await driver.clear();
    });
  });

  it("uses the IndexedDB driver for snapshots when OPFS is unavailable or getDirectory is refused", async () => {
    await withOpfs(
      async ({ idb }) => {
        const key = uniqueKey("no-opfs");
        const driver = new OpfsDriver();
        await driver.init();
        await driver.setItem(key, { n: 1 });
        assert.deepEqual(await driver.getItem(key), { n: 1 });
        assert.deepEqual(idb.records("mix_sync_db", "snapshots").get(key).value, { n: 1 });
        await driver.removeItem(key);
        assert.equal(await driver.getItem(key), null);
        await driver.clear();
      },
      { navigatorValue: { storage: {} } }
    );
    await withOpfs(
      async () => {
        const key = uniqueKey("refused");
        const driver = new OpfsDriver();
        await driver.init();
        await driver.setItem(key, "v");
        assert.equal(await driver.getItem(key), "v");
        await driver.clear();
      },
      { navigatorValue: { storage: { getDirectory: async () => { throw Object.assign(new Error("denied"), { name: "SecurityError" }); } } } }
    );
  });
});
