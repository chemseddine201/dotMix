// SY-7 (queue caps). Before: the HTTP batch queue and the WebSocket envelope and packet queues grew
// without bound while the server was unreachable. Now each is capped, by default at
// SYNC_PROTOCOL_LIMITS.MAX_OUTBOX_OPS_SOFT_LIMIT; the oldest entries are dropped and the overflow is
// reported to onTransportError (SYNC_TRANSPORT_QUEUE_OVERFLOW) with the number dropped.
import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { AuthenticatedWebSocketTransport } from "../../../packages/sync/dist/transport/websocket-transport.js";
import { HttpSyncTransport } from "../../../packages/sync/dist/transport/http-transport.js";
import { SYNC_PROTOCOL_LIMITS } from "../../../packages/sync/dist/protocol/limits.js";
import { createFetchStub, createSocketFactory, jsonResponse, ackEnvelope } from "./fakes.mjs";

const overflowTotal = (events) =>
  events.filter((event) => event.code === "SYNC_TRANSPORT_QUEUE_OVERFLOW").reduce((sum, event) => sum + event.dropped, 0);

describe("outgoing queue caps", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
  afterEach(() => mock.timers.reset());

  it("websocket: the default cap is the protocol's outbox limit; the oldest envelopes are dropped and reported", async () => {
    const sockets = createSocketFactory();
    const events = [];
    const transport = new AuthenticatedWebSocketTransport({ serverWebSocketUrl: "wss://x", collectionId: "items", localReplicaId: "local", webSocketFactory: sockets.factory, onTransportError: (event) => events.push(event) });
    const cap = SYNC_PROTOCOL_LIMITS.MAX_OUTBOX_OPS_SOFT_LIMIT;
    for (let index = 0; index < cap + 3; index += 1) await transport.sendEnvelope(ackEnvelope({ timestamp: index }));
    assert.equal(overflowTotal(events), 3);
    sockets.last.open();
    const timestamps = sockets.last.sentJson().map((frame) => frame.timestamp);
    assert.equal(timestamps.length, cap);
    assert.deepEqual([timestamps[0], timestamps.at(-1)], [3, cap + 2], "the newest are kept, in order");
    transport.close();
  });

  it("websocket: legacy packets have their own cap", async () => {
    const sockets = createSocketFactory();
    const events = [];
    const transport = new AuthenticatedWebSocketTransport({ serverWebSocketUrl: "wss://x", collectionId: "items", localReplicaId: "local", webSocketFactory: sockets.factory, maxQueuedEnvelopes: 2, onTransportError: (event) => events.push(event) });
    for (const id of ["m1", "m2", "m3"]) await transport.send({ mutations: [{ id }] });
    assert.equal(overflowTotal(events), 1);
    sockets.last.open();
    assert.deepEqual(sockets.last.sentJson().map((frame) => frame.mutations[0].id), ["m2", "m3"]);
    transport.close();
  });

  it("http: queued and re-queued envelopes stay within the cap", async () => {
    const stub = createFetchStub();
    const events = [];
    const transport = new HttpSyncTransport({ endpointUrl: "https://x", collectionId: "items", localReplicaId: "local", customFetchFunction: stub.fetch, maxQueuedEnvelopes: 3, onTransportError: (event) => events.push(event) });
    for (let index = 0; index < 5; index += 1) await transport.sendEnvelope(ackEnvelope({ timestamp: index }));
    assert.equal(overflowTotal(events), 2);
    stub.respondOnce(() => jsonResponse({}, { ok: false, status: 503 }));
    await transport.flushBatch();
    stub.respondAlways(() => jsonResponse({}));
    await transport.flushBatch();
    assert.deepEqual(stub.requests.map((request) => request.body.envelopes.map((envelope) => envelope.timestamp)), [[2, 3, 4], [2, 3, 4]]);
    transport.close();
  });

  it("http: the default cap is the protocol's outbox limit", async () => {
    const stub = createFetchStub();
    const events = [];
    const transport = new HttpSyncTransport({ endpointUrl: "https://x", collectionId: "items", localReplicaId: "local", customFetchFunction: stub.fetch, onTransportError: (event) => events.push(event) });
    for (let index = 0; index <= SYNC_PROTOCOL_LIMITS.MAX_OUTBOX_OPS_SOFT_LIMIT; index += 1) await transport.sendEnvelope(ackEnvelope({ timestamp: index }));
    assert.equal(overflowTotal(events), 1);
    transport.close();
  });
});
