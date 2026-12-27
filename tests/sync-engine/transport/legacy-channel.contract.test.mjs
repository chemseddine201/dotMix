// Contract tests for the legacy v1 channels in engine/channel.ts (MockTransportChannel, BroadcastChannel,
// HTTP batch and WebSocket packet transports) against fake sockets, fetch and channels with mocked timers.
import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import {
  BroadcastChannelTransport,
  HttpBatchSyncTransport,
  MockTransportChannel,
  WebSocketSyncTransport,
} from "../../../packages/sync/dist/engine/channel.js";
import { FakeWebSocket, createBroadcastHub, createFetchStub, jsonResponse } from "./fakes.mjs";
import { withGlobals } from "../storage/fake-browser-storage.mjs";

const mutation = (idStr) => ({ id: { timestamp: 1, clientId: "c", sequence: 1 }, idStr, storeKey: "s", op: "set", payload: {}, state: "pending" });

describe("legacy MockTransportChannel", () => {
  afterEach(() => mock.timers.reset());

  it("delivers clones to the paired peer, with optional latency, and nothing while offline", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const a = new MockTransportChannel();
    const b = new MockTransportChannel();
    a.peerChannel = b;
    const received = [];
    const unsubscribe = b.onReceive((packet) => received.push(packet));
    const packet = { clientId: "a", mutations: [mutation("m1")] };
    await a.send(packet);
    packet.mutations[0].idStr = "changed";
    assert.equal(received[0].mutations[0].idStr, "m1", "the peer gets a clone");

    a.latencyMs = 100;
    await a.send({ clientId: "a", mutations: [mutation("m2")] });
    assert.equal(received.length, 1);
    mock.timers.tick(100);
    assert.equal(received.length, 2);

    await a.send({ clientId: "a", mutations: [mutation("m3")] });
    b.isOnline = false;
    mock.timers.tick(100);
    assert.equal(received.length, 2, "a packet in flight is lost when the receiver goes offline");
    b.deliver({ clientId: "x" });
    assert.equal(received.length, 2);
    b.isOnline = true;
    a.isOnline = false;
    await a.send({ clientId: "a" });
    unsubscribe();
    a.isOnline = true;
    await a.send({ clientId: "a" });
    assert.equal(received.length, 2);
    a.close();
    await a.send({ clientId: "a" });
    assert.equal(a.channelKind, "p2p");
  });
});

describe("legacy BroadcastChannelTransport", () => {
  it("broadcasts packets to other instances of the same channel name and stops after close", async () => {
    const hub = createBroadcastHub();
    await withGlobals({ BroadcastChannel: function FakeBroadcastChannel(name) { return hub.factory(name); } }, async () => {
      const a = new BroadcastChannelTransport("legacy");
      const b = new BroadcastChannelTransport("legacy");
      const received = [];
      const unsubscribe = b.onReceive((packet) => received.push(packet.clientId));
      await a.send({ clientId: "a" });
      unsubscribe();
      await a.send({ clientId: "a2" });
      assert.deepEqual(received, ["a"]);
      assert.equal(a.isBroadcast, true);
      a.close();
      b.close();
      await a.send({ clientId: "after-close" });
      assert.equal(hub.posted.length, 2);
    });
    await withGlobals({ BroadcastChannel: undefined }, async () => {
      const solo = new BroadcastChannelTransport();
      await solo.send({ clientId: "nobody" });
      solo.close();
    });
  });
});

describe("legacy HttpBatchSyncTransport", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
  afterEach(() => mock.timers.reset());

  it("batches mutations and acks, delivers the response packet and re-queues on HTTP or network failure", async () => {
    const stub = createFetchStub();
    const transport = new HttpBatchSyncTransport({ endpoint: "https://sync/batch", batchIntervalMs: 20, headers: { "X-App": "1" }, fetchFn: stub.fetch });
    const received = [];
    transport.onReceive((packet) => received.push(packet));
    stub.respondOnce(() => jsonResponse({}, { ok: false, status: 502 }));
    await transport.send({ clientId: "c", mutations: [mutation("m1")], acks: ["a1"] });
    await transport.send({ clientId: "c", mutations: [], acks: [] });
    mock.timers.tick(20);
    await transport.flush();
    assert.equal(stub.requests.length, 1);
    assert.equal(stub.requests[0].headers["X-App"], "1");

    stub.respondOnce(() => {
      throw new TypeError("fetch failed");
    });
    await transport.flush();
    stub.respondOnce(() => jsonResponse({ acks: ["m1"] }));
    await transport.send({ clientId: "c", mutations: [mutation("m2")] });
    await transport.flush();
    const bodies = stub.requests.map((request) => [request.body.mutations.map((m) => m.idStr), request.body.acks]);
    assert.deepEqual(bodies, [[["m1"], ["a1"]], [["m1"], ["a1"]], [["m1", "m2"], ["a1"]]]);
    assert.deepEqual(received, [{ acks: ["m1"] }]);

    stub.respondOnce(() => jsonResponse(null));
    await transport.send({ clientId: "c", acks: ["a2"] });
    await transport.flush();
    assert.equal(received.length, 1, "an empty response body delivers nothing");
    await transport.flush();
    assert.equal(stub.requests.length, 4, "nothing to send, no request");
    transport.close();
    await transport.send({ clientId: "c", mutations: [mutation("m9")] });
    await transport.flush();
    assert.equal(stub.requests.length, 4);
  });

  it("is inert without fetch", async () => {
    await withGlobals({ fetch: undefined }, async () => {
      const transport = new HttpBatchSyncTransport({ endpoint: "https://x" });
      await transport.send({ clientId: "c", mutations: [mutation("m1")] });
      await transport.flush();
      transport.close();
    });
  });
});

describe("legacy WebSocketSyncTransport", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
  afterEach(() => mock.timers.reset());

  function installSockets() {
    const sockets = [];
    let failures = 0;
    function WebSocketDouble(url) {
      if (failures > 0) {
        failures -= 1;
        throw new Error("SecurityError");
      }
      const socket = new FakeWebSocket(url);
      sockets.push(socket);
      return socket;
    }
    WebSocketDouble.OPEN = FakeWebSocket.OPEN;
    return { WebSocketDouble, sockets, failNext: () => (failures += 1) };
  }

  it("queues until open, reconnects after a drop, ignores malformed frames and stops after close", async () => {
    const env = installSockets();
    await withGlobals({ WebSocket: env.WebSocketDouble }, async () => {
      const transport = new WebSocketSyncTransport({ url: "wss://legacy", reconnectIntervalMs: 300 });
      const received = [];
      const unsubscribe = transport.onReceive((packet) => received.push(packet));
      await transport.send({ clientId: "c", mutations: [mutation("m1")] });
      env.sockets[0].open();
      assert.deepEqual(env.sockets[0].sentJson().map((p) => p.mutations[0].idStr), ["m1"]);
      await transport.send({ clientId: "c", acks: ["a"] });
      assert.equal(env.sockets[0].sent.length, 2);

      env.sockets[0].deliver("{broken");
      env.sockets[0].deliver(JSON.stringify({ acks: ["x"] }));
      env.sockets[0].deliver(JSON.stringify({ acks: ["x"] }));
      assert.deepEqual(received, [{ acks: ["x"] }, { acks: ["x"] }], "duplicates are delivered as received");

      env.sockets[0].drop();
      await transport.send({ clientId: "c", mutations: [mutation("m2")] });
      mock.timers.tick(300);
      assert.equal(env.sockets.length, 2);
      env.sockets[1].open();
      assert.deepEqual(env.sockets[1].sentJson().map((p) => p.mutations[0].idStr), ["m2"]);
      unsubscribe();

      transport.close();
      assert.equal(env.sockets[1].closeCalls, 1);
      env.sockets[1].onclose?.({});
      mock.timers.tick(10_000);
      assert.equal(env.sockets.length, 2, "no reconnect after close");
    });
  });

  it("retries a failing constructor and does nothing without a WebSocket global", async () => {
    const env = installSockets();
    env.failNext();
    await withGlobals({ WebSocket: env.WebSocketDouble }, async () => {
      const transport = new WebSocketSyncTransport({ url: "wss://legacy" });
      assert.equal(env.sockets.length, 0);
      mock.timers.tick(1_000);
      assert.equal(env.sockets.length, 1);
      transport.close();
    });
    await withGlobals({ WebSocket: undefined }, async () => {
      const transport = new WebSocketSyncTransport({ url: "wss://none" });
      transport.close();
    });
  });
});
