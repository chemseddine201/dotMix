// Table-driven strict decoding of every wire envelope type: each payload validator accepts a valid payload
// and fails closed with the right code on each malformed field, plus seeded random garbage never decodes.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createWireEnvelope, decodeWireEnvelope } from "../../../packages/sync/dist/transport/envelope.js";
import { PROTOCOL_VERSION } from "../../../packages/sync/dist/protocol/types.js";
import { SYNC_PROTOCOL_LIMITS } from "../../../packages/sync/dist/protocol/limits.js";
import { mulberry32 } from "../sim/cluster.mjs";

function validInsertOperation() {
  return {
    protocolVersion: PROTOCOL_VERSION,
    collectionId: "items",
    epochNumber: 1,
    epochCertificateId: "cert-1",
    opDot: { epochNumber: 1, replicaId: "rep-1", sequence: 1 },
    targetIncarnation: { epochNumber: 1, replicaId: "rep-1", sequence: 1 },
    externalId: "ext-1",
    stamp: { lamport: 10, epochNumber: 1, replicaId: "rep-1", sequence: 1 },
    authorKeyId: "key-1",
    payloadDigest: "digest-1",
    authorSignature: "sig-1",
    kind: "insert",
    indexKey: "a0",
    leftNeighborIncarnation: null,
    rightNeighborIncarnation: null,
    initialFields: { title: "Test Item" },
  };
}

function certificate(overrides = {}) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    collectionId: "items",
    epochCertificateId: "cert-1",
    coordinatorReplicaId: "coord",
    coordinatorKeyId: "coord-key",
    coordinatorSignature: "sig",
    epochNumber: 1,
    memberBindings: {},
    baselineStableFrontier: {},
    ...overrides,
  };
}

const envelope = (type, payload, overrides = {}) => ({ ...createWireEnvelope(type, "items", "rep-1", payload), timestamp: 1000, ...overrides });
const ack = { collectionId: "items", fromReplicaId: "rep-2", epochNumber: 1, durableFrontier: {} };
const range = { collectionId: "items", requesterReplicaId: "a", targetReplicaId: "b", streamKey: "s", fromSeq: 1, toSeq: 2 };

const VALID = [
  ["op", validInsertOperation()],
  ["ack", ack],
  ["serverAck", { serverTimestamp: 5, opKey: "k" }],
  ["serverReject", { errorCode: "E_FORBIDDEN", reason: "no" }],
  ["bootstrap", { certificate: certificate(), assignedReplicaId: "rep-9", initialFrontier: { a: 1 } }],
  ["bootstrap", { certificate: certificate(), assignedReplicaId: 7, initialFrontier: [] }],
  ["cert", certificate()],
  ["rangeRequest", range],
  ["rangeResponse", { ...range, operations: [validInsertOperation()] }],
];

const INVALID = [
  ["not an object", [], "SYNC_WIRE_TYPE_MISMATCH"],
  ["null", null, "SYNC_WIRE_TYPE_MISMATCH"],
  ["unknown field", { ...envelope("ack", ack), injected: 1 }, "SYNC_WIRE_UNKNOWN_FIELD"],
  ["wrong protocol version", envelope("ack", ack, { protocolVersion: "1.0.0-legacy" }), "SYNC_PROTOCOL_VERSION_MISMATCH"],
  ["unknown type", envelope("telemetry", {}), "SYNC_WIRE_TYPE_MISMATCH"],
  ["empty collection", envelope("ack", ack, { collectionId: "" }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["missing sender", envelope("ack", ack, { senderReplicaId: 3 }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["zero timestamp", envelope("ack", ack, { timestamp: 0 }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["op payload invalid", envelope("op", { ...validInsertOperation(), kind: "explode" }), null],
  ["ack payload not an object", envelope("ack", "ack"), "SYNC_WIRE_TYPE_MISMATCH"],
  ["ack collection empty", envelope("ack", { ...ack, collectionId: "" }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["ack from replica missing", envelope("ack", { ...ack, fromReplicaId: "" }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["ack epoch zero", envelope("ack", { ...ack, epochNumber: 0 }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["ack epoch fractional", envelope("ack", { ...ack, epochNumber: 1.5 }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["ack frontier not an object", envelope("ack", { ...ack, durableFrontier: [] }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["serverAck not an object", envelope("serverAck", null), "SYNC_WIRE_TYPE_MISMATCH"],
  ["serverAck timestamp missing", envelope("serverAck", { opKey: "k" }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["serverReject not an object", envelope("serverReject", 1), "SYNC_WIRE_TYPE_MISMATCH"],
  ["serverReject code empty", envelope("serverReject", { errorCode: "", reason: "x" }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["serverReject reason missing", envelope("serverReject", { errorCode: "E" }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["bootstrap not an object", envelope("bootstrap", "x"), "SYNC_WIRE_TYPE_MISMATCH"],
  ["bootstrap certificate missing", envelope("bootstrap", {}), "SYNC_WIRE_TYPE_MISMATCH"],
  ["cert wrong protocol", envelope("cert", certificate({ protocolVersion: "0" })), "SYNC_PROTOCOL_VERSION_MISMATCH"],
  ["cert signature empty", envelope("cert", certificate({ coordinatorSignature: "" })), "SYNC_WIRE_TYPE_MISMATCH"],
  ["cert epoch zero", envelope("cert", certificate({ epochNumber: 0 })), "SYNC_WIRE_TYPE_MISMATCH"],
  ["cert epoch not a number", envelope("cert", certificate({ epochNumber: "1" })), "SYNC_WIRE_TYPE_MISMATCH"],
  ["cert bindings not an object", envelope("cert", certificate({ memberBindings: null })), "SYNC_WIRE_TYPE_MISMATCH"],
  ["cert frontier not an object", envelope("cert", certificate({ baselineStableFrontier: [] })), "SYNC_WIRE_TYPE_MISMATCH"],
  ["rangeRequest not an object", envelope("rangeRequest", []), "SYNC_WIRE_TYPE_MISMATCH"],
  ["rangeRequest stream missing", envelope("rangeRequest", { ...range, streamKey: "" }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["rangeRequest from below 1", envelope("rangeRequest", { ...range, fromSeq: 0 }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["rangeRequest reversed", envelope("rangeRequest", { ...range, fromSeq: 5, toSeq: 4 }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["rangeRequest seq not numbers", envelope("rangeRequest", { ...range, toSeq: "9" }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["rangeResponse not an object", envelope("rangeResponse", 2), "SYNC_WIRE_TYPE_MISMATCH"],
  ["rangeResponse operations missing", envelope("rangeResponse", { ...range }), "SYNC_WIRE_TYPE_MISMATCH"],
  ["rangeResponse bad operation", envelope("rangeResponse", { ...range, operations: [validInsertOperation(), { kind: "insert" }] }), null],
];

describe("wire envelope strict decoding", () => {
  for (const [type, payload] of VALID) {
    it(`accepts a valid ${type} envelope and returns a normalized copy`, () => {
      const result = decodeWireEnvelope(envelope(type, payload, { signature: "s" }));
      assert.equal(result.ok, true, result.detail);
      assert.equal(result.value.type, type);
      assert.equal(result.value.protocolVersion, PROTOCOL_VERSION);
      assert.equal(result.value.signature, "s");
    });
  }

  it("drops a non-string signature and normalizes bootstrap optionals", () => {
    const result = decodeWireEnvelope(envelope("bootstrap", { certificate: certificate(), assignedReplicaId: 7, initialFrontier: [] }, { signature: 5 }));
    assert.equal(result.ok, true);
    assert.equal(result.value.signature, undefined);
    assert.equal(result.value.payload.assignedReplicaId, undefined);
    assert.equal(result.value.payload.initialFrontier, undefined);
  });

  for (const [name, raw, code] of INVALID) {
    it(`fails closed: ${name}`, () => {
      const result = decodeWireEnvelope(raw);
      assert.equal(result.ok, false);
      if (code) assert.equal(result.code, code, result.detail);
      assert.equal(typeof result.detail, "string");
    });
  }

  it("rejects an envelope over the wire size limit before reading any field", () => {
    const oversized = envelope("serverReject", { errorCode: "E", reason: "x".repeat(SYNC_PROTOCOL_LIMITS.MAX_WIRE_MESSAGE_BYTES) });
    const result = decodeWireEnvelope(oversized);
    assert.equal(result.ok, false);
    assert.equal(result.code, "SYNC_WIRE_MESSAGE_TOO_LARGE");
  });

  it("never accepts seeded random mutations of a valid envelope that break its shape (500 cases)", () => {
    const prng = mulberry32(20261226);
    const mutators = [
      (e) => ({ ...e, type: ["", "ops", 1, null][Math.floor(prng() * 4)] }),
      (e) => ({ ...e, timestamp: [-1, 0, "1", null][Math.floor(prng() * 4)] }),
      (e) => ({ ...e, collectionId: [null, "", 9][Math.floor(prng() * 3)] }),
      (e) => ({ ...e, [`x${Math.floor(prng() * 1000)}`]: true }),
      (e) => ({ ...e, protocolVersion: `${prng()}` }),
      (e) => ({ ...e, payload: { ...e.payload, epochNumber: -Math.floor(prng() * 10) } }),
    ];
    for (let index = 0; index < 500; index += 1) {
      const mutated = mutators[Math.floor(prng() * mutators.length)](envelope("ack", ack));
      assert.equal(decodeWireEnvelope(mutated).ok, false, JSON.stringify(mutated));
    }
  });
});
