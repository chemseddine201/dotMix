/* global structuredClone */
// Deterministic test doubles for the environment the sync transports run in (sockets, fetch, broadcast
// channels). They stand in for the browser/network only; the transports under test are the real dist code.
import { PROTOCOL_VERSION } from "../../../packages/sync/dist/protocol/types.js";

export class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  constructor(url) {
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
    this.sent = [];
    this.closeCalls = 0;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
  }

  send(data) {
    if (this.readyState !== FakeWebSocket.OPEN) throw new Error("InvalidStateError: socket is not open");
    this.sent.push(data);
  }

  close() {
    this.closeCalls += 1;
    this.readyState = FakeWebSocket.CLOSED;
  }

  /** Server side: accept the connection. */
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.({});
  }

  /** Server side: deliver a frame. */
  deliver(data) {
    this.onmessage?.({ data });
  }

  /** Server side or network: drop the connection (error then close, as browsers do). */
  drop() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onerror?.({});
    this.onclose?.({ code: 1006 });
  }

  sentJson() {
    return this.sent.map((frame) => JSON.parse(frame));
  }
}

/** A factory that records every socket it creates; `failNext` makes the next construction throw. */
export function createSocketFactory() {
  const sockets = [];
  let failures = 0;
  const factory = (url) => {
    if (failures > 0) {
      failures -= 1;
      throw new Error("SecurityError: connection refused");
    }
    const socket = new FakeWebSocket(url);
    sockets.push(socket);
    return socket;
  };
  return {
    factory,
    sockets,
    failNext(count = 1) {
      failures += count;
    },
    get last() {
      return sockets[sockets.length - 1];
    },
  };
}

/** fetch double: records requests and answers from a queue of responders. */
export function createFetchStub() {
  const requests = [];
  const responders = [];
  let fallback = () => jsonResponse({});
  const fetchStub = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : undefined;
    requests.push({ url, method: init?.method, headers: { ...init?.headers }, body });
    const responder = responders.length > 0 ? responders.shift() : fallback;
    return responder({ url, body });
  };
  return {
    fetch: fetchStub,
    requests,
    respondOnce(responder) {
      responders.push(responder);
    },
    respondAlways(responder) {
      fallback = responder;
    },
  };
}

export function jsonResponse(value, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => value };
}

/** In-memory BroadcastChannel hub: same-name channels deliver to every other open channel, synchronously. */
export function createBroadcastHub() {
  const channels = new Set();
  const posted = [];
  let partitioned = false;
  class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      this.closed = false;
      channels.add(this);
    }
    postMessage(data) {
      if (this.closed) throw new Error("InvalidStateError: channel is closed");
      posted.push({ name: this.name, data });
      if (partitioned) return;
      const copy = structuredClone(data);
      for (const other of channels) {
        if (other !== this && other.name === this.name && !other.closed) other.onmessage?.({ data: structuredClone(copy) });
      }
    }
    close() {
      this.closed = true;
      channels.delete(this);
    }
  }
  return {
    factory: (name) => new FakeBroadcastChannel(name),
    posted,
    channels,
    /** Deliver raw data to every open channel of `name` as if another tab posted it. */
    inject(name, data) {
      for (const channel of channels) if (channel.name === name && !channel.closed) channel.onmessage?.({ data });
    },
    setPartitioned(value) {
      partitioned = value;
    },
  };
}

export function ackEnvelope({ collectionId = "items", senderReplicaId = "server", timestamp = 1000, fromReplicaId = "peer-1" } = {}) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    type: "ack",
    collectionId,
    senderReplicaId,
    timestamp,
    payload: { collectionId, fromReplicaId, epochNumber: 1, durableFrontier: { "peer-1": 3 } },
  };
}

export function serverAckEnvelope({ collectionId = "items", opKey = "op-1", timestamp = 1000 } = {}) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    type: "serverAck",
    collectionId,
    senderReplicaId: "server",
    timestamp,
    payload: { opKey, serverTimestamp: timestamp },
  };
}

export function rangeRequest(overrides = {}) {
  return { collectionId: "items", requesterReplicaId: "local", targetReplicaId: "server", streamKey: "s1", fromSeq: 1, toSeq: 5, ...overrides };
}
