// SY-7 (listener-error diagnostics hook). Before: a listener that threw or rejected was kept away
// from the other listeners and from the process, but the failure was dropped without trace. Now
// each transport reports it to onTransportError (code SYNC_TRANSPORT_LISTENER_FAILED); the other
// listeners still run, and a throwing hook changes nothing.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AuthenticatedWebSocketTransport } from "../../../packages/sync/dist/transport/websocket-transport.js";
import { HttpSyncTransport } from "../../../packages/sync/dist/transport/http-transport.js";
import { BroadcastChannelSyncTransport } from "../../../packages/sync/dist/transport/broadcast-transport.js";
import { createBroadcastHub, createFetchStub, createSocketFactory, jsonResponse, ackEnvelope, serverAckEnvelope } from "./fakes.mjs";

const flush = async () => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};

function listeners(transport, seen) {
  transport.onReceiveEnvelope(() => {
    throw new Error("sync bug");
  });
  transport.onReceiveEnvelope(async () => {
    throw new Error("async bug");
  });
  transport.onReceiveEnvelope((envelope) => seen.push(envelope.timestamp));
}

const summary = (events) => events.map((event) => `${event.transport}:${event.code}:${event.error?.message}`).sort();

describe("transport error hook", () => {
  it("websocket: throwing and rejecting listeners are reported, the healthy one still receives", async () => {
    const sockets = createSocketFactory();
    const events = [];
    const seen = [];
    const transport = new AuthenticatedWebSocketTransport({ serverWebSocketUrl: "wss://x", collectionId: "items", localReplicaId: "local", webSocketFactory: sockets.factory, onTransportError: (event) => events.push(event) });
    listeners(transport, seen);
    transport.onReceive(() => Promise.reject(new Error("legacy bug")));
    sockets.last.open();
    sockets.last.deliver(JSON.stringify(serverAckEnvelope({ timestamp: 1 })));
    sockets.last.deliver(JSON.stringify({ mutations: [] }));
    await flush();
    assert.deepEqual(seen, [1]);
    assert.deepEqual(summary(events), [
      "websocket:SYNC_TRANSPORT_LISTENER_FAILED:async bug",
      "websocket:SYNC_TRANSPORT_LISTENER_FAILED:legacy bug",
      "websocket:SYNC_TRANSPORT_LISTENER_FAILED:sync bug",
    ]);
    transport.close();
  });

  it("http: listener failures on incoming envelopes are reported", async () => {
    const stub = createFetchStub();
    const events = [];
    const seen = [];
    const transport = new HttpSyncTransport({ endpointUrl: "https://x", collectionId: "items", localReplicaId: "local", customFetchFunction: stub.fetch, onTransportError: (event) => events.push(event) });
    listeners(transport, seen);
    stub.respondAlways(() => jsonResponse({ incomingEnvelopes: [serverAckEnvelope({ timestamp: 7 })] }));
    await transport.sendEnvelope(ackEnvelope());
    await transport.flushBatch();
    await flush();
    assert.deepEqual(seen, [7]);
    assert.deepEqual(summary(events), ["http:SYNC_TRANSPORT_LISTENER_FAILED:async bug", "http:SYNC_TRANSPORT_LISTENER_FAILED:sync bug"]);
    transport.close();
  });

  it("broadcast: listener and legacy handler failures are reported; a throwing hook is contained", async () => {
    const hub = createBroadcastHub();
    const events = [];
    const seen = [];
    const sender = new BroadcastChannelSyncTransport({ collectionId: "items", tabIdentifier: "tab-a", broadcastChannelFactory: hub.factory });
    const receiver = new BroadcastChannelSyncTransport({ collectionId: "items", tabIdentifier: "tab-b", broadcastChannelFactory: hub.factory, onTransportError: (event) => {
      events.push(event);
      throw new Error("hook bug");
    } });
    listeners(receiver, seen);
    receiver.onReceive(() => {
      throw new Error("legacy bug");
    });
    await sender.sendEnvelope(ackEnvelope({ timestamp: 3 }));
    await sender.send({ mutations: [] });
    await flush();
    assert.deepEqual(seen, [3]);
    assert.deepEqual(summary(events), [
      "broadcast:SYNC_TRANSPORT_LISTENER_FAILED:async bug",
      "broadcast:SYNC_TRANSPORT_LISTENER_FAILED:legacy bug",
      "broadcast:SYNC_TRANSPORT_LISTENER_FAILED:sync bug",
    ]);
    sender.close();
    receiver.close();
  });
});
