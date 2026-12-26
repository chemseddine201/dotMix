/* global setTimeout */
// Multi-tab lease (SY-2). Before: the replicated adapter created a MultiTabCoordinator but never
// took the lease or watched for a stalled primary, so follower refresh never fired; two tabs that
// took term 1 before hearing each other both stayed primary (equal terms never demoted); and a
// coordinator's configured stale timeout had no effect on takeover (the lease check used the
// global 10 s constant).
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { MultiTabCoordinator } from "../../../packages/sync/dist/transport/multi-tab.js";
import { IndexedDbStoreBackend, MemoryDriver, SyncEngine, syncCollection } from "../../../packages/sync/dist/index.js";
import { createMockIDBFactory } from "../../../packages/sync/dist/storage/idb-schema.js";
import { createBroadcastHub } from "./fakes.mjs";

describe("MultiTabCoordinator lease election", () => {
  let hub;
  let now;
  const clock = () => now;
  beforeEach(() => {
    mock.timers.enable({ apis: ["setInterval"] });
    hub = createBroadcastHub();
    now = 1_000_000;
  });
  afterEach(() => mock.timers.reset());
  const tab = (id, options = {}) =>
    new MultiTabCoordinator({ collectionId: "items", tabIdentifier: id, clock, broadcastChannelFactory: hub.factory, heartbeatIntervalMilliseconds: 1_000, ...options });

  it("two tabs that both took term 1 before hearing each other end with exactly one primary", () => {
    hub.setPartitioned(true);
    const tabB = tab("tab-b");
    const tabA = tab("tab-a");
    assert.equal(tabB.acquirePrimaryLease(), true);
    assert.equal(tabA.acquirePrimaryLease(), true);
    assert.equal(tabA.getFencingTerm(), 1);
    assert.equal(tabB.getFencingTerm(), 1);
    hub.setPartitioned(false);
    mock.timers.tick(1_000);
    assert.deepEqual([tabA.isPrimary(), tabB.isPrimary()], [true, false], "the smaller tab identifier keeps the lease");
    assert.equal(tabB.getLeaseRecord().leaseHolderTabId, "tab-a");
    assert.equal(tabA.getLeaseRecord().leaseHolderTabId, "tab-a");
    mock.timers.tick(5_000);
    assert.deepEqual([tabA.isPrimary(), tabB.isPrimary()], [true, false], "and it stays that way");
    tabA.dispose();
    tabB.dispose();
  });

  it("a follower takes over after the configured stale timeout, not the global 10 s", () => {
    const tabA = tab("tab-a");
    const tabB = tab("tab-b", { staleTimeoutMilliseconds: 2_000 });
    tabA.acquirePrimaryLease();
    tabB.startFollowerMonitoring();
    mock.timers.tick(1_000);
    tabA.dispose(); // the primary tab closes
    now += 2_000;
    mock.timers.tick(2_000);
    assert.equal(tabB.isPrimary(), true);
    assert.equal(tabB.getFencingTerm(), 2);
    tabB.dispose();
  });
});

describe("replicated adapter tabs sharing one IndexedDB store", () => {
  const opened = [];
  afterEach(async () => {
    for (const collection of opened.splice(0)) await collection.close();
  });

  async function waitUntil(predicate, description, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (Date.now() > deadline) assert.fail(`timed out after ${timeoutMs} ms waiting for ${description}`);
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    }
  }

  it("take the lease at boot, elect exactly one primary, and the follower refreshes after the primary commits", async () => {
    const factory = createMockIDBFactory();
    const openTab = async () => {
      // Each tab has its own SyncEngine (one per page), so syncCollection does not hand back the
      // first tab's instance for the same key.
      const syncEngine = new SyncEngine({ driver: new MemoryDriver(), initialOnline: true });
      const collection = syncCollection({ key: "shared-tabs", engine: "replicated", driver: new IndexedDbStoreBackend("dotmix_sync:shared-tabs", factory), syncEngine });
      opened.push(collection);
      await collection.ready;
      return collection;
    };
    const first = await openTab();
    const second = await openTab();
    assert.notEqual(first, second);
    assert.equal(second.engineInstance.meta.replicaId, first.engineInstance.meta.replicaId, "both tabs are the same replica");
    const coordinators = [first.multiTabCoordinator, second.multiTabCoordinator];
    assert.ok(coordinators.every(Boolean), "each tab runs a coordinator");
    await waitUntil(() => coordinators.filter((coordinator) => coordinator.isPrimary()).length === 1, "exactly one primary");
    const primary = coordinators[0].isPrimary() ? first : second;
    const follower = primary === first ? second : first;
    // With Web Locks (Node 24, browsers) the follower never takes a term itself; it learns the
    // primary's from its heartbeat.
    await waitUntil(() => follower.multiTabCoordinator.getFencingTerm() >= 1, "the follower to know the primary's term");

    await primary.insert({ id: "from-primary", n: 1 });
    await waitUntil(() => follower.items().some((item) => item.id === "from-primary"), "the follower to refresh from the shared store");
    assert.deepEqual(follower.items(), primary.items());
  });
});
