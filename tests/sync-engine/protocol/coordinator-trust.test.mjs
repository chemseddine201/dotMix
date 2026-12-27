// SY-3: a certificate is verified against the coordinator key written inside it, so anyone could
// mint one naming themselves coordinator. Seeding or resuming activation with such a certificate
// replaced the replica's membership wholesale. A replica now needs the coordinator pinned out of
// band (or to be its own coordinator), and the certificate must bind the replica's own key.
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryDriver, MemoryStoreBackend, SyncEngine, syncCollection } from "../../../packages/sync/dist/index.js";
import {
  PROTOCOL_VERSION,
  computeCertificateSigningPayload,
  generateSigningKeyPair,
  signPayloadAsync,
} from "../../../packages/sync/dist/protocol/index.js";
import { SyncReferenceCoordinator } from "../../../tools/sync-coordinator/coordinator.js";
import { makeCluster } from "./helpers.mjs";

const opened = [];
afterEach(async () => {
  for (const collection of opened.splice(0)) await collection.close();
});

async function replica(replicaId, collectionId) {
  const store = new MemoryStoreBackend();
  await store.open();
  const collection = syncCollection({ key: collectionId, engine: "replicated", driver: store, syncEngine: new SyncEngine({ clientId: replicaId, driver: new MemoryDriver() }) });
  opened.push(collection);
  await collection.ready;
  adapters.set(collection.engineInstance, collection);
  return collection.engineInstance;
}
const adapters = new WeakMap();
/** Seed through the adapter so the exported snapshot carries the cluster certificate. */
async function seedSnapshot(engine, cert, anchor) {
  const outcome = await adapters.get(engine).enableRemoteSync("SEED_NEW_REMOTE_EPOCH", cert, { trustedCoordinator: anchor });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return outcome.snapshot;
}

const ownBinding = (engine) => engine.meta.epochMemberBindings[engine.meta.replicaId];

async function realCoordinator(collectionId, members) {
  const coordinator = new SyncReferenceCoordinator({ collectionId });
  await coordinator.initialize();
  for (const engine of members) {
    await coordinator.registerClient(ownBinding(engine).authorKeyId, ownBinding(engine).authorPublicKeyHex, "WRITER_REPLICA", engine.meta.replicaId);
  }
  const cert = coordinator.getCertificate();
  const anchor = {
    coordinatorReplicaId: cert.coordinatorReplicaId,
    coordinatorKeyId: cert.coordinatorKeyId,
    authorPublicKeyHex: cert.memberBindings[cert.coordinatorReplicaId].authorPublicKeyHex,
  };
  return { coordinator, cert, anchor };
}

/** Mallory names herself coordinator, adds herself as a writer and binds the victim's public key. */
async function forgedCertificate(victim) {
  const mallory = await generateSigningKeyPair("ECDSA_P256", true);
  const draft = {
    protocolVersion: PROTOCOL_VERSION,
    collectionId: victim.meta.collectionId,
    epochNumber: 1,
    epochCertificateId: `cert:${victim.meta.collectionId}:1`,
    coordinatorReplicaId: "mallory",
    coordinatorKeyId: "key-mallory",
    memberBindings: {
      mallory: { role: "COORDINATOR", authorKeyId: "key-mallory", authorPublicKeyHex: mallory.publicKeyHex, signingAlgorithm: "ECDSA_P256" },
      "mallory-writer": { role: "WRITER_REPLICA", authorKeyId: "key-mallory", authorPublicKeyHex: mallory.publicKeyHex, signingAlgorithm: "ECDSA_P256" },
      [victim.meta.replicaId]: { ...ownBinding(victim) },
    },
    baselineStableFrontier: {},
    coordinatorSignature: "",
  };
  const coordinatorSignature = await signPayloadAsync(computeCertificateSigningPayload(draft), mallory.privateKey, "ECDSA_P256");
  return { ...draft, coordinatorSignature };
}

describe("coordinator trust anchor on seed and resume", () => {
  it("refuses a self-signed foreign certificate on seed, with or without a pinned coordinator", async () => {
    const victim = await replica("victim", "trust-seed");
    const forged = await forgedCertificate(victim);
    const unpinned = await victim.enableRemoteSync("SEED_NEW_REMOTE_EPOCH", forged);
    assert.equal(unpinned.code, "SYNC_COORDINATOR_TRUST_ANCHOR_REQUIRED");
    const { anchor } = await realCoordinator("trust-seed", [victim]);
    const pinned = await victim.enableRemoteSync("SEED_NEW_REMOTE_EPOCH", forged, undefined, anchor);
    assert.equal(pinned.code, "SYNC_COORDINATOR_UNTRUSTED");
    assert.equal(victim.meta.epochMemberBindings["mallory-writer"], undefined, "membership untouched");
    assert.equal(victim.meta.remoteSyncEnabled, false);
  });

  it("refuses the same on a resumed activation", async () => {
    const victim = await replica("victim", "trust-resume");
    assert.equal((await victim.enableRemoteSync("SEED_NEW_REMOTE_EPOCH")).code, "COORDINATOR_ACCEPTANCE_PENDING");
    const forged = await forgedCertificate(victim);
    assert.equal((await victim.resumeActivation(forged)).code, "SYNC_COORDINATOR_TRUST_ANCHOR_REQUIRED");
    const { cert, anchor } = await realCoordinator("trust-resume", [victim]);
    assert.equal((await victim.resumeActivation(forged, anchor)).code, "SYNC_COORDINATOR_UNTRUSTED");
    assert.deepEqual(await victim.resumeActivation(cert, anchor), { ok: true });
    assert.deepEqual(victim.meta.trustedCoordinator, anchor, "the accepted coordinator is pinned");
  });

  it("accepts the pinned coordinator's certificate and pins it; refuses one that does not bind the replica's own key", async () => {
    const alpha = await replica("alpha", "trust-accept");
    const outsider = await replica("outsider", "trust-accept");
    const { cert, anchor } = await realCoordinator("trust-accept", [alpha]);
    const notMine = await outsider.enableRemoteSync("SEED_NEW_REMOTE_EPOCH", cert, undefined, anchor);
    assert.equal(notMine.code, "SYNC_CERTIFICATE_LOCAL_BINDING_MISSING");
    assert.deepEqual(await alpha.enableRemoteSync("SEED_NEW_REMOTE_EPOCH", cert, undefined, anchor), { ok: true });
    assert.deepEqual(alpha.meta.trustedCoordinator, anchor);
    assert.ok(alpha.meta.epochMemberBindings[cert.coordinatorReplicaId]);
  });

  it("a self-coordinated founder needs no anchor (the certificate is signed with its own key)", async () => {
    const { e, cert } = await makeCluster(["A", "B"]);
    assert.deepEqual(await e.A.enableRemoteSync("SEED_NEW_REMOTE_EPOCH", cert), { ok: true });
    const forB = await e.B.enableRemoteSync("SEED_NEW_REMOTE_EPOCH", cert);
    assert.equal(forB.code, "SYNC_COORDINATOR_TRUST_ANCHOR_REQUIRED", "B did not sign it, so B needs A pinned");
  });

  it("a join checks the coordinator when one is pinned", async () => {
    const founder = await replica("founder", "trust-join");
    const joiner = await replica("joiner", "trust-join");
    const { cert, anchor } = await realCoordinator("trust-join", [founder, joiner]);
    const snapshotFromFounder = await seedSnapshot(founder, cert, anchor);
    const otherAnchor = { ...anchor, authorPublicKeyHex: (await generateSigningKeyPair("ECDSA_P256", true)).publicKeyHex };
    assert.equal((await joiner.enableRemoteSync("JOIN_EXISTING_REMOTE_CLUSTER", snapshotFromFounder, undefined, otherAnchor)).code, "SYNC_COORDINATOR_UNTRUSTED");
    const joined = await joiner.enableRemoteSync("JOIN_EXISTING_REMOTE_CLUSTER", snapshotFromFounder, undefined, anchor);
    assert.equal(joined.ok, true, JSON.stringify(joined));
    assert.deepEqual(joiner.meta.trustedCoordinator, anchor);
  });

  it("a join with no pinned coordinator behaves as before", async () => {
    const founder = await replica("founder", "trust-join-plain");
    const joiner = await replica("joiner", "trust-join-plain");
    const { cert, anchor } = await realCoordinator("trust-join-plain", [founder, joiner]);
    const joined = await joiner.enableRemoteSync("JOIN_EXISTING_REMOTE_CLUSTER", await seedSnapshot(founder, cert, anchor));
    assert.equal(joined.ok, true, JSON.stringify(joined));
    assert.equal(joiner.meta.trustedCoordinator, undefined);
  });
});
