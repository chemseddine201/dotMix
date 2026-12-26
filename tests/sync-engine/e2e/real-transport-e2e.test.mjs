/* global setTimeout */
// Two replicated collections converge over real transports (SY-1): Node's BroadcastChannel, and a
// real WebSocket connection (Node's WebSocket client, TCP) to a relay server in front of the
// reference coordinator. Nothing here
// is a mock channel: the adapter is reached only through syncCollection({ syncEngine }) as an
// application would, the transports are the package's own, and every operation is signed by its
// replica and verified by the other one.
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AuthenticatedWebSocketTransport,
  BroadcastChannelSyncTransport,
  MemoryDriver,
  MemoryStoreBackend,
  SyncEngine,
  syncCollection,
} from "../../../packages/sync/dist/index.js";
import { SyncReferenceCoordinator } from "../../../tools/sync-coordinator/coordinator.js";
import { startCoordinatorRelay } from "./ws-relay-server.mjs";

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function waitUntil(predicate, description, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail(`timed out after ${timeoutMs} ms waiting for ${description}`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 5));
  }
}

async function openReplica(replicaId, collectionId, channel) {
  const store = new MemoryStoreBackend();
  await store.open();
  const syncEngine = new SyncEngine({ clientId: replicaId, driver: new MemoryDriver(), channel, initialOnline: true });
  const collection = syncCollection({ key: collectionId, engine: "replicated", driver: store, syncEngine });
  await collection.ready;
  cleanups.push(async () => { await collection.close(); channel.close(); });
  assert.equal(collection.engineInstance.meta.replicaId, replicaId);
  return collection;
}

/** Registers every replica's own key with the coordinator; the founder seeds, the others join. */
async function formCluster(coordinator, founder, joiners) {
  for (const replica of [founder, ...joiners]) {
    const { replicaId, epochMemberBindings } = replica.engineInstance.meta;
    const binding = epochMemberBindings[replicaId];
    await coordinator.registerClient(binding.authorKeyId, binding.authorPublicKeyHex, "WRITER_REPLICA", replicaId);
  }
  // The coordinator's identity reaches each replica out of band (here: from the test's own
  // coordinator object), never from the certificate being installed.
  const trustedCoordinator = {
    coordinatorReplicaId: coordinator.coordinatorReplicaId,
    coordinatorKeyId: coordinator.coordinatorKeyId,
    authorPublicKeyHex: coordinator.getCertificate().memberBindings[coordinator.coordinatorReplicaId].authorPublicKeyHex,
  };
  const seeded = await founder.enableRemoteSync("SEED_NEW_REMOTE_EPOCH", coordinator.getCertificate(), { trustedCoordinator });
  assert.equal(seeded.ok, true, `seed: ${seeded.code} ${seeded.detail}`);
  const founderSnapshot = seeded.snapshot;
  assert.equal(founderSnapshot.epochCertificate.epochCertificateId, coordinator.getCertificate().epochCertificateId);
  for (const joiner of joiners) {
    const joined = await joiner.enableRemoteSync("JOIN_EXISTING_REMOTE_CLUSTER", founderSnapshot, { trustedCoordinator });
    assert.equal(joined.ok, true, `join: ${joined.code} ${joined.detail}`);
  }
}

const view = (collection) => collection.items().map((item) => JSON.stringify(item)).sort();

async function exerciseConvergence(alpha, beta) {
  await alpha.insert({ id: "from-alpha", title: "A" });
  await waitUntil(() => beta.items().some((item) => item.id === "from-alpha"), "beta to receive alpha's insert");

  await beta.update("from-alpha", { done: true });
  await waitUntil(() => alpha.items().find((item) => item.id === "from-alpha")?.done === true, "alpha to receive beta's update");

  await Promise.all([alpha.insert({ id: "concurrent-a", n: 1 }), beta.insert({ id: "concurrent-b", n: 2 })]);
  await Promise.all([alpha.update("concurrent-b", { seenBy: "alpha" }), beta.update("concurrent-a", { seenBy: "beta" })].map((p) => p.catch(() => undefined)));
  await waitUntil(() => alpha.items().length === 3 && beta.items().length === 3, "both replicas to hold three items");
  await beta.delete("from-alpha");
  await waitUntil(() => alpha.items().length === 2, "alpha to apply beta's delete");
  await waitUntil(() => JSON.stringify(view(alpha)) === JSON.stringify(view(beta)), "identical items on both replicas");
  assert.deepEqual(alpha.items().map((item) => item.id), beta.items().map((item) => item.id), "same order on both replicas");
}

describe("replicated sync end to end over real transports (SY-1)", () => {
  it("BroadcastChannel: two replicas exchange signed operations and converge", async () => {
    const collectionId = "e2e-broadcast";
    const coordinator = new SyncReferenceCoordinator({ collectionId });
    await coordinator.initialize();
    // Node's own BroadcastChannel; the transport's tab coordinator takes its lease at boot, which
    // is what makes its principal authenticated (SY-2).
    const channelFor = (tab) => new BroadcastChannelSyncTransport({ collectionId, tabIdentifier: tab, channelName: "e2e-broadcast-channel" });
    const alpha = await openReplica("alpha", collectionId, channelFor("tab-alpha"));
    const beta = await openReplica("beta", collectionId, channelFor("tab-beta"));
    await formCluster(coordinator, alpha, [beta]);
    await exerciseConvergence(alpha, beta);
  });

  it("WebSocket: two replicas converge through the coordinator relay, and server acks drain the outbox", async () => {
    const collectionId = "e2e-websocket";
    const coordinator = new SyncReferenceCoordinator({ collectionId });
    await coordinator.initialize();
    const relay = await startCoordinatorRelay(coordinator);
    cleanups.push(() => relay.close());
    const socketFor = (replicaId) => new AuthenticatedWebSocketTransport({ url: relay.url, collectionId, localReplicaId: replicaId, handshakeToken: `token-${replicaId}`, reconnectIntervalMs: 20 });
    const alpha = await openReplica("alpha", collectionId, socketFor("alpha"));
    const beta = await openReplica("beta", collectionId, socketFor("beta"));
    await waitUntil(() => relay.connections.size === 2, "both sockets to connect");
    await formCluster(coordinator, alpha, [beta]);
    await exerciseConvergence(alpha, beta);
    await waitUntil(
      () => alpha.engineInstance.syncOutbox.size === 0 && beta.engineInstance.syncOutbox.size === 0,
      "the coordinator's serverAcks to remove every acknowledged operation from both outboxes"
    );
    assert.ok(Object.keys(coordinator.getClusterFrontier()).length >= 2, "the coordinator journaled both replicas' streams");
  });
});
