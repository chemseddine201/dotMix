// Signed durable acks (protocol/acks.ts) between real ReplicationEngines: a valid ack moves the cluster ack
// table monotonically (replays and stale acks never regress it), and every forged, misrouted, unauthorized,
// revoked, tampered or inconsistent ack is refused with its own code.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeAckSigningPayload,
  createDurableAckMessage,
  ingestDurableAck,
} from "../../../packages/sync/dist/protocol/acks.js";
import { signPayloadAsync } from "../../../packages/sync/dist/protocol/index.js";
import { alloc, deliver, makeCluster } from "./helpers.mjs";

async function resignAck(ack, changes, privateKeyHex) {
  const draft = { ...ack, ...changes };
  const authorSignature = await signPayloadAsync(computeAckSigningPayload(draft), privateKeyHex, "Ed25519");
  return { ...draft, authorSignature };
}

async function clusterWithHistory() {
  const cluster = await makeCluster(["A", "B", "C"], { observers: ["O"] });
  const ops = [];
  for (let index = 0; index < 3; index += 1) ops.push(await alloc(cluster.e.A, { kind: "insert", externalId: `a-${index}`, initialFields: { v: index } }));
  await deliver(cluster.e.B, ops);
  return { ...cluster, ops };
}

describe("durable acks", () => {
  it("accepts a signed ack and raises the sender's acked frontier", async () => {
    const { e } = await clusterWithHistory();
    const ack = await createDurableAckMessage(e.A);
    assert.equal(ack.durableFrontier["1:A"], 3);
    assert.ok(ack.rollingStreamDigests["1:A"], "a positive sequence carries its rolling digest");
    const result = await ingestDurableAck(e.B, ack);
    assert.deepEqual(result, { ok: true });
    assert.equal(e.B.meta.clusterAcks.A["1:A"], 3);
  });

  it("is idempotent under replay and never lets an older ack lower the table", async () => {
    const { e, keys } = await clusterWithHistory();
    const latest = await createDurableAckMessage(e.A);
    assert.equal((await ingestDurableAck(e.B, latest)).ok, true);
    assert.equal((await ingestDurableAck(e.B, latest)).ok, true);
    const older = await resignAck(latest, { durableFrontier: { "1:A": 1 }, rollingStreamDigests: { "1:A": e.B.meta.rollingStreamDigests["1:A"][1] } }, keys.A.privateKeyHex);
    assert.equal((await ingestDurableAck(e.B, older)).ok, true);
    assert.equal(e.B.meta.clusterAcks.A["1:A"], 3, "acks only move forward");
  });

  it("refuses acks that do not belong to this collection, epoch or protocol family", async () => {
    const { e } = await clusterWithHistory();
    const ack = await createDurableAckMessage(e.A);
    assert.equal((await ingestDurableAck(e.B, { ...ack, protocolVersion: "legacy-1" })).code, "SYNC_ACK_PROTOCOL_VERSION_INVALID");
    assert.equal((await ingestDurableAck(e.B, { ...ack, protocolVersion: undefined })).code, "SYNC_ACK_PROTOCOL_VERSION_INVALID");
    assert.equal((await ingestDurableAck(e.B, { ...ack, collectionId: "other" })).code, "SYNC_ACK_COLLECTION_MISMATCH");
    assert.equal((await ingestDurableAck(e.B, { ...ack, epochNumber: 2 })).code, "SYNC_ACK_EPOCH_MISMATCH");
  });

  it("refuses an invalid principal: a non-member sender, a revoked key and a key that is not the member's", async () => {
    const { e } = await clusterWithHistory();
    const ack = await createDurableAckMessage(e.A);
    assert.equal((await ingestDurableAck(e.B, { ...ack, fromReplicaId: "Mallory" })).code, "SYNC_ACK_SENDER_UNAUTHORIZED");
    assert.equal((await ingestDurableAck(e.B, { ...ack, authorKeyId: "key:C:v1" })).code, "SYNC_ACK_KEY_MISMATCH");
    e.B.meta.revokedKeyIds = ["key:A:v1"];
    assert.equal((await ingestDurableAck(e.B, ack)).code, "SYNC_ACK_KEY_REVOKED");
  });

  it("refuses a tampered or equivocating ack whose signature no longer matches", async () => {
    const { e, keys } = await clusterWithHistory();
    const ack = await createDurableAckMessage(e.A);
    assert.equal((await ingestDurableAck(e.B, { ...ack, durableFrontier: { "1:A": 99 } })).code, "SYNC_ACK_SIGNATURE_INVALID");
    const signedByC = await resignAck(ack, {}, keys.C.privateKeyHex);
    assert.equal((await ingestDurableAck(e.B, signedByC)).code, "SYNC_ACK_SIGNATURE_INVALID", "a valid signature by another member is still a forgery");
  });

  it("refuses validly signed acks with impossible content", async () => {
    const { e, keys } = await clusterWithHistory();
    const ack = await createDurableAckMessage(e.A);
    const sign = (changes) => resignAck(ack, changes, keys.A.privateKeyHex);
    assert.equal((await ingestDurableAck(e.B, await sign({ durableFrontier: { "1-A": 1 } }))).code, "SYNC_ACK_STREAM_KEY_INVALID");
    assert.equal((await ingestDurableAck(e.B, await sign({ durableFrontier: { "7:A": 1 } }))).code, "SYNC_ACK_STREAM_EPOCH_INVALID");
    assert.equal((await ingestDurableAck(e.B, await sign({ durableFrontier: { "x:A": 1 } }))).code, "SYNC_ACK_STREAM_EPOCH_INVALID");
    assert.equal((await ingestDurableAck(e.B, await sign({ rollingStreamDigests: {} }))).code, "SYNC_ACK_MISSING_DIGEST");
    const divergent = await sign({ rollingStreamDigests: { "1:A": "0".repeat(64) } });
    const result = await ingestDurableAck(e.B, divergent);
    assert.equal(result.code, "SYNC_ACK_DIGEST_MISMATCH", "a peer whose history differs from ours at an acked sequence is caught");
    assert.equal(e.B.meta.clusterAcks.A, undefined, "nothing from a refused ack is recorded");
  });

  it("accepts an ack ahead of local history (digest cannot be checked yet) and a zero frontier", async () => {
    const { e, keys } = await clusterWithHistory();
    const ack = await createDurableAckMessage(e.A);
    const ahead = await resignAck(ack, { durableFrontier: { "1:A": 3, "1:C": 4 }, rollingStreamDigests: { ...ack.rollingStreamDigests, "1:C": "f".repeat(64) } }, keys.A.privateKeyHex);
    assert.equal((await ingestDurableAck(e.B, ahead)).ok, true);
    const zero = await resignAck(ack, { durableFrontier: { "1:B": 0 }, rollingStreamDigests: {} }, keys.A.privateKeyHex);
    assert.equal((await ingestDurableAck(e.B, zero)).ok, true);
  });

  it("cannot sign an ack without a private key, unless one is passed in", async () => {
    const { e, keys } = await clusterWithHistory();
    await assert.rejects(createDurableAckMessage(e.O), /no private signing key available/);
    const ack = await createDurableAckMessage(e.O, keys.A.privateKeyHex);
    assert.equal(ack.fromReplicaId, "O");
    assert.equal((await ingestDurableAck(e.B, ack)).code, "SYNC_ACK_SENDER_UNAUTHORIZED", "an observer is not an ack-authorized member");
  });
});
