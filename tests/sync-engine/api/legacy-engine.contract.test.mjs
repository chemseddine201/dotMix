/* global setImmediate, setTimeout, structuredClone */
// Contract tests for the legacy v1 SyncEngine with legacy syncCollection and syncSignal, wired over paired
// MockTransportChannels: replication and acks, offline queueing, server rejection rollback, duplicate
// packets, restart from the driver, peer watermarks and compaction, send failures and teardown.
import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { SyncEngine, getDefaultSyncEngine } from "../../../packages/sync/dist/engine/engine.js";
import { MockTransportChannel } from "../../../packages/sync/dist/engine/channel.js";
import { MemoryDriver } from "../../../packages/sync/dist/storage/memory.js";
import { syncCollection } from "../../../packages/sync/dist/primitives/syncCollection.js";
import { syncSignal } from "../../../packages/sync/dist/primitives/syncSignal.js";

const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

function pair() {
  const aliceChannel = new MockTransportChannel();
  const bobChannel = new MockTransportChannel();
  aliceChannel.peerChannel = bobChannel;
  bobChannel.peerChannel = aliceChannel;
  const alice = new SyncEngine({ clientId: "alice", driver: new MemoryDriver(), channel: aliceChannel, initialOnline: true });
  const bob = new SyncEngine({ clientId: "bob", driver: new MemoryDriver(), channel: bobChannel, initialOnline: true });
  return { alice, bob, aliceChannel, bobChannel };
}

const legacyList = (engine, key = "todos", extra = {}) => syncCollection({ key, engine: "legacy", syncEngine: engine, ...extra });
const titles = (collection) => collection.items().map((item) => item.title);

describe("legacy SyncEngine + syncCollection", () => {
  it("replicates insert, update, reorder and delete, and clears pending state once the peer acknowledges", async () => {
    const { alice, bob } = pair();
    const aliceList = legacyList(alice);
    const bobList = legacyList(bob);
    await aliceList.ready;
    await bobList.ready;
    await aliceList.insert({ id: "1", title: "milk" });
    await aliceList.insert({ id: "2", title: "eggs" });
    await aliceList.update("1", { title: "oat milk" });
    await aliceList.reorder(1, 0);
    await settle();
    assert.deepEqual(titles(bobList), ["eggs", "oat milk"]);
    assert.deepEqual(titles(aliceList), titles(bobList));
    assert.equal(aliceList.pendingCount(), 0, "the peer's acks commit every mutation");
    assert.equal(aliceList.isPending(), false);
    assert.equal(alice.status(), "synced");
    assert.equal(aliceList.status(), "synced");
    assert.equal(aliceList.errorCode(), undefined);
    assert.deepEqual(aliceList.pendingMutations(), []);

    await bobList.delete("2");
    await settle();
    assert.deepEqual(titles(aliceList), ["oat milk"]);
    await assert.rejects(aliceList.reorder(5, 0), /Invalid fromIndex 5/);
    assert.equal(legacyList(alice), aliceList, "the engine returns the same collection for a key");
    alice.destroy();
    bob.destroy();
  });

  it("queues while offline, keeps the peer unchanged, and delivers on reconnect", async () => {
    const { alice, bob } = pair();
    const aliceList = legacyList(alice, "offline");
    const bobList = legacyList(bob, "offline");
    alice.goOffline();
    assert.equal(alice.status(), "offline");
    await aliceList.insert({ id: "a", title: "queued" });
    assert.equal(alice.queue.length, 1);
    assert.equal(alice.status(), "offline");
    assert.deepEqual(titles(bobList), []);
    alice.goOnline();
    await settle();
    assert.deepEqual(titles(bobList), ["queued"]);
    assert.equal(alice.queue.length, 0);
    alice.destroy();
    bob.destroy();
  });

  it("rolls back a mutation the server rejects and marks it rejected in the driver", async () => {
    const aliceChannel = new MockTransportChannel();
    const server = new MockTransportChannel();
    aliceChannel.peerChannel = server;
    server.peerChannel = aliceChannel;
    const driver = new MemoryDriver();
    const alice = new SyncEngine({ clientId: "alice", driver, channel: aliceChannel, initialOnline: true });
    const list = legacyList(alice, "rejections");
    await list.insert({ id: "ok", title: "kept" });
    const rejected = await list.insert({ id: "bad", title: "refused" });
    assert.deepEqual(titles(list), ["kept", "refused"]);
    await server.send({ clientId: "server", acks: [alice.queue[0].idStr], rejections: [{ idStr: rejected.idStr, reason: "forbidden" }] });
    await settle();
    assert.deepEqual(titles(list), ["kept"]);
    assert.deepEqual(await driver.getPendingMutations(), []);
    await server.send({ clientId: "server", rejections: [{ idStr: "unknown-id", reason: "x" }] });
    await settle();
    assert.deepEqual(titles(list), ["kept"], "a rejection for an unknown mutation leaves state unchanged");
    alice.destroy();
  });

  it("is idempotent under duplicated remote packets and ignores its own echoed mutations", async () => {
    const { alice, bob, aliceChannel, bobChannel } = pair();
    const aliceList = legacyList(alice, "dupes");
    const bobList = legacyList(bob, "dupes");
    const sent = [];
    const originalSend = bobChannel.send.bind(bobChannel);
    bobChannel.send = async (packet) => {
      sent.push(structuredClone(packet));
      return originalSend(packet);
    };
    await bobList.insert({ id: "x", title: "once" });
    await settle();
    const insertPacket = sent.find((packet) => packet.mutations?.length > 0);
    for (let copy = 0; copy < 3; copy += 1) aliceChannel.deliver(structuredClone(insertPacket));
    await settle();
    assert.deepEqual(titles(aliceList), ["once"]);
    bobChannel.deliver(structuredClone(insertPacket));
    await settle();
    assert.deepEqual(titles(bobList), ["once"], "an echo of its own mutation is skipped");
    alice.destroy();
    bob.destroy();
  });

  it("restores items from the driver after a restart and resends what is still pending", async () => {
    const driver = new MemoryDriver();
    const first = new SyncEngine({ clientId: "alice", driver, channel: new MockTransportChannel(), initialOnline: false });
    const list = legacyList(first, "restart");
    await list.insert({ id: "p", title: "persisted" });
    first.destroy();

    const aliceChannel = new MockTransportChannel();
    const bobChannel = new MockTransportChannel();
    aliceChannel.peerChannel = bobChannel;
    bobChannel.peerChannel = aliceChannel;
    const bob = new SyncEngine({ clientId: "bob", driver: new MemoryDriver(), channel: bobChannel, initialOnline: true });
    const bobList = legacyList(bob, "restart");
    const restarted = new SyncEngine({ clientId: "alice", driver, channel: aliceChannel, initialOnline: true });
    const restored = legacyList(restarted, "restart");
    assert.deepEqual(titles(restored), ["persisted"], "the synchronous driver snapshot restores items at once");
    await restored.ready;
    await restarted.flush();
    await settle();
    assert.deepEqual(titles(bobList), ["persisted"], "mutations still pending in the driver log are resent");
    assert.deepEqual(await driver.getPendingMutations(), [], "the peer's ack commits them");
    restarted.destroy();
    bob.destroy();
  });

  it("seeds initial items, rolls back locally, compacts tombstones and tracks peer watermarks", async () => {
    const engine = new SyncEngine({ clientId: "solo", driver: new MemoryDriver(), initialOnline: true });
    const list = legacyList(engine, "seeded", { initialItems: [{ id: "s1", title: "first" }, { id: "s2", title: "second" }] });
    await list.ready;
    assert.deepEqual(titles(list), ["first", "second"]);
    await list.delete("s1");
    assert.deepEqual(titles(list), ["second"], "without a channel a mutation commits at once");
    await list.insert({ id: "s3", title: "third" });
    list.rollback();
    list.rollback("not-a-mutation");
    engine.registerPeer("peer-1", 0);
    assert.equal(list.compact(), 0, "a peer that acknowledged nothing blocks tombstone purging");
    engine.witnessPeer("peer-1", 5);
    engine.witnessPeer("peer-1", 3);
    assert.equal(engine.getStabilityHorizon(), 5, "a peer watermark never moves backwards");
    assert.equal(list.compact(), 0, "the delete is newer than the peer's watermark");
    engine.witnessPeer("peer-1", Number.MAX_SAFE_INTEGER);
    assert.equal(list.compact(), 1, "once the peer has seen it, the delete's tombstone is purged");
    const result = await engine.compact(Number.MAX_SAFE_INTEGER);
    assert.equal(typeof result.purgedTombstones, "number");
    assert.equal(typeof result.prunedLogEntries, "number");
    await list.clear();
    assert.deepEqual(list.items(), []);
    assert.equal(list.pendingCount(), 0);
    await list.close();
    engine.destroy();
  });

  it("initial items are defaults: a peer's real write for the same item wins over the seed", async () => {
    const { alice, bob } = pair();
    const aliceList = legacyList(alice, "seeded-peer", { initialItems: [{ id: "s1", title: "seed" }] });
    const bobList = legacyList(bob, "seeded-peer");
    await aliceList.ready;
    await bobList.ready;
    assert.deepEqual(titles(aliceList), ["seed"]);
    await bobList.insert({ id: "s1", title: "real write" });
    await settle();
    assert.deepEqual(titles(aliceList), ["real write"], "the seed never beats a real write");
    assert.deepEqual(titles(bobList), ["real write"]);
    await aliceList.update("s1", { title: "edited seed" });
    await settle();
    assert.deepEqual(titles(bobList), ["edited seed"], "a seeded item can still be edited");
    alice.destroy();
    bob.destroy();
  });

  it("sets status to error when the channel fails to send, and the default engine is a singleton", async () => {
    const channel = new MockTransportChannel();
    channel.send = async () => {
      throw new Error("socket gone");
    };
    const engine = new SyncEngine({ clientId: "err", driver: new MemoryDriver(), channel, initialOnline: true });
    const list = legacyList(engine, "errors");
    await list.insert({ id: "e", title: "x" });
    assert.equal(engine.status(), "error");
    assert.equal(getDefaultSyncEngine(), getDefaultSyncEngine());
    engine.destroy();
  });
});

describe("legacy syncSignal", () => {
  it("replicates last-writer-wins values, keeps optimistic history and commits on ack", async () => {
    mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    const { alice, bob } = pair();
    const aliceTheme = syncSignal("light", { key: "theme", engine: "legacy", syncEngine: alice });
    const bobTheme = syncSignal("light", { key: "theme", engine: "legacy", syncEngine: bob });
    mock.timers.tick(10); // the edit happens after both replicas opened the signal
    aliceTheme.set("dark");
    assert.equal(aliceTheme(), "dark");
    assert.equal(aliceTheme.isPending(), true);
    await settle();
    assert.equal(bobTheme(), "dark");
    assert.equal(aliceTheme.pendingCount(), 0);
    assert.equal(aliceTheme.status(), "synced");

    bobTheme.set((previous) => `${previous}-blue`);
    await settle();
    assert.equal(aliceTheme(), "dark-blue");
    assert.equal(syncSignal("ignored", { key: "theme", engine: "legacy", syncEngine: alice }), aliceTheme);
    alice.destroy();
    bob.destroy();
    mock.timers.reset();
  });

  it(
    "applies a peer's edit made in the same millisecond in which this replica opened the signal",
    async () => {
      mock.timers.enable({ apis: ["Date"], now: 2_000_000 });
      try {
        const { alice, bob } = pair();
        const aliceTheme = syncSignal("light", { key: "tie", engine: "legacy", syncEngine: alice });
        mock.timers.tick(1);
        const bobTheme = syncSignal("light", { key: "tie", engine: "legacy", syncEngine: bob });
        aliceTheme.set("dark");
        await settle();
        assert.equal(bobTheme(), aliceTheme(), "both replicas show the same value");
        alice.destroy();
        bob.destroy();
      } finally {
        mock.timers.reset();
      }
    }
  );

  it("rolls back locally or on server rejection, and commit clears history", async () => {
    const channel = new MockTransportChannel();
    const server = new MockTransportChannel();
    channel.peerChannel = server;
    server.peerChannel = channel;
    const engine = new SyncEngine({ clientId: "s", driver: new MemoryDriver(), channel, initialOnline: true });
    const counter = syncSignal(0, { key: "counter", engine: "legacy", syncEngine: engine });
    counter.set(1);
    counter.set(2);
    counter.rollback();
    assert.equal(counter(), 1);
    await settle();
    const pending = engine.queue.map((mutation) => mutation.idStr);
    await server.send({ clientId: "server", rejections: [{ idStr: pending[0], reason: "no" }] });
    await settle();
    assert.equal(counter(), 0, "the rejected mutation is reverted to the value before it");
    counter.set(7);
    counter.commit();
    assert.equal(counter.pendingCount(), 0);
    assert.equal(counter.status(), "synced");
    counter.rollback();
    assert.equal(counter(), 7, "nothing to roll back after commit");
    engine.destroy();
  });

  it("persists every set to the driver as a value with its mutation id", async () => {
    const driver = new MemoryDriver();
    const engine = new SyncEngine({ clientId: "p0", driver, initialOnline: true });
    const value = syncSignal("a", { key: "persisted-write", engine: "legacy", syncEngine: engine });
    value.set("b");
    await settle();
    const stored = driver.getItemSync("persisted-write");
    assert.equal(stored.value, "b");
    assert.equal(stored.mutationId.clientId, "p0");
    engine.destroy();
  });

  it(
    "restores the persisted value from the driver on a new engine started later",
    async () => {
    const driver = new MemoryDriver();
    const first = new SyncEngine({ clientId: "p1", driver, initialOnline: true });
    const value = syncSignal("a", { key: "persisted-signal", engine: "legacy", syncEngine: first });
    value.set("b");
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 5)); // a restart is never in the same millisecond
    first.destroy();
    const second = new SyncEngine({ clientId: "p1", driver, initialOnline: true });
    const restored = syncSignal("a", { key: "persisted-signal", engine: "legacy", syncEngine: second });
    await settle();
    assert.equal(restored(), "b");
    second.destroy();
    }
  );
});
