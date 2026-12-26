// Contract tests for BroadcastChannelSyncTransport and MultiTabCoordinator over an in-memory channel hub,
// with a controllable clock and mocked intervals: leader loss, split brain after a clock jump, fencing.
import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { BroadcastChannelSyncTransport } from "../../../packages/sync/dist/transport/broadcast-transport.js";
import { MultiTabCoordinator } from "../../../packages/sync/dist/transport/multi-tab.js";
import { SYNC_PROTOCOL_LIMITS } from "../../../packages/sync/dist/protocol/limits.js";
import { createBroadcastHub, ackEnvelope, serverAckEnvelope } from "./fakes.mjs";

const STALE = SYNC_PROTOCOL_LIMITS.TAB_LEASE_TAKEOVER_STALE_MS;

describe("BroadcastChannel transport contract", () => {
  let hub;
  beforeEach(() => {
    hub = createBroadcastHub();
  });

  function createTab(tabIdentifier) {
    return new BroadcastChannelSyncTransport({ collectionId: "items", tabIdentifier, broadcastChannelFactory: hub.factory });
  }

  it("exchanges envelopes and legacy packets between tabs, never echoing to the sender", async () => {
    const tabA = createTab("tab-a");
    const tabB = createTab("tab-b");
    const atA = [];
    const atB = [];
    const legacyAtB = [];
    tabA.onReceiveEnvelope((envelope) => atA.push(envelope.timestamp));
    tabB.onReceiveEnvelope((envelope, principal) => atB.push({ t: envelope.timestamp, principal }));
    tabB.onReceive((packet) => legacyAtB.push(packet));
    await tabA.sendEnvelope(ackEnvelope({ timestamp: 11 }));
    await tabA.send({ mutations: [{ id: "m1" }] });
    assert.deepEqual(atA, []);
    assert.deepEqual(atB.map((entry) => entry.t), [11]);
    assert.equal(atB[0].principal.transportMedium, "broadcast");
    assert.equal(atB[0].principal.tabIdentifier, "tab-b");
    assert.equal(atB[0].principal.transportSenderReplicaId, "server");
    assert.equal(atB[0].principal.channelAuthenticated, false, "a tab without a lease term is not an authenticated principal");
    assert.deepEqual(legacyAtB, [{ mutations: [{ id: "m1" }] }]);
    assert.equal(tabA.channelKind, "broadcast");
    assert.equal(tabA.isBroadcast, true);
    tabA.close();
    tabB.close();
  });

  it("reports an authenticated principal once the receiving tab holds a lease term", async () => {
    const tabA = createTab("tab-a");
    const tabB = createTab("tab-b");
    assert.equal(tabB.coordinator.acquirePrimaryLease(), true);
    let principal;
    tabB.onReceiveEnvelope((_envelope, received) => {
      principal = received;
    });
    await tabA.sendEnvelope(serverAckEnvelope());
    assert.equal(principal.leaseFencingTerm, 1);
    assert.equal(principal.channelAuthenticated, true);
    assert.equal(principal.channelId, "tab:tab-b:term:1");
    tabA.close();
    tabB.close();
  });

  it("drops malformed and foreign messages, delivers duplicates and out-of-order envelopes as received", () => {
    const tab = createTab("tab-a");
    const envelopes = [];
    const packets = [];
    tab.onReceiveEnvelope((envelope) => envelopes.push(envelope.timestamp));
    tab.onReceive((packet) => packets.push(packet));
    const name = "dotmix_sync_broadcast_items";
    for (const raw of [null, "text", 42, { hello: 1 }, { ...ackEnvelope(), extra: 1 }, { ...ackEnvelope(), type: "nope" }]) hub.inject(name, raw);
    for (const timestamp of [3, 1, 3]) hub.inject(name, serverAckEnvelope({ timestamp }));
    hub.inject(name, { acks: [] });
    assert.deepEqual(envelopes, [3, 1, 3]);
    assert.deepEqual(packets, [{ acks: [] }]);
    tab.close();
  });

  it("isolates throwing listeners, honors unsubscribe and stops after close", async () => {
    const tabA = createTab("tab-a");
    const tabB = createTab("tab-b");
    const seen = [];
    tabB.onReceiveEnvelope(() => {
      throw new Error("listener bug");
    });
    tabB.onReceive(() => {
      throw new Error("legacy bug");
    });
    const unsubscribe = tabB.onReceiveEnvelope((envelope) => seen.push(envelope.timestamp));
    const unsubscribeLegacy = tabB.onReceive(() => seen.push("legacy"));
    await tabA.sendEnvelope(serverAckEnvelope({ timestamp: 1 }));
    await tabA.send({ mutations: [] });
    unsubscribe();
    unsubscribeLegacy();
    await tabA.sendEnvelope(serverAckEnvelope({ timestamp: 2 }));
    assert.deepEqual(seen, [1, "legacy"]);

    tabB.close();
    await tabA.sendEnvelope(serverAckEnvelope({ timestamp: 3 }));
    tabA.close();
    const postedBeforeClose = hub.posted.length;
    await tabA.sendEnvelope(serverAckEnvelope({ timestamp: 4 }));
    await tabA.send({ mutations: [] });
    assert.equal(hub.posted.length, postedBeforeClose, "a closed tab posts nothing");
  });

  it("works without any BroadcastChannel implementation", async () => {
    const original = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = undefined;
    try {
      const tab = new BroadcastChannelSyncTransport({ collectionId: "items", tabIdentifier: "solo" });
      await tab.sendEnvelope(ackEnvelope());
      await tab.send({ mutations: [] });
      assert.equal(tab.coordinator.emitHeartbeat(), null);
      tab.close();
    } finally {
      globalThis.BroadcastChannel = original;
    }
  });
});

describe("multi-tab leadership contract", () => {
  let hub;
  let now;
  const clock = () => now;
  beforeEach(() => {
    mock.timers.enable({ apis: ["setInterval"] });
    hub = createBroadcastHub();
    now = 1_000_000;
  });
  afterEach(() => mock.timers.reset());

  function createCoordinator(tabIdentifier, options = {}) {
    return new MultiTabCoordinator({ collectionId: "items", tabIdentifier, clock, broadcastChannelFactory: hub.factory, heartbeatIntervalMilliseconds: 1_000, ...options });
  }

  it("elects one primary, which heartbeats, and keeps the other tab a follower", () => {
    const tabA = createCoordinator("tab-a");
    const tabB = createCoordinator("tab-b");
    const rolesA = [];
    tabA.onRoleChange((role) => rolesA.push(role));
    assert.equal(tabA.acquirePrimaryLease(), true);
    assert.equal(tabA.isPrimary(), true);
    assert.deepEqual(rolesA, ["primary"]);
    assert.equal(tabA.acquirePrimaryLease(), true, "renewing an own lease succeeds");
    assert.deepEqual(rolesA, ["primary"], "a renewal is not a role change");

    assert.equal(tabB.acquirePrimaryLease(), false, "a live leader cannot be taken over");
    assert.equal(tabB.getRole(), "follower");
    assert.equal(tabB.getLeaseRecord().leaseHolderTabId, "tab-a");
    assert.equal(tabB.getFencingTerm(), 1);
    assert.equal(tabB.emitHeartbeat(), null, "followers do not heartbeat");

    const heartbeatsBefore = hub.posted.filter((entry) => entry.data.type === "tab_heartbeat").length;
    mock.timers.tick(3_000);
    const heartbeats = hub.posted.filter((entry) => entry.data.type === "tab_heartbeat");
    assert.equal(heartbeats.length, heartbeatsBefore + 3);
    assert.ok(heartbeats.every((entry) => entry.data.tabIdentifier === "tab-a" && entry.data.leaseFencingTerm === 1));
    tabA.dispose();
    tabB.dispose();
  });

  it("takes over with a higher fencing term after leader loss, and fences the returning old leader", () => {
    const tabA = createCoordinator("tab-a");
    const tabB = createCoordinator("tab-b", { staleTimeoutMilliseconds: STALE });
    const rolesA = [];
    tabA.onRoleChange((role) => rolesA.push(role));
    tabA.acquirePrimaryLease();
    tabB.startFollowerMonitoring();

    // Leader loss: tab A is frozen (no heartbeats) but still believes it is primary.
    tabA.stopHeartbeat();
    now += STALE - 1;
    mock.timers.tick(STALE);
    assert.equal(tabB.getRole(), "follower", "no takeover before the stale timeout has elapsed");
    now += 1;
    mock.timers.tick(STALE);
    assert.equal(tabB.getRole(), "primary");
    assert.equal(tabB.getFencingTerm(), 2);

    // The fenced old leader cannot publish commits once it sees the higher term.
    assert.deepEqual(rolesA, ["primary", "follower"]);
    assert.equal(tabA.assertActivePrimary().ok, false);
    assert.equal(tabA.assertActivePrimary().code, "SYNC_STALE_TAB_LEASE_FENCED");
    assert.equal(tabA.broadcastPostCommitRefresh(["op-1"]), false);
    tabA.dispose();
    tabB.dispose();
  });

  it("resolves split brain after a forward clock jump in favour of the higher fencing term", () => {
    const sharedA = new Map();
    const sharedB = new Map();
    const tabA = createCoordinator("tab-a", { sharedLeaseStateMap: sharedA });
    const tabB = createCoordinator("tab-b", { sharedLeaseStateMap: sharedB });
    tabA.acquirePrimaryLease();
    hub.setPartitioned(true);
    now += STALE * 3; // wall clock jumps forward while tab B misses heartbeats
    assert.equal(tabB.acquirePrimaryLease(), true, "tab B takes over on the jumped clock");
    assert.equal(tabB.getFencingTerm(), 2);
    assert.equal(tabA.isPrimary(), true, "both tabs believe they are primary while partitioned");
    hub.setPartitioned(false);
    mock.timers.tick(1_000);
    assert.equal(tabA.isPrimary(), false, "the lower term demotes itself on the first higher-term heartbeat");
    assert.equal(tabA.getFencingTerm(), 2);
    assert.equal(tabB.isPrimary(), true);
    tabA.dispose();
    tabB.dispose();
  });

  it("does not take over when the wall clock moves backwards", () => {
    const tabA = createCoordinator("tab-a");
    const tabB = createCoordinator("tab-b", { staleTimeoutMilliseconds: STALE });
    tabA.acquirePrimaryLease();
    tabB.startFollowerMonitoring();
    tabA.stopHeartbeat();
    now -= STALE * 5;
    mock.timers.tick(STALE * 2);
    assert.equal(tabB.getRole(), "follower", "a negative stall never counts as a stalled leader");
    tabA.dispose();
    tabB.dispose();
  });

  it("delivers post-commit refreshes to followers only, ignoring other collections and own echoes", () => {
    const tabA = createCoordinator("tab-a");
    const tabB = createCoordinator("tab-b");
    const refreshed = [];
    tabB.onFollowerRefresh((message) => refreshed.push(message.committedOperationKeys));
    tabB.onFollowerRefresh(() => {
      throw new Error("listener bug");
    });
    const unsubscribeA = tabA.onFollowerRefresh(() => assert.fail("a tab never refreshes from its own message"));
    assert.equal(tabB.broadcastPostCommitRefresh(["x"]), false, "a follower cannot announce commits");
    tabA.acquirePrimaryLease();
    assert.equal(tabA.broadcastPostCommitRefresh(["op-1", "op-2"]), true);
    hub.inject("mix_multitab_items", { type: "post_commit_refresh", collectionId: "other", tabIdentifier: "tab-z", committedOperationKeys: ["foreign"] });
    hub.inject("mix_multitab_items", null);
    assert.deepEqual(refreshed, [["op-1", "op-2"]]);
    unsubscribeA();
    tabA.dispose();
    tabB.dispose();
  });

  it("releases the lease explicitly and ignores everything after dispose", () => {
    const tabA = createCoordinator("tab-a");
    const roles = [];
    const unsubscribe = tabA.onRoleChange((role) => roles.push(role));
    tabA.onRoleChange(() => {
      throw new Error("listener bug");
    });
    tabA.acquirePrimaryLease();
    tabA.releasePrimaryLease();
    tabA.releasePrimaryLease();
    assert.deepEqual(roles, ["primary", "follower"]);
    unsubscribe();
    tabA.startFollowerMonitoring();
    tabA.dispose();
    assert.equal(tabA.acquirePrimaryLease(), false);
    const posted = hub.posted.length;
    mock.timers.tick(60_000);
    assert.equal(hub.posted.length, posted, "no timers survive dispose");
  });
});
