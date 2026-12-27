/* global setTimeout */
// Primary-only writes for tabs that share one IndexedDB store (owner decision, 2026-12-26).
// Before: every tab wrote. Two tabs on one store load the same replica identity and allocate the
// same next sequence, so one tab's insert overwrote the other's in the store and was lost without
// any error (a fresh tab saw only one of two inserts). Now exactly one tab is primary and writes;
// a follower tab is read-only: isReadOnly() says so and every write rejects with
// SYNC_TAB_READ_ONLY. A follower takes over, after reloading the store, once the primary closes.
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { IndexedDbStoreBackend, MemoryDriver, MemoryStoreBackend, SyncEngine, syncCollection } from "../../../packages/sync/dist/index.js";
import { createMockIDBFactory } from "../../../packages/sync/dist/storage/idb-schema.js";

const opened = new Set();
afterEach(async () => {
  for (const tab of opened) await tab.close();
  opened.clear();
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitUntil(predicate, what, deadlineMs = 10_000) {
  const end = Date.now() + deadlineMs;
  while (!predicate()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

function tabOpener(key) {
  const factory = createMockIDBFactory();
  return async () => {
    const tab = syncCollection({ key, engine: "replicated", driver: new IndexedDbStoreBackend(`dotmix_sync:${key}`, factory), syncEngine: new SyncEngine({ driver: new MemoryDriver() }) });
    opened.add(tab);
    await tab.ready;
    return tab;
  };
}
async function closeTab(tab) {
  opened.delete(tab);
  await tab.close();
}
const ids = (tab) => tab.items().map((item) => item.id).sort();
const outcome = (promise) => promise.then(() => "ok", (error) => error?.code ?? String(error));

describe("primary-only writes on a shared IndexedDB store", () => {
  it("two tabs opened together: one insert lands, the other is refused, nothing is lost silently", async () => {
    const open = tabOpener("together");
    const [a, b] = await Promise.all([open(), open()]);
    const results = await Promise.all([outcome(a.insert({ id: "from-a" })), outcome(b.insert({ id: "from-b" }))]);
    assert.deepEqual([...results].sort(), ["SYNC_TAB_READ_ONLY", "ok"], `results ${results}`);
    const [writer, reader] = results[0] === "ok" ? [a, b] : [b, a];
    assert.equal(writer.isReadOnly(), false);
    assert.equal(reader.isReadOnly(), true);
    const written = results[0] === "ok" ? "from-a" : "from-b";
    await closeTab(a);
    await closeTab(b);
    const fresh = await open();
    assert.deepEqual(ids(fresh), [written], "the accepted insert is in the store");
  });

  it("a tab opened next to a primary is read-only: every write rejects and its items stay unchanged", async () => {
    const open = tabOpener("second");
    const primary = await open();
    await primary.insert({ id: "first" });
    const follower = await open();
    assert.equal(primary.isReadOnly(), false);
    assert.equal(follower.isReadOnly(), true);
    await waitUntil(() => ids(follower).includes("first"), "the follower to load the primary's item");
    for (const write of [
      () => follower.insert({ id: "nope" }),
      () => follower.update("first", { label: "x" }),
      () => follower.delete("first"),
      () => follower.clear(),
    ]) {
      await assert.rejects(write(), (error) => error.code === "SYNC_TAB_READ_ONLY" && error.name === "SyncReadOnlyTabError");
    }
    assert.deepEqual(ids(follower), ["first"]);
    assert.equal(follower.pendingCount(), 0, "no optimistic intent left behind");
    const remote = await follower.enableRemoteSync("SEED_NEW_REMOTE_EPOCH");
    assert.equal(remote.code, "SYNC_TAB_READ_ONLY");
  });

  it("when the primary closes, the follower takes over with the latest store contents", async () => {
    const open = tabOpener("takeover");
    const primary = await open();
    const follower = await open();
    assert.equal(follower.isReadOnly(), true);
    await primary.insert({ id: "by-primary" });
    await closeTab(primary);
    await waitUntil(() => follower.isReadOnly() === false, "the follower to take over");
    await follower.insert({ id: "by-new-primary" });
    await closeTab(follower);
    const fresh = await open();
    assert.deepEqual(ids(fresh), ["by-new-primary", "by-primary"]);
  });

  it("collections on private stores are never read-only", async () => {
    const tabs = [];
    for (let index = 0; index < 2; index += 1) {
      const store = new MemoryStoreBackend();
      await store.open();
      const tab = syncCollection({ key: "private", engine: "replicated", driver: store, syncEngine: new SyncEngine({ driver: new MemoryDriver() }) });
      opened.add(tab);
      await tab.ready;
      tabs.push(tab);
    }
    for (const [index, tab] of tabs.entries()) {
      assert.equal(tab.isReadOnly(), false);
      await tab.insert({ id: `private-${index}` });
    }
  });
});

/** An in-process stand-in for navigator.locks: exclusive, first come first served. */
function createFakeLockManager() {
  const held = new Map();
  const waiting = new Map();
  const grant = (name, callback, settle) => {
    held.set(name, true);
    Promise.resolve(callback({ name })).then(settle.resolve, settle.reject).finally(() => {
      held.delete(name);
      const next = waiting.get(name)?.shift();
      if (next) grant(name, next.callback, next.settle);
    });
  };
  return {
    request(name, options, callback) {
      return new Promise((resolve, reject) => {
        const settle = { resolve, reject };
        if (!held.get(name)) return grant(name, callback, settle);
        if (options.ifAvailable) return Promise.resolve(callback(null)).then(resolve, reject);
        const entry = { callback, settle };
        const queue = waiting.get(name) ?? [];
        queue.push(entry);
        waiting.set(name, queue);
        options.signal?.addEventListener("abort", () => {
          const index = queue.indexOf(entry);
          if (index >= 0) queue.splice(index, 1);
          reject(new Error("AbortError"));
        });
      });
    },
  };
}

describe("primary election", async () => {
  const { MultiTabCoordinator } = await import("../../../packages/sync/dist/transport/multi-tab.js");
  const { electSharedStorePrimary } = await import("../../../packages/sync/dist/transport/primary-election.js");
  const coordinators = [];
  afterEach(() => {
    for (const coordinator of coordinators.splice(0)) coordinator.dispose();
  });
  const coordinator = (collectionId, tabIdentifier) => {
    const created = new MultiTabCoordinator({ collectionId, tabIdentifier });
    coordinators.push(created);
    return created;
  };

  it("with a lock manager, one holder is primary and the next in line takes over at a higher term", async () => {
    const locks = createFakeLockManager();
    const first = coordinator("elect-lock", "tab-z");
    const second = coordinator("elect-lock", "tab-a");
    const firstElection = await electSharedStorePrimary(first, { lockManager: locks });
    const secondElection = await electSharedStorePrimary(second, { lockManager: locks });
    assert.equal(firstElection.mode, "lock");
    assert.deepEqual([first.isPrimary(), second.isPrimary()], [true, false], "the lock decides, not the tab identifier");
    await waitUntil(() => second.getLeaseRecord()?.leaseHolderTabId === "tab-z", "the follower to hear the primary");
    firstElection.dispose();
    first.dispose();
    await waitUntil(() => second.isPrimary(), "the waiting tab to get the lock");
    assert.equal(second.getFencingTerm(), 2);
    secondElection.dispose();
  });

  it("a heartbeat lease cannot demote the tab that holds the lock", async () => {
    const holder = coordinator("elect-lock-fence", "tab-z");
    const election = await electSharedStorePrimary(holder, { lockManager: createFakeLockManager() });
    assert.equal(holder.getFencingTerm(), 1);
    const intruder = coordinator("elect-lock-fence", "tab-0");
    assert.equal(intruder.acquirePrimaryLease(), true, "a same-term lease with a smaller tab identifier");
    await sleep(100);
    assert.equal(holder.isPrimary(), true);
    assert.equal(holder.assertActivePrimary().ok, true, "the holder may still write");
    election.dispose();
  });

  it("navigator.locks is used when the runtime has it; null forces the heartbeat lease", async () => {
    const real = await electSharedStorePrimary(coordinator("elect-default", "tab-1"));
    assert.equal(real.mode, globalThis.navigator?.locks ? "lock" : "heartbeat");
    real.dispose();
    const fallback = await electSharedStorePrimary(coordinator("elect-fallback", "tab-1"), { lockManager: null });
    assert.equal(fallback.mode, "heartbeat");
    fallback.dispose();
  });

  it("heartbeat fallback: a tab that boots next to a primary stays follower, and takes over when it is released", async () => {
    const primary = coordinator("elect-heartbeat", "tab-z");
    const follower = coordinator("elect-heartbeat", "tab-a");
    const primaryElection = await electSharedStorePrimary(primary, { lockManager: null });
    const followerElection = await electSharedStorePrimary(follower, { lockManager: null });
    assert.deepEqual([primary.isPrimary(), follower.isPrimary()], [true, false], "the query found the primary");
    primaryElection.dispose();
    primary.releasePrimaryLease();
    await waitUntil(() => follower.isPrimary(), "the follower to take the released lease");
    assert.equal(follower.getFencingTerm(), 2);
    followerElection.dispose();
  });
});
