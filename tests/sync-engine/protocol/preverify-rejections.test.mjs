// SY-6: the security gate's rejection branches. Before this file, preverify.ts was the least
// covered protocol file (about 61% of lines) and validateTransitionCertificateInvariants had no
// caller; most refusals below had no test. Each case changes one thing in a valid certificate or
// operation and checks the exact code.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkCommitTimeSecurityState,
  computeCertificateSigningPayload,
  preVerifyIncomingOperationAsync,
  signPayloadAsync,
  validateEpochMembershipCertificate,
  validateTransitionCertificateInvariants,
  verifySignatureAsync,
  generateSigningKeyPair,
} from "../../../packages/sync/dist/protocol/index.js";
import { alloc, chan, makeCluster, resign } from "./helpers.mjs";

const codeOf = (result) => (result.ok ? "ok" : result.code);

async function resignCert(cert, privateKeyHex, changes = {}) {
  const draft = { ...cert, ...changes, coordinatorSignature: "" };
  return { ...draft, coordinatorSignature: await signPayloadAsync(computeCertificateSigningPayload(draft), privateKeyHex, "Ed25519") };
}

describe("validateEpochMembershipCertificate refusals", () => {
  it("refuses each malformed certificate with its own code", async () => {
    const { cert, keys } = await makeCluster(["A", "B"]);
    const cases = [
      [null, "SYNC_CERTIFICATE_INVALID"],
      [{ ...cert, collectionId: "other" }, "SYNC_COLLECTION_MISMATCH"],
      [{ ...cert, epochNumber: 0 }, "SYNC_INVALID_EPOCH_NUMBER"],
      [{ ...cert, epochCertificateId: "" }, "SYNC_INVALID_CERTIFICATE_ID"],
      [{ ...cert, memberBindings: null }, "SYNC_MEMBER_BINDINGS_INVALID"],
      [{ ...cert, coordinatorReplicaId: "nobody" }, "SYNC_COORDINATOR_BINDING_INVALID"],
      [{ ...cert, coordinatorKeyId: "key:other" }, "SYNC_COORDINATOR_BINDING_INVALID"],
      [{ ...cert, memberBindings: { ...cert.memberBindings, A: { ...cert.memberBindings.A, role: "OBSERVER" } } }, "SYNC_COORDINATOR_BINDING_INVALID"],
      [{ ...cert, coordinatorSignature: "" }, "SYNC_CERTIFICATE_SIGNATURE_INVALID"],
      [{ ...cert, coordinatorSignature: "00".repeat(64) }, "SYNC_CERTIFICATE_SIGNATURE_INVALID"],
    ];
    for (const [candidate, code] of cases) {
      assert.equal(codeOf(await validateEpochMembershipCertificate(candidate, "todos")), code, JSON.stringify(candidate)?.slice(0, 80));
    }
    assert.equal(codeOf(await validateEpochMembershipCertificate(cert, "todos")), "ok");
    const ahead = await resignCert(cert, keys.A.privateKeyHex, { baselineStableFrontier: { "1:A": 5 } });
    const snapshot = { frontiers: { snapshotIncludedFrontier: { "1:A": 2 } } };
    assert.equal(codeOf(await validateEpochMembershipCertificate(ahead, "todos", snapshot)), "SYNC_CERTIFICATE_FRONTIER_EXCEEDS_SNAPSHOT");
  });

  it("verifySignatureAsync returns false for malformed keys or signatures instead of throwing", async () => {
    assert.equal(await verifySignatureAsync("payload", "zz", "zz", "Ed25519"), false);
    assert.equal(await verifySignatureAsync("payload", "00", "04", "ECDSA_P256"), false);
    const pair = await generateSigningKeyPair("Ed25519", true);
    const signature = await signPayloadAsync("payload", pair.privateKeyHex, "Ed25519");
    assert.equal(await verifySignatureAsync("payload", signature, pair.publicKeyHex, "Ed25519"), true);
    assert.equal(await verifySignatureAsync("tampered", signature, pair.publicKeyHex, "Ed25519"), false);
  });
});

describe("validateTransitionCertificateInvariants refusals", () => {
  async function setup() {
    const cluster = await makeCluster(["A", "B"]);
    const next = await resignCert(cluster.cert, cluster.keys.A.privateKeyHex, {
      epochNumber: 2, epochCertificateId: "cert-epoch-2", baselineStableFrontier: { "1:A": 0, "1:B": 0 },
    });
    return { ...cluster, meta: cluster.e.B.meta, next };
  }

  it("accepts a well-formed next-epoch certificate signed by the current coordinator", async () => {
    const { meta, next } = await setup();
    assert.equal(codeOf(await validateTransitionCertificateInvariants(meta, next)), "ok");
    assert.equal(codeOf(await validateTransitionCertificateInvariants({ meta }, next)), "ok", "a PreVerifyContext works too");
  });

  it("refuses each violated invariant with its own code", async () => {
    const { meta, next, keys } = await setup();
    const stranger = await generateSigningKeyPair("Ed25519", true);
    assert.equal(codeOf(await validateTransitionCertificateInvariants(meta, { ...next, collectionId: "other" })), "SYNC_COLLECTION_MISMATCH");
    assert.equal(codeOf(await validateTransitionCertificateInvariants(meta, { ...next, epochNumber: 3 })), "SYNC_EPOCH_MISMATCH");
    assert.equal(codeOf(await validateTransitionCertificateInvariants({ ...meta, replicaId: "Z" }, next)), "SYNC_CERTIFICATE_NOT_A_MEMBER");
    const noCoordinator = { ...meta, epochCertificate: { ...meta.epochCertificate, coordinatorReplicaId: "gone" } };
    assert.equal(codeOf(await validateTransitionCertificateInvariants(noCoordinator, next)), "SYNC_CERTIFICATE_SIGNATURE_INVALID");
    assert.equal(codeOf(await validateTransitionCertificateInvariants(meta, { ...next, coordinatorSignature: "" })), "SYNC_CERTIFICATE_SIGNATURE_INVALID");
    const signedByStranger = await resignCert(next, stranger.privateKeyHex);
    assert.equal(codeOf(await validateTransitionCertificateInvariants(meta, signedByStranger)), "SYNC_CERTIFICATE_SIGNATURE_INVALID");

    const raisedFloors = { ...meta, epochCertificate: { ...meta.epochCertificate, baselineStableFrontier: { "1:A": 3 } } };
    const lowered = await resignCert(next, keys.A.privateKeyHex, { baselineStableFrontier: { "1:A": 1 } });
    assert.equal(codeOf(await validateTransitionCertificateInvariants(raisedFloors, lowered)), "SYNC_CERTIFICATE_FLOOR_REGRESSION");
    const ahead = await resignCert(next, keys.A.privateKeyHex, { baselineStableFrontier: { "1:A": 9 } });
    assert.equal(codeOf(await validateTransitionCertificateInvariants(meta, ahead)), "SYNC_EPOCH_TRANSITION_NOT_READY");
    // The same regression where the durable frontier is ahead of both floors (readiness passes).
    const durable = { ...meta, frontiers: { ...meta.frontiers, localDurableFrontier: { "1:C": 5 } }, epochCertificate: { ...meta.epochCertificate, baselineStableFrontier: { "1:C": 4 } } };
    const regressUnlisted = await resignCert(next, keys.A.privateKeyHex, { baselineStableFrontier: { "1:C": 2 } });
    assert.equal(codeOf(await validateTransitionCertificateInvariants(durable, regressUnlisted)), "SYNC_CERTIFICATE_FLOOR_REGRESSION");
  });
});

describe("preVerifyIncomingOperationAsync refusals", () => {
  it("refuses each tampered operation with its own code", async () => {
    const { e, keys } = await makeCluster(["A", "B"]);
    const op = await alloc(e.A, { kind: "insert", externalId: "x", indexKey: "a0", initialFields: { v: 1 } });
    const meta = e.B.meta;
    const verify = (candidate, principal = chan("A"), target = meta) => preVerifyIncomingOperationAsync(target, candidate, principal);
    assert.equal(codeOf(await verify(op)), "ok");
    const cases = [
      [{ ...op, opDot: { ...op.opDot, replicaId: "A:x" } }, "SYNC_INVALID_REPLICA_ID"],
      [{ ...op, protocolVersion: 99 }, "SYNC_PROTOCOL_VERSION_MISMATCH"],
      [{ ...op, epochNumber: 2 }, "SYNC_EPOCH_MISMATCH"],
      [{ ...op, stamp: { ...op.stamp, sequence: op.stamp.sequence + 1 } }, "SYNC_STAMP_DOT_MISMATCH"],
      [{ ...op, stamp: { ...op.stamp, lamport: 0 } }, "SYNC_LAMPORT_BOUND_VIOLATION"],
      [{ ...op, opDot: { ...op.opDot, replicaId: "Q" }, stamp: { ...op.stamp, replicaId: "Q" } }, "SYNC_AUTHOR_NOT_IN_EPOCH_MEMBERSHIP"],
      [{ ...op, authorKeyId: "key:A:v2" }, "SYNC_REVOKED_AUTHOR_KEY"],
      [{ ...op, payloadDigest: "0".repeat(64) }, "SYNC_PAYLOAD_DIGEST_MISMATCH"],
      [{ ...op, authorSignature: "00".repeat(64) }, "SYNC_INVALID_AUTHOR_SIGNATURE"],
    ];
    for (const [candidate, code] of cases) assert.equal(codeOf(await verify(candidate)), code, code);
    assert.equal(codeOf(await verify(op, { ...chan("A"), channelAuthenticated: false })), "SYNC_UNAUTHENTICATED_CHANNEL");
    assert.equal(codeOf(await verify(op, chan("A"), { ...meta, foldedEpochBaseline: { A: { maxFoldedEpoch: 1 } } })), "SYNC_LATE_OP_FOLDED_OR_RETIRED_EPOCH");
    const later = { ...meta, epochNumber: 2, epochCertificateId: "cert-epoch-2" };
    assert.equal(codeOf(await verify(op, chan("A"), later)), "SYNC_EPOCH_CLOSED", "past the closing floor of an older epoch");
    const closedAbove = { ...later, epochCertificate: { ...meta.epochCertificate, baselineStableFrontier: { "1:A": 5 } } };
    assert.equal(codeOf(await verify(op, chan("A"), closedAbove)), "SYNC_EPOCH_MISMATCH", "below the closing floor: plain mismatch");
    const resigned = await resign(op, { stamp: { ...op.stamp } }, keys.A.privateKeyHex);
    assert.equal(codeOf(await verify(resigned)), "ok");
  });
});

describe("checkCommitTimeSecurityState refusals", () => {
  it("rechecks revocation, epoch and membership at commit time", async () => {
    const { e } = await makeCluster(["A", "B"]);
    const op = await alloc(e.A, { kind: "insert", externalId: "x", indexKey: "a0", initialFields: { v: 1 } });
    const meta = e.B.meta;
    assert.equal(codeOf(checkCommitTimeSecurityState(meta, op)), "ok");
    assert.equal(codeOf(checkCommitTimeSecurityState({ ...meta, revokedKeyIds: [op.authorKeyId] }, op)), "SYNC_REVOKED_AUTHOR_KEY");
    const later = { ...meta, epochNumber: 2, epochCertificateId: "cert-epoch-2" };
    assert.equal(codeOf(checkCommitTimeSecurityState(later, op)), "SYNC_EPOCH_CLOSED");
    const closedAbove = { ...later, epochCertificate: { ...meta.epochCertificate, baselineStableFrontier: { "1:A": 5 } } };
    assert.equal(codeOf(checkCommitTimeSecurityState(closedAbove, op)), "SYNC_EPOCH_MISMATCH");
    const withoutA = { ...meta, epochMemberBindings: { B: meta.epochMemberBindings.B } };
    assert.equal(codeOf(checkCommitTimeSecurityState(withoutA, op)), "SYNC_AUTHOR_NOT_IN_EPOCH_MEMBERSHIP");
    const rekeyed = { ...meta, epochMemberBindings: { ...meta.epochMemberBindings, A: { ...meta.epochMemberBindings.A, authorKeyId: "key:A:v2" } } };
    assert.equal(codeOf(checkCommitTimeSecurityState(rekeyed, op)), "SYNC_REVOKED_AUTHOR_KEY");
  });
});
