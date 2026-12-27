// Restart keeps the replica's own identity and remote-sync state.
// Before: boot recovery picked the replica id as the first member of the snapshot (alphabetical)
// unless one was passed in, so a replica named "zeta" in a cluster with "beta" came back as "beta",
// with beta's key id and no signing key, and its next write was authored as beta. It also dropped
// remoteSyncEnabled and the pinned coordinator, and a seed that was waiting for the coordinator's
// certificate came back ACTIVE, so resuming it reported success without installing anything.
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryDriver, MemoryStoreBackend, SyncEngine, syncCollection } from "../../../packages/sync/dist/index.js";
import { SyncReferenceCoordinator } from "../../../tools/sync-coordinator/coordinator.js";

const opened = new Set();
afterEach(async () => {
  for (const collection of opened) await collection.close();
  opened.clear();
});

async function setup(collectionId, otherMembers) {
  const coordinator = new SyncReferenceCoordinator({ collectionId });
  await coordinator.initialize();
  const store = new MemoryStoreBackend();
  await store.open();
  const open = async () => {
    const collection = syncCollection({ key: collectionId, engine: "replicated", driver: store, syncEngine: new SyncEngine({ clientId: "zeta", driver: new MemoryDriver() }) });
    opened.add(collection);
    await collection.ready;
    return collection;
  };
  const close = async (collection) => {
    opened.delete(collection);
    await collection.close();
  };
  const first = await open();
  const meta = first.engineInstance.meta;
  const binding = meta.epochMemberBindings[meta.replicaId];
  await coordinator.registerClient(binding.authorKeyId, binding.authorPublicKeyHex, "WRITER_REPLICA", meta.replicaId);
  for (const member of otherMembers) await coordinator.registerClient(`key-${member}`, "04" + "11".repeat(64), "WRITER_REPLICA", member);
  const cert = coordinator.getCertificate();
  const anchor = {
    coordinatorReplicaId: cert.coordinatorReplicaId,
    coordinatorKeyId: cert.coordinatorKeyId,
    authorPublicKeyHex: cert.memberBindings[cert.coordinatorReplicaId].authorPublicKeyHex,
  };
  return { first, open, close, cert, anchor, keyId: binding.authorKeyId };
}

const authorsOf = (collection) => [...collection.engineInstance.mutationJournal.values()].map((record) => record.replicaId);

describe("restart keeps the replica identity", () => {
  it("a replica that is not the alphabetically first member restarts as itself, with its key, and writes as itself", async () => {
    const { first, open, close, cert, anchor, keyId } = await setup("restart-identity", ["beta"]);
    assert.equal((await first.enableRemoteSync("SEED_NEW_REMOTE_EPOCH", cert, { trustedCoordinator: anchor })).ok, true);
    await first.insert({ id: "x" });
    await close(first);

    const restarted = await open();
    const meta = restarted.engineInstance.meta;
    assert.equal(meta.replicaId, "zeta");
    assert.equal(meta.authorKeyId, keyId);
    assert.ok(restarted.engineInstance.authorPrivateKey, "the replica's signing key is loaded");
    assert.equal(meta.remoteSyncEnabled, true);
    assert.deepEqual(meta.trustedCoordinator, anchor);
    assert.deepEqual(restarted.items().map((item) => item.id), ["x"]);
    await restarted.insert({ id: "y" });
    assert.deepEqual([...new Set(authorsOf(restarted))], ["zeta"], "every operation is authored by zeta");
  });

  it("a seed waiting for the coordinator's certificate is still waiting after a restart, and resumes", async () => {
    const { first, open, close, cert, anchor } = await setup("restart-pending", ["beta"]);
    assert.equal((await first.enableRemoteSync("SEED_NEW_REMOTE_EPOCH")).code, "COORDINATOR_ACCEPTANCE_PENDING");
    await close(first);
    const restarted = await open();
    assert.equal(restarted.engineInstance.meta.lifecycleState, "COORDINATOR_ACCEPTANCE_PENDING");
    assert.deepEqual(await restarted.engineInstance.resumeActivation(cert, anchor), { ok: true });
    assert.equal(restarted.engineInstance.meta.epochCertificateId, cert.epochCertificateId);
    assert.equal(restarted.engineInstance.meta.remoteSyncEnabled, true);
  });

  it("a single-member store that never enabled remote sync restarts as before", async () => {
    const { first, open, close } = await setup("restart-fallback", []);
    await first.insert({ id: "solo" });
    await close(first);
    const restarted = await open();
    assert.equal(restarted.engineInstance.meta.replicaId, "zeta", "single member: the only choice");
    assert.equal(restarted.engineInstance.meta.remoteSyncEnabled, false);
    assert.equal(restarted.engineInstance.meta.trustedCoordinator, undefined);
    assert.deepEqual(restarted.items().map((item) => item.id), ["solo"]);
  });
});
