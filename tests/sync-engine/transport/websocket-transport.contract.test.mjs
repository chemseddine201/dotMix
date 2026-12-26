// Contract tests for AuthenticatedWebSocketTransport against a deterministic fake socket and mocked timers.
import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { AuthenticatedWebSocketTransport } from "../../../packages/sync/dist/transport/websocket-transport.js";
import { SYNC_PROTOCOL_LIMITS } from "../../../packages/sync/dist/protocol/limits.js";
import { createSocketFactory, ackEnvelope, serverAckEnvelope, rangeRequest } from "./fakes.mjs";

function createTransport(sockets, options = {}) {
  return new AuthenticatedWebSocketTransport({
    serverWebSocketUrl: "wss://sync.example/items",
    collectionId: "items",
    localReplicaId: "local",
    connectionIdentifier: "conn-1",
    reconnectIntervalMilliseconds: 250,
    // Jitter pinned to the top of each backoff step so timings are exact (see websocket-backoff.test.mjs).
    backoffRandom: () => 1,
    webSocketFactory: sockets.factory,
    ...options,
  });
}

describe("WebSocket transport contract", () => {
  let sockets;
  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout"] });
    sockets = createSocketFactory();
  });
  afterEach(() => mock.timers.reset());

  it("connects on construction with the configured URL and defaults", () => {
    const transport = new AuthenticatedWebSocketTransport({ url: "wss://legacy-option", webSocketFactory: sockets.factory });
    assert.equal(sockets.sockets.length, 1);
    assert.equal(sockets.last.url, "wss://legacy-option");
    assert.equal(transport.collectionId, "default");
    assert.match(transport.localReplicaId, /^anon_\d+$/);
    assert.equal(transport.channelKind, "unicast");
    transport.close();
  });

  it("queues envelopes and packets while connecting and flushes them in order after open", async () => {
    const transport = createTransport(sockets, { getResumeRangeRequests: () => [rangeRequest({ fromSeq: 4, toSeq: 9 })] });
    await transport.sendEnvelope(ackEnvelope({ timestamp: 1 }));
    await transport.send({ mutations: [{ id: "m1" }] });
    await transport.sendEnvelope(ackEnvelope({ timestamp: 2 }));
    assert.equal(sockets.last.sent.length, 0);

    sockets.last.open();
    const frames = sockets.last.sentJson();
    assert.deepEqual(frames.map((frame) => frame.type ?? "packet"), ["rangeRequest", "ack", "ack", "packet"]);
    assert.deepEqual(frames[0].payload, rangeRequest({ fromSeq: 4, toSeq: 9 }));
    assert.deepEqual([frames[1].timestamp, frames[2].timestamp], [1, 2]);
    assert.deepEqual(frames[3], { mutations: [{ id: "m1" }] });

    await transport.sendEnvelope(ackEnvelope({ timestamp: 3 }));
    await transport.send({ acks: [] });
    assert.equal(sockets.last.sent.length, 6, "after open, frames go straight to the socket");
    transport.close();
  });

  it("sends the handshake first and reports the principal as unverified until it is sent", () => {
    const transport = createTransport(sockets, { handshakeToken: "token-abc" });
    const before = transport.getPrincipal();
    assert.equal(before.handshakeVerified, false);
    assert.equal(before.channelAuthenticated, false);
    assert.equal(before.channelId, "ws:conn-1");

    sockets.last.open();
    const [handshake] = sockets.last.sentJson();
    assert.equal(handshake.type, "serverAck");
    assert.equal(handshake.signature, "token-abc");
    assert.equal(handshake.payload.originStreamKey, "conn-1");
    const after = transport.getPrincipal();
    assert.equal(after.handshakeVerified, true);
    assert.equal(after.channelAuthenticated, true);
    transport.close();
  });

  it("reconnects after a drop at the base interval (the backoff resets on every open) and resumes with range requests", () => {
    let resumeCalls = 0;
    const transport = createTransport(sockets, {
      handshakeToken: "t",
      getResumeRangeRequests: () => {
        resumeCalls += 1;
        return [rangeRequest({ fromSeq: resumeCalls })];
      },
    });
    sockets.last.open();
    assert.equal(resumeCalls, 1);

    for (let attempt = 2; attempt <= 4; attempt += 1) {
      sockets.last.drop();
      assert.equal(transport.getPrincipal().handshakeVerified, false, "a dropped connection is no longer verified");
      mock.timers.tick(249);
      assert.equal(sockets.sockets.length, attempt - 1, "no reconnect before the interval");
      mock.timers.tick(1);
      assert.equal(sockets.sockets.length, attempt, "exactly one reconnect per interval");
      sockets.last.open();
      const frames = sockets.last.sentJson();
      assert.equal(frames[0].type, "serverAck", "handshake is repeated on every connection");
      assert.equal(frames[1].type, "rangeRequest");
      assert.equal(frames[1].payload.fromSeq, attempt, "resume ranges are recomputed per connection");
    }
    transport.close();
  });

  it("keeps a send made while disconnected and delivers it on the next connection", async () => {
    const transport = createTransport(sockets);
    sockets.last.open();
    sockets.last.drop();
    await transport.sendEnvelope(ackEnvelope({ timestamp: 42 }));
    mock.timers.tick(250);
    sockets.last.open();
    assert.deepEqual(sockets.last.sentJson().map((frame) => frame.timestamp), [42]);
    transport.close();
  });

  it("retries when the socket constructor throws, and a resume callback that throws does not block the queue", async () => {
    sockets.failNext(2);
    const transport = createTransport(sockets, {
      getResumeRangeRequests: () => {
        throw new Error("frontier unavailable");
      },
    });
    assert.equal(sockets.sockets.length, 0);
    mock.timers.tick(250);
    assert.equal(sockets.sockets.length, 0, "second construction failed too");
    mock.timers.tick(499);
    assert.equal(sockets.sockets.length, 0, "the second retry waits twice as long");
    mock.timers.tick(1);
    assert.equal(sockets.sockets.length, 1);
    await transport.sendEnvelope(ackEnvelope({ timestamp: 5 }));
    sockets.last.open();
    assert.deepEqual(sockets.last.sentJson().map((frame) => frame.type), ["ack"]);
    transport.close();
  });

  it("delivers duplicate and out-of-order envelopes as received, leaving dedupe and ordering to the engine", () => {
    const transport = createTransport(sockets, { handshakeToken: "t" });
    const received = [];
    transport.onReceiveEnvelope((envelope, principal) => received.push({ t: envelope.timestamp, verified: principal.handshakeVerified }));
    sockets.last.open();
    for (const timestamp of [3, 1, 3, 2]) sockets.last.deliver(JSON.stringify(serverAckEnvelope({ timestamp })));
    assert.deepEqual(received.map((entry) => entry.t), [3, 1, 3, 2]);
    assert.ok(received.every((entry) => entry.verified));
    transport.close();
  });

  it("drops malformed, unknown-field, wrong-version and oversized frames without reaching listeners", () => {
    const transport = createTransport(sockets);
    const envelopes = [];
    const packets = [];
    transport.onReceiveEnvelope((envelope) => envelopes.push(envelope));
    transport.onReceive((packet) => packets.push(packet));
    sockets.last.open();

    sockets.last.deliver("{not json");
    sockets.last.deliver("");
    sockets.last.deliver(null);
    sockets.last.deliver(JSON.stringify({ ...ackEnvelope(), extra: true }));
    sockets.last.deliver(JSON.stringify({ ...ackEnvelope(), protocolVersion: "0.0.0" }));
    sockets.last.deliver(JSON.stringify({ ...ackEnvelope(), payload: { collectionId: "items" } }));
    sockets.last.deliver(JSON.stringify({ ...ackEnvelope(), timestamp: -1 }));
    const oversized = ackEnvelope();
    oversized.payload.durableFrontier = { big: "x".repeat(SYNC_PROTOCOL_LIMITS.MAX_WIRE_MESSAGE_BYTES) };
    sockets.last.deliver(JSON.stringify(oversized));
    sockets.last.deliver(JSON.stringify({ hello: "world" }));
    assert.equal(envelopes.length, 0);
    assert.equal(packets.length, 0);

    sockets.last.deliver(ackEnvelope({ timestamp: 7 }));
    sockets.last.deliver(JSON.stringify({ acks: [{ id: "a" }] }));
    assert.deepEqual(envelopes.map((envelope) => envelope.timestamp), [7], "an already-parsed object frame is decoded too");
    assert.deepEqual(packets, [{ acks: [{ id: "a" }] }]);
    transport.close();
  });

  it("isolates a throwing listener from the others and honors unsubscribe", () => {
    const transport = createTransport(sockets);
    const seen = [];
    transport.onReceiveEnvelope(() => {
      throw new Error("listener bug");
    });
    const unsubscribe = transport.onReceiveEnvelope((envelope) => seen.push(envelope.timestamp));
    transport.onReceive(() => {
      throw new Error("legacy bug");
    });
    sockets.last.open();
    sockets.last.deliver(JSON.stringify(serverAckEnvelope({ timestamp: 1 })));
    sockets.last.deliver(JSON.stringify({ mutations: [] }));
    unsubscribe();
    sockets.last.deliver(JSON.stringify(serverAckEnvelope({ timestamp: 2 })));
    assert.deepEqual(seen, [1]);
    transport.close();
  });

  it("shuts down cleanly: closes the socket, cancels a pending reconnect and ignores later sends and events", async () => {
    const transport = createTransport(sockets);
    sockets.last.open();
    const first = sockets.last;
    first.drop();
    transport.close();
    mock.timers.tick(10_000);
    assert.equal(sockets.sockets.length, 1, "no reconnect after close");

    const second = createTransport(sockets);
    second.onReceiveEnvelope(() => assert.fail("no delivery after close"));
    sockets.last.open();
    const socket = sockets.last;
    second.close();
    assert.equal(socket.closeCalls, 1);
    await second.send({ mutations: [] });
    await second.sendEnvelope(ackEnvelope());
    assert.equal(socket.sent.length, 0);
    socket.onclose?.({ code: 1000 });
    mock.timers.tick(10_000);
    assert.equal(sockets.sockets.length, 2, "a late close event after shutdown does not reconnect");
  });

  it("does nothing without a WebSocket implementation or factory", async () => {
    const original = globalThis.WebSocket;
    globalThis.WebSocket = undefined;
    try {
      const transport = new AuthenticatedWebSocketTransport({ serverWebSocketUrl: "wss://x", collectionId: "items", localReplicaId: "r" });
      assert.equal(transport.getPrincipal().handshakeVerified, false);
      transport.close();
    } finally {
      globalThis.WebSocket = original;
    }
  });
});
