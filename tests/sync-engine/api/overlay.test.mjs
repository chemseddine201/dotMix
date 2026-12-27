/* global setTimeout, crypto */
/**
 * @dotmix/sync — API Overlay Test
 *
 * Verifies that collection adapter provides immediate 0ms optimistic UI updates
 * via the overlay host, followed by asynchronous durable commit, without UI flicker
 * or duplicate rendering, and cleanly rolls back on mutation failure or rejection.
 *
 * Rules: N1-N8 compliant, zero forbidden identifiers, file <= 500 lines.
 */

import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  syncCollection,
  SyncEngine,
  MemoryDriver,
} from "../../../packages/sync/dist/index.js";

// Every collection opened by a test is closed afterwards, so no storage backend or multi-tab
// BroadcastChannel coordinator outlives its test.
const openCollections = [];
function track(collection) {
  openCollections.push(collection);
  return collection;
}
afterEach(async () => {
  for (const collection of openCollections.splice(0)) await collection.close();
});

// Waits for an asynchronous outcome by polling it, never by a fixed sleep: the compensating commit
// of a rollback signs an operation with WebCrypto, which can take far longer than a few
// milliseconds on a loaded machine (the coverage-run failure "3 !== 2" was a 20 ms sleep).
async function waitUntil(predicate, description, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail(`timed out after ${timeoutMs} ms waiting for ${description}`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 5));
  }
}

describe("API: Optimistic Overlay & Reconciliation", () => {
  it("provides 0ms synchronous visible update on insert, update, delete, and reorder", async () => {
    const memoryDriverInstance = new MemoryDriver();
    const syncEngineInstance = new SyncEngine({
      clientId: "overlay-client-1",
      driver: memoryDriverInstance,
      initialOnline: true,
    });

    const collection = track(syncCollection({
      key: "overlay-todos",
      engine: "replicated",
      driver: memoryDriverInstance,
      syncEngine: syncEngineInstance,
      initialItems: [
        { id: "item-init", title: "Existing Task", completed: false },
      ],
    }));

    assert.strictEqual(collection.items().length, 1);
    assert.strictEqual(collection.isPending(), false);
    assert.strictEqual(collection.pendingCount(), 0);

    // 1. Synchronous visible insert (0ms before await)
    const insertPromise = collection.insert({
      id: "item-overlay-1",
      title: "Optimistic Insert",
      completed: false,
    });

    // Verification: visible in collection.items() IMMEDIATELY, before insertPromise finishes!
    const itemsImmediatelyAfterInsert = collection.items();
    assert.strictEqual(itemsImmediatelyAfterInsert.length, 2);
    assert.strictEqual(itemsImmediatelyAfterInsert[1].id, "item-overlay-1");
    assert.strictEqual(itemsImmediatelyAfterInsert[1].title, "Optimistic Insert");

    const insertMutationRecord = await insertPromise;
    assert.strictEqual(insertMutationRecord.op, "insert");

    // 2. Synchronous visible update (0ms before await)
    const updatePromise = collection.update("item-overlay-1", {
      title: "Updated Title Immediately",
      completed: true,
    });

    const itemsImmediatelyAfterUpdate = collection.items();
    const updatedTargetItem = itemsImmediatelyAfterUpdate.find(
      (candidateItem) => candidateItem.id === "item-overlay-1"
    );
    assert.ok(updatedTargetItem);
    assert.strictEqual(updatedTargetItem.title, "Updated Title Immediately");
    assert.strictEqual(updatedTargetItem.completed, true);

    await updatePromise;

    // 3. Synchronous visible reorder (0ms before await)
    const reorderPromise = collection.reorder(1, 0);
    const itemsImmediatelyAfterReorder = collection.items();
    assert.strictEqual(itemsImmediatelyAfterReorder[0].id, "item-overlay-1");
    assert.strictEqual(itemsImmediatelyAfterReorder[1].id, "item-init");

    await reorderPromise;

    // 4. Synchronous visible delete (0ms before await)
    const deletePromise = collection.delete("item-overlay-1");
    const itemsImmediatelyAfterDelete = collection.items();
    assert.strictEqual(itemsImmediatelyAfterDelete.length, 1);
    assert.strictEqual(itemsImmediatelyAfterDelete[0].id, "item-init");

    await deletePromise;
  });

  it("maintains authoritative items upon commit without duplicate entries", async () => {
    const memoryDriverInstance = new MemoryDriver();
    const syncEngineInstance = new SyncEngine({
      clientId: "commit-client-1",
      driver: memoryDriverInstance,
      initialOnline: true,
    });

    const collection = track(syncCollection({
      key: "commit-todos",
      engine: "replicated",
      driver: memoryDriverInstance,
      syncEngine: syncEngineInstance,
    }));
    await collection.ready;

    const insertMutationRecord = await collection.insert({
      id: "item-committed",
      title: "Committed Task",
    });

    // In a standalone collection with memory driver, SyncEngine commits mutations locally
    // Verify item remains visible and no duplicate rendering occurs
    const currentItems = collection.items();
    const matchingEntries = currentItems.filter(
      (candidateItem) => candidateItem.id === "item-committed"
    );
    assert.strictEqual(matchingEntries.length, 1);
    assert.strictEqual(matchingEntries[0].title, "Committed Task");
    assert.strictEqual(insertMutationRecord.op, "insert");
  });

  it("cleanly reverts state upon rollback without corrupting remaining items", async () => {
    const memoryDriverInstance = new MemoryDriver();
    const syncEngineInstance = new SyncEngine({
      clientId: "rollback-client-1",
      driver: memoryDriverInstance,
      initialOnline: true,
    });

    const collection = track(syncCollection({
      key: "rollback-todos",
      engine: "replicated",
      driver: memoryDriverInstance,
      syncEngine: syncEngineInstance,
      initialItems: [
        { id: "item-stable-1", title: "Stable Alpha" },
        { id: "item-stable-2", title: "Stable Beta" },
      ],
    }));
    await collection.ready;

    // Insert an item then rollback
    const invalidInsertRecord = await collection.insert({
      id: "item-transient",
      title: "Should Be Reverted",
    });

    assert.strictEqual(collection.items().length, 3);

    collection.rollback(invalidInsertRecord.idStr);
    await waitUntil(
      () => !collection.items().some((candidateItem) => candidateItem.id === "item-transient"),
      "the compensating commit of the rollback"
    );

    const itemsAfterRollback = collection.items();
    assert.strictEqual(itemsAfterRollback.length, 2);
    assert.strictEqual(
      itemsAfterRollback.some((candidateItem) => candidateItem.id === "item-transient"),
      false
    );
    assert.strictEqual(itemsAfterRollback[0].id, "item-stable-1");
    assert.strictEqual(itemsAfterRollback[1].id, "item-stable-2");
  });
  it("rollback still converges when signing the compensating operation is slow (loaded machine)", async () => {
    const originalSign = crypto.subtle.sign;
    crypto.subtle.sign = async (...signArguments) => {
      await new Promise((resolveWait) => setTimeout(resolveWait, 40));
      return originalSign.apply(crypto.subtle, signArguments);
    };
    try {
      const memoryDriverInstance = new MemoryDriver();
      const collection = track(syncCollection({
        key: "rollback-slow-sign",
        engine: "replicated",
        driver: memoryDriverInstance,
        syncEngine: new SyncEngine({ clientId: "rollback-slow-1", driver: memoryDriverInstance, initialOnline: true }),
        initialItems: [{ id: "kept", title: "Kept" }],
      }));
      await collection.ready;
      const record = await collection.insert({ id: "reverted", title: "Reverted" });
      collection.rollback(record.idStr);
      await new Promise((resolveWait) => setTimeout(resolveWait, 20));
      assert.ok(collection.items().some((item) => item.id === "reverted"), "after 20 ms the compensating commit is still being signed");
      await waitUntil(() => collection.items().length === 1, "the compensating commit of the rollback");
      assert.deepEqual(collection.items().map((item) => item.id), ["kept"]);
    } finally {
      crypto.subtle.sign = originalSign;
    }
  });
});
