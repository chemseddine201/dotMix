// processRemoteWireEnvelope routes every envelope type a replica can receive (SY-1): ops and certs
// as before, plus durable acks, anti-entropy range requests (answered with a reply envelope),
// range responses, and coordinator serverAcks (which drain the outbox). Before, acks, range
// envelopes and serverAcks were decoded and then dropped.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { processRemoteWireEnvelope } from "../../../packages/sync/dist/adapter/remote-handler.js";
import { createWireEnvelope } from "../../../packages/sync/dist/transport/envelope.js";
import { createDurableAckMessage, createStreamRangeRequest, defaultAntiEntropyRateLimiter } from "../../../packages/sync/dist/protocol/antientropy.js";
import { makeCluster, alloc, chan } from "../protocol/helpers.mjs";

const unauthenticated = { channelId: "c-x", channelAuthenticated: false, transportSenderReplicaId: "B" };
const insert = (id) => ({ kind: "insert", externalId: id, initialFields: { title: id } });

describe("remote envelope routing", () => {
  it("applies a durable ack from a member and refuses one on an unauthenticated channel", async () => {
    const { e, keys } = await makeCluster(["A", "B"]);
    const op = await alloc(e.B, insert("b1"));
    await e.A.ingestRemoteOperation(op, chan("B"));
    const ack = await createDurableAckMessage(e.B, keys.B.privateKeyHex);
    const envelope = createWireEnvelope("ack", "todos", "B", ack);
    assert.equal((await processRemoteWireEnvelope(envelope, e.A, unauthenticated)).accepted, false);
    const outcome = await processRemoteWireEnvelope(envelope, e.A, chan("B"));
    assert.equal(outcome.accepted, true, outcome.code);
    const forged = createWireEnvelope("ack", "todos", "B", { ...ack, authorSignature: "00".repeat(64) });
    const refused = await processRemoteWireEnvelope(forged, e.A, chan("B"));
    assert.equal(refused.accepted, false);
    assert.equal(refused.code, "SYNC_ACK_SIGNATURE_INVALID");
  });

  it("answers a member's range request with a range response that the requester applies", async () => {
    defaultAntiEntropyRateLimiter.reset();
    const { e } = await makeCluster(["A", "B"]);
    await alloc(e.A, insert("a1"));
    await alloc(e.A, insert("a2"));
    const request = createStreamRangeRequest(e.B, "1:A", 1, 2, "A");
    const answered = await processRemoteWireEnvelope(createWireEnvelope("rangeRequest", "todos", "B", request), e.A, chan("B"));
    assert.equal(answered.accepted, true);
    assert.equal(answered.reply.type, "rangeResponse");
    assert.equal(answered.reply.payload.operations.length, 2);

    assert.equal((await processRemoteWireEnvelope(answered.reply, e.B, unauthenticated)).accepted, false);
    const applied = await processRemoteWireEnvelope(answered.reply, e.B, chan("A"));
    assert.equal(applied.accepted, true, applied.code);
    const ids = [...e.B.entriesState.values()].map((entry) => entry.externalId).sort();
    assert.deepEqual(ids, ["a1", "a2"]);
  });

  it("refuses a range request from a replica that is not a member", async () => {
    defaultAntiEntropyRateLimiter.reset();
    const { e } = await makeCluster(["A", "B"]);
    await alloc(e.A, insert("a1"));
    const request = { ...createStreamRangeRequest(e.B, "1:A", 1, 1, "A"), requesterReplicaId: "mallory" };
    const outcome = await processRemoteWireEnvelope(createWireEnvelope("rangeRequest", "todos", "mallory", request), e.A, chan("mallory"));
    assert.equal(outcome.accepted, false);
    assert.equal(outcome.reply, undefined);
  });

  it("a serverAck removes the acknowledged local operation from the outbox, and nothing else", async () => {
    const { e } = await makeCluster(["A", "B"]);
    e.A.meta.remoteSyncEnabled = true;
    const op = await alloc(e.A, insert("a1"));
    const opKey = `todos:1:A:${op.opDot.sequence}`;
    assert.ok(e.A.syncOutbox.has(opKey));
    const ack = (key) => createWireEnvelope("serverAck", "todos", "coord", { opKey: key, serverTimestamp: 1 });
    assert.equal((await processRemoteWireEnvelope(ack(opKey), e.A, unauthenticated)).accepted, false);
    assert.equal((await processRemoteWireEnvelope(ack("todos:1:B:1"), e.A, chan("coord"))).accepted, false);
    assert.equal((await processRemoteWireEnvelope(ack(opKey), e.A, chan("coord"))).accepted, true);
    assert.equal(e.A.syncOutbox.has(opKey), false);
  });
});
