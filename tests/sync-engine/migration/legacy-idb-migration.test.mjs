/* global setTimeout */
// SY-11: migration from data written by the real legacy engine.
// The existing migration tests hand-write v1 records. Here the legacy engine itself (engine
// "legacy", IndexedDbDriver) writes mix_sync_db on a fake indexedDB, including a mutation made while
// offline; the real reader (migration/legacy-source.ts) reads it back and the production runner
// migrates it. Checked: the migrated collection shows exactly the legacy items, values and order;
// the legacy database is not modified until finalizeMigration; an interruption at either stage
// resumes to the same result with no duplicate; finalize removes only that collection's records.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { IndexedDbDriver, MemoryStoreBackend, SyncEngine, syncCollection } from "../../../packages/sync/dist/index.js";
import { ProductionV1MigrationRunner } from "../../../packages/sync/dist/migration/runner.js";
import { finalizeMigration } from "../../../packages/sync/dist/migration/finalize.js";
import { deleteLegacyCollection, readLegacyCollection } from "../../../packages/sync/dist/migration/legacy-source.js";
import { recoverFromStoreOnBoot } from "../../../packages/sync/dist/storage/boot-recovery.js";
import { computeCommittedItems } from "../../../packages/sync/dist/adapter/projection.js";
import { createFakeIndexedDB, createFakeLocalStorage, withGlobals } from "../storage/fake-browser-storage.mjs";

/** A connected channel that delivers nothing: mutations made while offline stay pending in the log. */
const idleChannel = () => ({ send: async () => {}, onReceive: () => () => {}, close() {} });

const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** Writes two collections with the legacy engine on a fresh fake indexedDB; returns it and the items it shows. */
async function writeWithLegacyEngine() {
  const idb = createFakeIndexedDB();
  const legacyItems = await withGlobals({ indexedDB: idb.factory, localStorage: createFakeLocalStorage() }, async () => {
    const online = new SyncEngine({ clientId: "legacy-client", driver: new IndexedDbDriver(), channel: idleChannel(), initialOnline: true });
    const todos = syncCollection({ key: "todos", engine: "legacy", driver: "indexeddb", syncEngine: online });
    await todos.ready;
    await todos.insert({ id: "a", title: "Alpha", done: false });
    await todos.insert({ id: "b", title: "Beta", done: true });
    await todos.insert({ id: "c", title: "Gamma", done: false });
    await todos.update("a", { title: "Alpha edited" });
    await todos.delete("b");
    await todos.reorder(1, 0);
    const other = syncCollection({ key: "other", engine: "legacy", driver: "indexeddb", syncEngine: online });
    await other.ready;
    await other.insert({ id: "z", title: "Other collection" });
    online.goOffline();
    await todos.insert({ id: "d", title: "Written offline" });
    await settle();
    return todos.items().map((item) => ({ ...item }));
  });
  return { idb, legacyItems };
}

/** What a replicated collection on this engine shows (the adapter's own projection). */
function visibleItems(engine) {
  const items = computeCommittedItems(engine.entriesState);
  assert.equal(new Set(items.map((item) => item.id)).size, items.length, "no duplicate item");
  return items;
}

async function migrate(legacy, interruptAtStage, store) {
  const runner = new ProductionV1MigrationRunner();
  return runner.runV1Migration("todos", store, {
    legacySnapshotPayload: legacy.snapshotEntries,
    legacyMutationsPayload: legacy.mutations,
    ...(interruptAtStage ? { interruptAtStage } : {}),
  });
}

const comparable = (items) => items.map(({ id, title, done }) => ({ id, title, ...(done === undefined ? {} : { done }) }));

describe("migration from data written by the legacy engine", () => {
  it("reads the legacy database as the legacy engine wrote it and migrates exactly its items", async () => {
    const { idb, legacyItems } = await writeWithLegacyEngine();
    assert.deepEqual(legacyItems.map((item) => item.id), ["c", "a", "d"], "legacy view after edit, delete, reorder and an offline insert");

    const legacy = await readLegacyCollection("todos", idb.factory);
    assert.ok(legacy, "the reader finds the legacy collection");
    assert.ok(legacy.snapshotEntries.length >= 3, "snapshot entries as ArrayEntry records");
    assert.ok(legacy.mutations.every((mutation) => mutation.storeKey === "todos"), "only this collection's mutations");
    const pendingOps = new Set(legacy.mutations.filter((mutation) => mutation.state === "pending").map((mutation) => mutation.op));
    for (const op of ["insert", "update", "delete", "move"]) assert.ok(pendingOps.has(op), `a pending ${op} in the legacy log (${[...pendingOps]})`);
    assert.equal(await readLegacyCollection("missing", idb.factory), undefined);

    const before = JSON.stringify([...idb.records("mix_sync_db", "snapshots")], null, 0) + JSON.stringify([...idb.records("mix_sync_db", "mutation_log")]);
    const store = new MemoryStoreBackend();
    await store.open();
    const outcome = await migrate(legacy, undefined, store);
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    const after = JSON.stringify([...idb.records("mix_sync_db", "snapshots")], null, 0) + JSON.stringify([...idb.records("mix_sync_db", "mutation_log")]);
    assert.equal(after, before, "migration does not modify the legacy database");

    const booted = await recoverFromStoreOnBoot(store, "todos");
    assert.equal(booted.ok, true);
    assert.deepEqual(comparable(visibleItems(booted.engine)), comparable(legacyItems), "same items, values and order");
  });

  for (const stage of ["archive_written", "entries_migrated"]) {
    it(`an interruption at ${stage} resumes to the same items with no duplicate`, async () => {
      const { idb, legacyItems } = await writeWithLegacyEngine();
      const legacy = await readLegacyCollection("todos", idb.factory);
      const store = new MemoryStoreBackend();
      await store.open();
      const interrupted = await migrate(legacy, stage, store);
      assert.equal(interrupted.ok, false);
      assert.equal(interrupted.status, "pending");
      const runner = new ProductionV1MigrationRunner();
      assert.equal(await runner.isMigrationRequired("todos", store, true), true, "a half-done migration is still required");
      const resumed = await migrate(legacy, undefined, store);
      assert.equal(resumed.ok, true, JSON.stringify(resumed));
      const booted = await recoverFromStoreOnBoot(store, "todos");
      assert.deepEqual(comparable(visibleItems(booted.engine)), comparable(legacyItems));
      assert.equal(await runner.isMigrationRequired("todos", store, true), false, "done once completed");
    });
  }

  it("finalize removes only this collection from the legacy database, once the checkpoint verifies", async () => {
    const { idb } = await writeWithLegacyEngine();
    const legacy = await readLegacyCollection("todos", idb.factory);
    const store = new MemoryStoreBackend();
    await store.open();
    const early = await finalizeMigration("todos", { store, legacyFactory: idb.factory });
    assert.equal(early.ok, false, "nothing to finalize before the migration");
    assert.match(early.detail, /stage: none/);
    assert.equal((await migrate(legacy, undefined, store)).ok, true);
    assert.deepEqual(await finalizeMigration("todos", { store, legacyFactory: idb.factory }), { ok: true });
    assert.equal(await readLegacyCollection("todos", idb.factory), undefined, "todos is gone from the legacy database");
    const other = await readLegacyCollection("other", idb.factory);
    assert.ok(other, "the other collection is untouched");
    assert.ok(other.snapshotEntries.some((entry) => entry.id === "z"));
    assert.deepEqual(await finalizeMigration("todos", { store, legacyFactory: idb.factory }), { ok: true }, "finalize is idempotent");
    await deleteLegacyCollection("todos", idb.factory);
  });
});
