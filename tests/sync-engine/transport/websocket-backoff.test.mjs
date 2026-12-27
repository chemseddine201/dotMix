// SY-7 (WebSocket). Before: reconnects ran at a fixed interval with no backoff or jitter, so every
// client that lost the server retried in lockstep, forever, at the same rate. Now the delay doubles
// from the interval up to a cap, with equal jitter, and resets once a connection opens.
import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { AuthenticatedWebSocketTransport } from "../../../packages/sync/dist/transport/websocket-transport.js";
import { createSocketFactory } from "./fakes.mjs";

describe("WebSocket reconnect backoff", () => {
  let sockets;
  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout"] });
    sockets = createSocketFactory();
  });
  afterEach(() => mock.timers.reset());

  const create = (options) =>
    new AuthenticatedWebSocketTransport({
      serverWebSocketUrl: "wss://sync.example/items", collectionId: "items", localReplicaId: "local",
      reconnectIntervalMilliseconds: 100, reconnectMaxMilliseconds: 700, webSocketFactory: sockets.factory, ...options,
    });

  /** Drops the current socket before it opens and checks the next attempt comes exactly after `delay`. */
  function expectRetryAfter(delay) {
    const before = sockets.sockets.length;
    sockets.last.drop();
    mock.timers.tick(delay - 1);
    assert.equal(sockets.sockets.length, before, `no reconnect before ${delay} ms`);
    mock.timers.tick(1);
    assert.equal(sockets.sockets.length, before + 1, `reconnect after ${delay} ms`);
  }

  it("doubles the delay while connections keep failing, caps it, and resets after an open", () => {
    const transport = create({ backoffRandom: () => 1 });
    for (const delay of [100, 200, 400, 700, 700]) expectRetryAfter(delay);
    sockets.last.open();
    expectRetryAfter(100);
    transport.close();
  });

  it("jitter: each delay is between half and all of its step", () => {
    const low = create({ backoffRandom: () => 0 });
    for (const delay of [50, 100, 200, 350]) expectRetryAfter(delay);
    low.close();
    const middle = create({ backoffRandom: () => 0.5 });
    expectRetryAfter(75);
    expectRetryAfter(150);
    middle.close();
  });

  it("two clients with different jitter do not retry in the same tick", () => {
    const first = createSocketFactory();
    const second = createSocketFactory();
    const a = create({ webSocketFactory: first.factory, backoffRandom: () => 0.1 });
    const b = create({ webSocketFactory: second.factory, backoffRandom: () => 0.9 });
    first.last.drop();
    second.last.drop();
    mock.timers.tick(55);
    assert.deepEqual([first.sockets.length, second.sockets.length], [2, 1]);
    mock.timers.tick(40);
    assert.deepEqual([first.sockets.length, second.sockets.length], [2, 2]);
    a.close();
    b.close();
  });
});
