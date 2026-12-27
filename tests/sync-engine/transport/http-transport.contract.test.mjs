// Contract tests for HttpSyncTransport against a fetch double and mocked timers.
import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { HttpSyncTransport } from "../../../packages/sync/dist/transport/http-transport.js";
import { createFetchStub, jsonResponse, ackEnvelope, serverAckEnvelope, rangeRequest } from "./fakes.mjs";

function createTransport(stub, options = {}) {
  return new HttpSyncTransport({
    endpointUrl: "https://sync.example/api",
    collectionId: "items",
    localReplicaId: "local",
    batchIntervalMilliseconds: 50,
    customFetchFunction: stub.fetch,
    ...options,
  });
}

/** Runs the batch timer and waits for the flush it started. */
async function tickAndSettle(milliseconds) {
  mock.timers.tick(milliseconds);
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
}

describe("HTTP transport contract", () => {
  let stub;
  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout"] });
    stub = createFetchStub();
  });
  afterEach(() => mock.timers.reset());

  it("batches envelopes sent within the interval into one authenticated POST", async () => {
    const transport = createTransport(stub, { bearerSessionToken: "bearer-1", serverSessionIdentifier: "sess-9", customHeaders: { "X-Tenant": "t1" } });
    await transport.sendEnvelope(ackEnvelope({ timestamp: 1 }));
    await transport.sendEnvelope(ackEnvelope({ timestamp: 2 }));
    await tickAndSettle(49);
    assert.equal(stub.requests.length, 0, "nothing before the batch interval");
    await tickAndSettle(1);
    assert.equal(stub.requests.length, 1);
    const [request] = stub.requests;
    assert.equal(request.url, "https://sync.example/api/envelope");
    assert.equal(request.method, "POST");
    assert.equal(request.headers["X-Mix-Session"], "sess-9");
    assert.equal(request.headers.Authorization, "Bearer bearer-1");
    assert.equal(request.headers["X-Tenant"], "t1");
    assert.deepEqual(request.body.envelopes.map((envelope) => envelope.timestamp), [1, 2]);
    transport.close();
  });

  it("omits Authorization without a bearer token and defaults the session to the replica", async () => {
    const transport = createTransport(stub);
    await transport.sendEnvelope(ackEnvelope());
    await transport.flushBatch();
    assert.equal(stub.requests[0].headers.Authorization, undefined);
    assert.equal(stub.requests[0].headers["X-Mix-Session"], "session_local");
    const principal = transport.getPrincipal();
    assert.equal(principal.channelId, "http:session_local");
    assert.equal(principal.channelAuthenticated, true);
    assert.equal(principal.transportMedium, "http");
    transport.close();
  });

  it("re-queues a failed batch (HTTP error, network error, abort) and retransmits it first, in order", async () => {
    const transport = createTransport(stub);
    stub.respondOnce(() => jsonResponse({}, { ok: false, status: 503 }));
    stub.respondOnce(() => {
      throw new TypeError("fetch failed");
    });
    stub.respondOnce(() => {
      const abort = new Error("The operation was aborted");
      abort.name = "AbortError";
      throw abort;
    });
    await transport.sendEnvelope(ackEnvelope({ timestamp: 1 }));
    await transport.flushBatch();
    await transport.sendEnvelope(ackEnvelope({ timestamp: 2 }));
    await transport.flushBatch();
    await transport.sendEnvelope(ackEnvelope({ timestamp: 3 }));
    await transport.flushBatch();
    await transport.flushBatch();
    const timestamps = stub.requests.map((request) => request.body.envelopes.map((envelope) => envelope.timestamp));
    assert.deepEqual(timestamps, [[1], [1, 2], [1, 2, 3], [1, 2, 3]], "nothing is lost and the original order is kept");
    await transport.flushBatch();
    assert.equal(stub.requests.length, 4, "an empty queue sends nothing");
    transport.close();
  });

  it("delivers valid incoming envelopes from the response (duplicates included) and drops invalid ones", async () => {
    const transport = createTransport(stub);
    const received = [];
    transport.onReceiveEnvelope((envelope, principal) => received.push({ t: envelope.timestamp, channel: principal.channelId }));
    stub.respondOnce(() =>
      jsonResponse({
        incomingEnvelopes: [
          serverAckEnvelope({ timestamp: 5 }),
          { ...serverAckEnvelope({ timestamp: 6 }), unexpected: 1 },
          "garbage",
          serverAckEnvelope({ timestamp: 5 }),
          serverAckEnvelope({ timestamp: 4 }),
        ],
      })
    );
    await transport.sendEnvelope(ackEnvelope());
    await transport.flushBatch();
    assert.deepEqual(received.map((entry) => entry.t), [5, 5, 4]);
    assert.ok(received.every((entry) => entry.channel === "http:session_local"));

    stub.respondOnce(() => jsonResponse(null));
    stub.respondOnce(() => jsonResponse({ incomingEnvelopes: "not-an-array" }));
    await transport.sendEnvelope(ackEnvelope());
    await transport.flushBatch();
    await transport.sendEnvelope(ackEnvelope());
    await transport.flushBatch();
    assert.equal(received.length, 3, "a null or malformed response body delivers nothing");
    transport.close();
  });

  it("isolates throwing listeners and honors unsubscribe", async () => {
    const transport = createTransport(stub);
    const seen = [];
    transport.onReceiveEnvelope(() => {
      throw new Error("listener bug");
    });
    const unsubscribe = transport.onReceiveEnvelope((envelope) => seen.push(envelope.timestamp));
    const unsubscribeLegacy = transport.onReceive(() => {});
    stub.respondAlways(() => jsonResponse({ incomingEnvelopes: [serverAckEnvelope({ timestamp: 8 })] }));
    await transport.sendEnvelope(ackEnvelope());
    await transport.flushBatch();
    unsubscribe();
    unsubscribeLegacy();
    await transport.sendEnvelope(ackEnvelope());
    await transport.flushBatch();
    assert.deepEqual(seen, [8]);
    transport.close();
  });

  it("pulls stream ranges and returns null on HTTP error, network error or after close", async () => {
    const transport = createTransport(stub, { customHeaders: { "X-Tenant": "t1" } });
    stub.respondOnce(({ body }) => jsonResponse({ ...body, operations: [] }));
    const response = await transport.pullStreamRange(rangeRequest());
    assert.deepEqual(response, { ...rangeRequest(), operations: [] });
    assert.equal(stub.requests[0].url, "https://sync.example/api/range");
    assert.equal(stub.requests[0].headers["X-Tenant"], "t1");

    stub.respondOnce(() => jsonResponse({}, { ok: false, status: 500 }));
    assert.equal(await transport.pullStreamRange(rangeRequest()), null);
    stub.respondOnce(() => {
      throw new TypeError("fetch failed");
    });
    assert.equal(await transport.pullStreamRange(rangeRequest()), null);
    transport.close();
    assert.equal(await transport.pullStreamRange(rangeRequest()), null);
    assert.equal(stub.requests.length, 3);
  });

  it("posts legacy packets to /legacy and swallows their network errors", async () => {
    const transport = createTransport(stub, { customHeaders: { "X-Tenant": "t1" } });
    await transport.send({ mutations: [{ id: "m1" }] });
    stub.respondOnce(() => {
      throw new TypeError("fetch failed");
    });
    await transport.send({ mutations: [{ id: "m2" }] });
    assert.deepEqual(stub.requests.map((request) => [request.url, request.body.mutations[0].id]), [
      ["https://sync.example/api/legacy", "m1"],
      ["https://sync.example/api/legacy", "m2"],
    ]);
    assert.equal(stub.requests[0].headers["X-Tenant"], "t1");
    transport.close();
  });

  it("on shutdown drops the pending batch, cancels its timer and ignores later sends", async () => {
    const transport = createTransport(stub);
    await transport.sendEnvelope(ackEnvelope());
    transport.close();
    await tickAndSettle(1_000);
    await transport.flushBatch();
    await transport.sendEnvelope(ackEnvelope());
    await transport.send({ mutations: [] });
    assert.equal(stub.requests.length, 0);
  });

  it("is inert without any fetch implementation", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = undefined;
    try {
      const transport = new HttpSyncTransport({ endpointUrl: "https://x", collectionId: "items", localReplicaId: "r" });
      await transport.sendEnvelope(ackEnvelope());
      await transport.flushBatch();
      await transport.send({ mutations: [] });
      assert.equal(await transport.pullStreamRange(rangeRequest()), null);
      transport.close();
    } finally {
      globalThis.fetch = original;
    }
  });
});
