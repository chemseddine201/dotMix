/* global Buffer */
// A minimal RFC 6455 WebSocket server over node:http for end-to-end tests: text frames only,
// masked client frames, unmasked server frames, close and ping handling. Each connection's
// envelopes go to the reference coordinator (tools/sync-coordinator) with a WebSocket principal;
// the coordinator's direct answer (serverAck, serverReject, rangeResponse) goes back to that
// connection and relayed operations go to every other connection.
import http from "node:http";
import crypto from "node:crypto";
import { createWebSocketPrincipal } from "../../../packages/sync/dist/transport/principal.js";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeFrame(text, opcode = 0x1) {
  const payload = Buffer.from(text, "utf8");
  const length = payload.length;
  const header = length < 126 ? Buffer.from([0x80 | opcode, length])
    : length < 65536 ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 0xff])
    : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(length)); return b; })()]);
  return Buffer.concat([header, payload]);
}

function* decodeFrames(state, chunk) {
  state.buffer = Buffer.concat([state.buffer, chunk]);
  for (;;) {
    const buffer = state.buffer;
    if (buffer.length < 2) return;
    const opcode = buffer[0] & 0x0f;
    const masked = (buffer[1] & 0x80) !== 0;
    let length = buffer[1] & 0x7f;
    let offset = 2;
    if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
    else if (length === 127) { if (buffer.length < 10) return; length = Number(buffer.readBigUInt64BE(2)); offset = 10; }
    const maskOffset = offset;
    if (masked) offset += 4;
    if (buffer.length < offset + length) return;
    const payload = Buffer.from(buffer.subarray(offset, offset + length));
    if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= buffer[maskOffset + (i % 4)];
    state.buffer = buffer.subarray(offset + length);
    yield { opcode, payload };
  }
}

export async function startCoordinatorRelay(coordinator) {
  const connections = new Set();
  const server = http.createServer((request, response) => { response.writeHead(426); response.end(); });
  server.on("upgrade", (request, socket) => {
    const accept = crypto.createHash("sha1").update(request.headers["sec-websocket-key"] + GUID).digest("base64");
    socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, "", ""].join("\r\n"));
    const connection = { socket, replicaId: undefined, id: `conn-${connections.size + 1}`, state: { buffer: Buffer.alloc(0) }, received: [] };
    connection.send = (envelope) => { if (!socket.destroyed) socket.write(encodeFrame(JSON.stringify(envelope))); };
    connections.add(connection);
    socket.on("data", async (chunk) => {
      for (const { opcode, payload } of decodeFrames(connection.state, chunk)) {
        if (opcode === 0x8) { socket.end(encodeFrame("", 0x8)); continue; }
        if (opcode === 0x9) { socket.write(encodeFrame(payload.toString("utf8"), 0xa)); continue; }
        if (opcode !== 0x1) continue;
        const envelope = JSON.parse(payload.toString("utf8"));
        connection.received.push(envelope);
        connection.replicaId ??= envelope.senderReplicaId;
        const principal = createWebSocketPrincipal(connection.id, connection.replicaId, true);
        const answer = await coordinator.ingestEnvelope(envelope, principal);
        if (answer) connection.send(answer);
      }
    });
    socket.on("close", () => connections.delete(connection));
    socket.on("error", () => connections.delete(connection));
  });
  const unsubscribe = coordinator.subscribeRelay((envelope) => {
    for (const connection of connections) {
      if (connection.replicaId !== envelope.senderReplicaId) connection.send(envelope);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `ws://127.0.0.1:${server.address().port}`,
    connections,
    /** Drops every open connection (the clients reconnect on their own). */
    dropAll() { for (const connection of connections) connection.socket.destroy(); },
    async close() {
      unsubscribe();
      for (const connection of connections) connection.socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
