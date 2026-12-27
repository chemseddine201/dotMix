/* global setImmediate, URL */
// Legacy v1 convergence fix (owner decision D6): data stored by the legacy engine before the fix
// keeps its meaning.
// The fixture tests/fixtures/legacy-v1/stored-snapshots.json was written by the ReplicableArray of
// 6ae9a86 (before the fix) with tests/fixtures/legacy-v1/gen-legacy-fixture.mjs: 24 random
// histories with ties (equal index keys), tombstones, updates, moves, and compaction, each with the
// items, order and values the old code showed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ReplicableArray } from "../../../packages/sync/dist/crdt/array.js";
import { generateKeyBetween } from "../../../packages/sync/dist/crdt/fractional.js";
import { SyncEngine } from "../../../packages/sync/dist/engine/engine.js";
import { MockTransportChannel } from "../../../packages/sync/dist/engine/channel.js";
import { MemoryDriver } from "../../../packages/sync/dist/storage/memory.js";
import { MemoryStoreBackend } from "../../../packages/sync/dist/storage/memory-backend.js";
import { syncCollection } from "../../../packages/sync/dist/primitives/syncCollection.js";
import { ProductionV1MigrationRunner } from "../../../packages/sync/dist/migration/runner.js";
import { recoverFromStoreOnBoot } from "../../../packages/sync/dist/storage/boot-recovery.js";
import { computeCommittedItems } from "../../../packages/sync/dist/adapter/projection.js";

const { cases } = JSON.parse(fs.readFileSync(new URL("../../fixtures/legacy-v1/stored-snapshots.json", import.meta.url), "utf8"));
const clone = (value) => JSON.parse(JSON.stringify(value));
const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

function assertSameAsStored(array, storedCase, label) {
  assert.deepEqual(array.toArray(), storedCase.expectedItems, `${label}: items`);
  assert.deepEqual(array.getSortedEntries().map((entry) => entry.id), storedCase.expectedOrder, `${label}: order`);
  for (const [id, value] of Object.entries(storedCase.expectedValues)) {
    assert.deepEqual(array.get(id), value, `${label}: value of ${id}`);
  }
}

async function migrate(entries, mutations = []) {
  const store = new MemoryStoreBackend();
  await store.open();
  const outcome = await new ProductionV1MigrationRunner().runV1Migration("todos", store, {
    legacySnapshotPayload: entries,
    legacyMutationsPayload: mutations,
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const booted = await recoverFromStoreOnBoot(store, "todos");
  assert.equal(booted.ok, true);
  const visible = [...booted.engine.entriesState.values()].filter((entry) => !entry.deleted);
  return { items: computeCommittedItems(booted.engine.entriesState), visible };
}

/** Every gap of the migrated list (ends included) takes a new key from the replicated engine's generator. */
function assertInsertableEverywhere(items, visible, label) {
  const keyOf = new Map(visible.map((entry) => [entry.externalId, entry.pos.indexKey]));
  const keys = items.map((item) => keyOf.get(item.id));
  for (let index = 0; index <= keys.length; index += 1) {
    const previous = index > 0 ? keys[index - 1] : null;
    const next = index < keys.length ? keys[index] : null;
    const key = generateKeyBetween(previous, next);
    assert.ok((previous === null || key > previous) && (next === null || key < next), `${label}: gap ${index} gets a key in range`);
  }
}

describe("legacy v1 data stored before the convergence fix", () => {
  it("the fixture covers ties, tombstones and compaction", () => {
    assert.equal(cases.length, 24);
    assert.ok(cases.reduce((sum, storedCase) => sum + storedCase.ties, 0) >= 20, "many tied index keys");
    assert.ok(cases.some((storedCase) => storedCase.entries.some((entry) => entry.deleted)), "tombstones");
    assert.ok(cases.some((storedCase) => storedCase.snapshotState?.purgedTombstoneIds.length > 0), "compacted tombstones");
    assert.ok(cases.every((storedCase) => storedCase.entries.every((entry) => !("positionId" in entry))), "old format only");
  });

  it("loads with the same items, order and values as the old code showed", () => {
    for (const storedCase of cases) {
      assertSameAsStored(new ReplicableArray(clone(storedCase.entries)), storedCase, `seed ${storedCase.seed}`);
      if (storedCase.snapshotState) {
        const restored = new ReplicableArray(clone(storedCase.snapshotState));
        assertSameAsStored(restored, storedCase, `seed ${storedCase.seed} (snapshot state)`);
        assert.equal(restored.getCompactionHorizon(), storedCase.snapshotState.compactionHorizon);
        for (const purgedId of storedCase.snapshotState.purgedTombstoneIds) {
          const stale = { id: purgedId, indexKey: "a", value: { id: purgedId }, deleted: false, mutationId: { timestamp: 1, clientId: "old", sequence: 1 } };
          assert.equal(restored.merge([stale]).rejectedStale, 1, "a purged id is still fenced");
        }
      }
    }
  });

  it("keeps working after load: an insert lands in every gap, even between tied items, and is saved", () => {
    for (const storedCase of cases) {
      const order = storedCase.expectedOrder;
      for (let gap = 0; gap <= order.length; gap += 1) {
        const array = new ReplicableArray(clone(storedCase.entries));
        array.insert("new", { id: "new" }, { timestamp: 10_000, clientId: "zed", sequence: 1 }, gap);
        const expected = [...order.slice(0, gap), "new", ...order.slice(gap)];
        assert.deepEqual(array.getSortedEntries().map((entry) => entry.id), expected, `seed ${storedCase.seed}, gap ${gap}`);
        const reloaded = new ReplicableArray(clone(array.toJSON()));
        assert.deepEqual(reloaded.getSortedEntries().map((entry) => entry.id), expected, "the new format saves and reloads");
      }
    }
  });

  it("a legacy collection opened on a driver holding old data shows it unchanged", async () => {
    for (const storedCase of cases.slice(0, 6)) {
      const driver = new MemoryDriver();
      await driver.setItem("todos", clone(storedCase.entries));
      const engine = new SyncEngine({ clientId: "reader", driver, initialOnline: false });
      const list = syncCollection({ key: "todos", engine: "legacy", syncEngine: engine });
      await list.ready;
      assert.deepEqual(list.items(), storedCase.expectedItems, `seed ${storedCase.seed}`);
      engine.destroy();
    }
  });

  it("a move stored by an older version (target index, no index key) still applies on a peer", async () => {
    const senderChannel = new MockTransportChannel();
    const receiverChannel = new MockTransportChannel();
    senderChannel.peerChannel = receiverChannel;
    receiverChannel.peerChannel = senderChannel;
    const receiver = new SyncEngine({ clientId: "receiver", driver: new MemoryDriver(), channel: receiverChannel, initialOnline: true });
    const list = syncCollection({ key: "todos", engine: "legacy", syncEngine: receiver });
    await list.ready;
    const mutation = (sequence, op, payload) => ({
      id: { timestamp: sequence, clientId: "old-peer", sequence },
      idStr: `${sequence}-old-peer-${sequence}`,
      storeKey: "todos",
      op,
      payload,
      state: "pending",
      createdAt: 0,
    });
    await senderChannel.send({
      clientId: "old-peer",
      mutations: [
        mutation(1, "insert", { id: "a", value: { id: "a" }, indexKey: "a" }),
        mutation(2, "insert", { id: "b", value: { id: "b" }, indexKey: "b" }),
        mutation(3, "insert", { id: "c", value: { id: "c" }, indexKey: "c" }),
        mutation(4, "move", { id: "c", targetIndex: 0 }),
      ],
    });
    await settle();
    assert.deepEqual(list.items().map((item) => item.id), ["c", "a", "b"]);
    receiver.destroy();
  });

  it("migrates to the replicated engine with the same items in the same order", async () => {
    for (const storedCase of cases) {
      const { items } = await migrate(clone(storedCase.entries));
      assert.deepEqual(items.map((item) => item.id), storedCase.expectedOrder, `seed ${storedCase.seed}`);
    }
  });

  it("after migration the replicated engine can insert in every gap", async () => {
    for (const storedCase of cases) {
      const { items, visible } = await migrate(clone(storedCase.entries));
      assertInsertableEverywhere(items, visible, `seed ${storedCase.seed}`);
    }
  });
});

describe("legacy v1 data written after the convergence fix", () => {
  /** A legacy array with tied keys, inserts between them, and entries known only from an update. */
  function writtenByNewCode(seed) {
    let state = seed;
    const random = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const array = new ReplicableArray();
    let count = 0;
    for (let step = 0; step < 25; step += 1) {
      const mutationId = { timestamp: step + 1, clientId: random() < 0.5 ? "x" : "y", sequence: step };
      const visible = array.getSortedEntries();
      const id = `i${count++}`;
      if (visible.length > 0 && random() < 0.35) {
        array.insertWithKey(id, { id, step }, visible[Math.floor(random() * visible.length)].indexKey, mutationId);
      } else if (random() < 0.1) {
        array.update(`ghost${step}`, { step }, mutationId); // update before its insert: a placeholder
      } else {
        array.insert(id, { id, step }, mutationId, Math.floor(random() * (visible.length + 1)));
      }
    }
    return array;
  }

  it("migrates with the same visible items and order, and the replicated engine can insert in every gap", async () => {
    let withCompositeKeys = 0;
    for (let seed = 1; seed <= 30; seed += 1) {
      const array = writtenByNewCode(seed);
      const stored = clone(array.toJSON());
      if (stored.some((entry) => entry.indexKey.includes("!"))) withCompositeKeys += 1;
      const { items, visible } = await migrate(stored);
      assert.deepEqual(items.map((item) => item.id), array.getSortedEntries().map((entry) => entry.id), `seed ${seed}: order`);
      assert.deepEqual(items.map(({ id, step }) => ({ id, step })), array.toArray(), `seed ${seed}: values`);
      assertInsertableEverywhere(items, visible, `seed ${seed}`);
    }
    assert.ok(withCompositeKeys >= 10, `composite keys in ${withCompositeKeys} of 30 histories`);
  });
});
