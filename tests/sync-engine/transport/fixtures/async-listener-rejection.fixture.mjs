/* global console, process, setTimeout */
// Child process for listener-rejection.test.mjs: registers an async listener that rejects on one transport,
// delivers one valid envelope, and exits 0 only if the rejection did not escape as an unhandled rejection.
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

const kind = process.argv[2];
let transport;
if (kind === "websocket") {
  const sockets = createSocketFactory();
  transport = new AuthenticatedWebSocketTransport({ collectionId: "items", localReplicaId: "l", webSocketFactory: sockets.factory });
  transport.onReceiveEnvelope(rejecting);
  sockets.last.open();
  sockets.last.deliver(JSON.stringify(serverAckEnvelope()));
} else if (kind === "http") {
  const stub = createFetchStub();
  stub.respondOnce(() => jsonResponse({ incomingEnvelopes: [serverAckEnvelope()] }));
  transport = new HttpSyncTransport({ endpointUrl: "https://sync", collectionId: "items", localReplicaId: "l", customFetchFunction: stub.fetch });
  transport.onReceiveEnvelope(rejecting);
  await transport.sendEnvelope(serverAckEnvelope());
  await transport.flushBatch();
} else if (kind === "broadcast") {
  const hub = createBroadcastHub();
  transport = new BroadcastChannelSyncTransport({ collectionId: "items", tabIdentifier: "tab-a", broadcastChannelFactory: hub.factory });
  transport.onReceiveEnvelope(rejecting);
  hub.inject("dotmix_sync_broadcast_items", serverAckEnvelope());
} else {
  throw new Error(`unknown transport ${kind}`);
}
await new Promise((resolve) => setTimeout(resolve, 20));
transport.close();
console.log(`escaped=${escaped}`);
process.exit(escaped === 0 ? 0 : 1);
