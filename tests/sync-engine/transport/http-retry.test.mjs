// SY-7 (HTTP). Before: a failed batch was re-queued but nothing retried it until the next send, so
// a quiet replica kept its operations queued indefinitely; and pullStreamRange and legacy packet
// posts left out the Authorization and session headers that the batch POST sends.
// Now a failure schedules a retry with exponential backoff (equal jitter, capped), success resets
// it, the failure is reported to onTransportError, and every request carries the same auth headers.
import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { HttpSyncTransport } from "../../../packages/sync/dist/transport/http-transport.js";
import { createFetchStub, jsonResponse, ackEnvelope, rangeRequest } from "./fakes.mjs";

async function tickAndSettle(milliseconds) {
  mock.timers.tick(milliseconds);
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
}
const failing = () => jsonResponse({}, { ok: false, status: 503 });

describe("HTTP transport retry and auth parity", () => {
  let stub;
  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout"] });
    stub = createFetchStub();
  });
  afterEach(() => mock.timers.reset());

  const create = (options = {}) =>
    new HttpSyncTransport({
      endpointUrl: "https://sync.example/api", collectionId: "items", localReplicaId: "local",
      batchIntervalMilliseconds: 50, customFetchFunction: stub.fetch,
      retryBaseMilliseconds: 100, retryMaxMilliseconds: 350, backoffRandom: () => 1, ...options,
    });

  it("retries a failed batch by itself, backing off 100, 200, 350 (cap), then resets after a success", async () => {
    const events = [];
    const transport = create({ onTransportError: (event) => events.push(event.code) });
    for (let failure = 0; failure < 4; failure += 1) stub.respondOnce(failing);
    await transport.sendEnvelope(ackEnvelope({ timestamp: 1 }));
    await tickAndSettle(50);
    assert.equal(stub.requests.length, 1, "first attempt");
    for (const [delay, attempts] of [[100, 2], [200, 3], [350, 4], [350, 5]]) {
      await tickAndSettle(delay - 1);
      assert.equal(stub.requests.length, attempts - 1, `no retry before ${delay} ms`);
      await tickAndSettle(1);
      assert.equal(stub.requests.length, attempts, `retry after ${delay} ms`);
    }
    assert.deepEqual(stub.requests.at(-1).body.envelopes.map((envelope) => envelope.timestamp), [1], "the same batch, nothing lost");
    assert.deepEqual(events, Array(4).fill("SYNC_TRANSPORT_SEND_FAILED"));
    await tickAndSettle(1_000);
    assert.equal(stub.requests.length, 5, "no retry after success");

    stub.respondOnce(failing);
    await transport.sendEnvelope(ackEnvelope({ timestamp: 2 }));
    await tickAndSettle(50);
    await tickAndSettle(99);
    assert.equal(stub.requests.length, 6);
    await tickAndSettle(1);
    assert.equal(stub.requests.length, 7, "the backoff started again from 100 ms");
    transport.close();
  });

  it("jitter keeps the delay between half and all of the backoff step", async () => {
    const transport = create({ backoffRandom: () => 0 });
    stub.respondOnce(failing);
    await transport.sendEnvelope(ackEnvelope());
    await tickAndSettle(50);
    await tickAndSettle(49);
    assert.equal(stub.requests.length, 1);
    await tickAndSettle(1);
    assert.equal(stub.requests.length, 2, "retried after 50 ms, half of the 100 ms step");
    transport.close();
  });

  it("closing cancels a pending retry", async () => {
    const transport = create();
    stub.respondOnce(failing);
    await transport.sendEnvelope(ackEnvelope());
    await tickAndSettle(50);
    transport.close();
    await tickAndSettle(10_000);
    assert.equal(stub.requests.length, 1);
  });

  it("range pulls and legacy posts send the same session and Authorization headers as the batch", async () => {
    const transport = create({ bearerSessionToken: "bearer-1", serverSessionIdentifier: "sess-9" });
    stub.respondAlways(({ body }) => jsonResponse({ ...body, operations: [] }));
    await transport.sendEnvelope(ackEnvelope());
    await transport.flushBatch();
    await transport.pullStreamRange(rangeRequest());
    await transport.send({ mutations: [] });
    for (const request of stub.requests) {
      assert.equal(request.headers.Authorization, "Bearer bearer-1", request.url);
      assert.equal(request.headers["X-Mix-Session"], "sess-9", request.url);
    }
    assert.equal(stub.requests.length, 3);
    transport.close();
  });
});
