/* global console, process, setTimeout */
// Child process for listener-rejection.test.mjs: registers a rejecting async listener (envelope listener, or
// legacy packet handler for the "-legacy" kinds) and a second recording listener on one transport, delivers
// one message, and exits 0 only if the rejection did not escape as an unhandled rejection and the second
// listener was called synchronously during delivery.
import { AuthenticatedWebSocketTransport } from "../../../../packages/sync/dist/transport/websocket-transport.js";
import { HttpSyncTransport } from "../../../../packages/sync/dist/transport/http-transport.js";
import { BroadcastChannelSyncTransport } from "../../../../packages/sync/dist/transport/broadcast-transport.js";
import { createSocketFactory, createFetchStub, createBroadcastHub, jsonResponse, serverAckEnvelope } from "../fakes.mjs";

let escaped = 0;
process.on("unhandledRejection", () => {
  escaped += 1;
});
const rejecting = async () => {
  throw new Error("async listener failed");
};
let calls = 0;
const recording = () => {
  calls += 1;
};
const register = (transport, legacy) => {
  if (legacy) {
    transport.onReceive(rejecting);
    transport.onReceive(recording);
  } else {
    transport.onReceiveEnvelope(rejecting);
    transport.onReceiveEnvelope(recording);
  }
};

const kind = process.argv[2];
const legacy = kind.endsWith("-legacy");
const legacyPacket = { mutations: [] };
let transport;
let callsRightAfterDelivery;
if (kind.startsWith("websocket")) {
  const sockets = createSocketFactory();
  transport = new AuthenticatedWebSocketTransport({ collectionId: "items", localReplicaId: "l", webSocketFactory: sockets.factory });
  register(transport, legacy);
  sockets.last.open();
  sockets.last.deliver(JSON.stringify(legacy ? legacyPacket : serverAckEnvelope()));
  callsRightAfterDelivery = calls;
} else if (kind === "http") {
  const stub = createFetchStub();
  stub.respondOnce(() => jsonResponse({ incomingEnvelopes: [serverAckEnvelope()] }));
  transport = new HttpSyncTransport({ endpointUrl: "https://sync", collectionId: "items", localReplicaId: "l", customFetchFunction: stub.fetch });
  register(transport, false);
  await transport.sendEnvelope(serverAckEnvelope());
  await transport.flushBatch();
  callsRightAfterDelivery = calls;
} else if (kind.startsWith("broadcast")) {
  const hub = createBroadcastHub();
  transport = new BroadcastChannelSyncTransport({ collectionId: "items", tabIdentifier: "tab-a", broadcastChannelFactory: hub.factory });
  register(transport, legacy);
  hub.inject("dotmix_sync_broadcast_items", legacy ? legacyPacket : serverAckEnvelope());
  callsRightAfterDelivery = calls;
} else {
  throw new Error(`unknown transport ${kind}`);
}
await new Promise((resolve) => setTimeout(resolve, 20));
transport.close();
console.log(`escaped=${escaped} callsRightAfterDelivery=${callsRightAfterDelivery}`);
process.exit(escaped === 0 && callsRightAfterDelivery === 1 ? 0 : 1);
