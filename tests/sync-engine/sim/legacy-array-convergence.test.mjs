/* global process */
// Seeded simulation of the legacy v1 ReplicableArray (the CRDT behind legacy syncCollection): replicas make
// local edits, every operation is broadcast with causal delivery, random interleaving and duplication, and
// every replica must end with the same items. Remote application mirrors syncCollection's applyRemoteMutation.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ReplicableArray } from "../../../packages/sync/dist/crdt/array.js";
import { LWWRegister } from "../../../packages/sync/dist/crdt/lww.js";
import { compareMutationIds } from "../../../packages/sync/dist/crdt/clock.js";
import { mulberry32 } from "./cluster.mjs";

const SEEDS = Number(process.env.LEGACY_SIM_SEEDS ?? 200);

function createReplica(name) {
  return { name, array: new ReplicableArray(), clock: 0, sequence: 0, seen: new Set(), log: [] };
}

function nextId(replica) {
  replica.clock += 1;
  replica.sequence += 1;
  return { timestamp: replica.clock, clientId: replica.name, sequence: replica.sequence };
}

function applyRemote(replica, op) {
  replica.clock = Math.max(replica.clock, op.mutationId.timestamp) + 1;
  if (op.kind === "insert") replica.array.insertWithKey(op.id, op.value, op.indexKey, op.mutationId);
  else if (op.kind === "update") replica.array.update(op.id, op.partial, op.mutationId);
  else if (op.kind === "delete") replica.array.delete(op.id, op.mutationId);
  else if (op.kind === "move") replica.array.move(op.id, op.targetIndex, op.mutationId);
}

/** One local edit chosen by the PRNG from what the replica currently sees. */
function localEdit(replica, prng, kinds, counter) {
  const visible = replica.array.getSortedEntries();
  const insertKind = kinds.includes("append") ? "append" : "insert";
  const kind = visible.length === 0 ? insertKind : kinds[Math.floor(prng() * kinds.length)];
  const mutationId = nextId(replica);
  const pick = () => visible[Math.floor(prng() * visible.length)];
  let op;
  if (kind === "insert" || kind === "append") {
    const id = `${replica.name}-item-${counter}`;
    const value = { title: `t${counter}`, done: false };
    const targetIndex = kind === "append" ? undefined : Math.floor(prng() * (visible.length + 1));
    const entry = replica.array.insert(id, value, mutationId, targetIndex);
    op = { kind: "insert", id, value, indexKey: entry.indexKey, mutationId };
  } else if (kind === "update") {
    const target = pick();
    const partial = prng() < 0.5 ? { title: `u${counter}` } : { done: counter % 2 === 0 };
    replica.array.update(target.id, partial, mutationId);
    op = { kind, id: target.id, partial, mutationId };
  } else if (kind === "updateFull") {
    const target = pick();
    const partial = { title: `f${counter}`, done: counter % 2 === 0 };
    replica.array.update(target.id, partial, mutationId);
    op = { kind: "update", id: target.id, partial, mutationId };
  } else if (kind === "delete") {
    const target = pick();
    replica.array.delete(target.id, mutationId);
    op = { kind, id: target.id, mutationId };
  } else {
    const target = pick();
    const targetIndex = Math.floor(prng() * visible.length);
    replica.array.move(target.id, targetIndex, mutationId);
    op = { kind: "move", id: target.id, targetIndex, mutationId };
  }
  op.key = `${replica.name}#${mutationId.sequence}`;
  op.deps = [...replica.seen];
  replica.seen.add(op.key);
  return op;
}

/**
 * Runs one seed. Returns the replicas' final states. Delivery is causal (an op is delivered only after
 * every op its author had seen), in a random interleaving, with each op duplicated with probability 0.3.
 */
export function runLegacyArraySimulation(seed, { kinds, replicaCount = 3, steps = 30 }) {
  const prng = mulberry32(seed * 104729 + 17);
  const replicas = Array.from({ length: replicaCount }, (_, index) => createReplica(`r${index}`));
  const inFlight = []; // { to, op }
  let counter = 0;
  for (let step = 0; step < steps; step += 1) {
    if (prng() < 0.55 || inFlight.length === 0) {
      const author = replicas[Math.floor(prng() * replicas.length)];
      counter += 1;
      const op = localEdit(author, prng, kinds, counter);
      author.log.push(op);
      for (const other of replicas) {
        if (other === author) continue;
        inFlight.push({ to: other, op });
        if (prng() < 0.3) inFlight.push({ to: other, op });
      }
    } else {
      deliverOne(inFlight, prng);
    }
  }
  while (inFlight.length > 0) deliverOne(inFlight, prng);
  return replicas;
}

function deliverOne(inFlight, prng) {
  const ready = inFlight.filter(({ to, op }) => op.deps.every((dep) => to.seen.has(dep)));
  const choice = ready[Math.floor(prng() * ready.length)];
  inFlight.splice(inFlight.indexOf(choice), 1);
  applyRemote(choice.to, choice.op);
  choice.to.seen.add(choice.op.key);
}

function visibleState(replica) {
  return replica.array.getSortedEntries().map((entry) => ({ id: entry.id, value: entry.value }));
}

function divergence(replicas) {
  const [first, ...rest] = replicas.map(visibleState);
  const index = rest.findIndex((state) => JSON.stringify(state) !== JSON.stringify(first));
  return index < 0 ? null : { a: replicas[0].name, b: replicas[index + 1].name, stateA: first, stateB: rest[index] };
}

function failingSeeds(options) {
  const failures = [];
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const diverged = divergence(runLegacyArraySimulation(seed, options));
    if (diverged) failures.push({ seed, ...diverged });
  }
  return failures;
}

describe(`legacy ReplicableArray convergence (${SEEDS} seeds, causal delivery, reordering and duplication)`, () => {
  it("converges with appends and full-value updates", () => {
    const failures = failingSeeds({ kinds: ["append", "updateFull"] });
    assert.deepEqual(failures.map((failure) => failure.seed), [], JSON.stringify(failures[0], null, 1));
  });

  it("converges with appends and deletes", () => {
    const failures = failingSeeds({ kinds: ["append", "delete"] });
    assert.deepEqual(failures.map((failure) => failure.seed), [], JSON.stringify(failures[0], null, 1));
  });

  it("converges when an update and a delete of one item are concurrent", { todo: "open finding: an update arriving on a tombstone is dropped, and a delete older than an applied update is dropped, so the outcome depends on arrival order" }, () => {
    const failures = failingSeeds({ kinds: ["append", "updateFull", "delete"] });
    assert.deepEqual(failures.map((failure) => failure.seed), []);
  });

  it("gives the same result for a concurrent update and delete in either arrival order", { todo: "open finding: same as above, minimal two-replica case" }, () => {
    const make = () => {
      const array = new ReplicableArray();
      array.insertWithKey("x", { title: "t" }, "a0", { timestamp: 1, clientId: "a", sequence: 1 });
      return array;
    };
    const update = { id: { timestamp: 6, clientId: "b", sequence: 2 }, partial: { title: "u" } };
    const remove = { timestamp: 5, clientId: "a", sequence: 2 };
    const deleteFirst = make();
    deleteFirst.delete("x", remove);
    deleteFirst.update("x", update.partial, update.id);
    const updateFirst = make();
    updateFirst.update("x", update.partial, update.id);
    updateFirst.delete("x", remove);
    assert.deepEqual(deleteFirst.toArray(), updateFirst.toArray());
  });

  it("is idempotent: applying every operation a second time changes nothing", () => {
    for (let seed = 1; seed <= Math.min(SEEDS, 50); seed += 1) {
      const replicas = runLegacyArraySimulation(seed, { kinds: ["append", "updateFull"] });
      const before = JSON.stringify(visibleState(replicas[0]));
      const replay = replicas.flatMap((replica) => replica.log);
      for (const op of replay) applyRemote(replicas[0], op);
      assert.equal(JSON.stringify(visibleState(replicas[0])), before, `seed ${seed}`);
    }
  });

  it("converges with inserts at any position", { todo: "open finding: concurrent inserts at one position share an index key, and a later local insert between them throws" }, () => {
    const failures = failingSeeds({ kinds: ["insert", "updateFull"] });
    assert.deepEqual(failures.map((failure) => failure.seed), []);
  });

  it("can insert between two items that were inserted concurrently at the same position", { todo: "open finding: generateKeyBetween throws on equal neighbour keys" }, () => {
    const a = new ReplicableArray();
    const b = new ReplicableArray();
    const x = a.insert("x", "X", { timestamp: 1, clientId: "a", sequence: 1 });
    const y = b.insert("y", "Y", { timestamp: 1, clientId: "b", sequence: 1 });
    assert.equal(x.indexKey, y.indexKey, "both replicas chose the same key for the same position");
    a.insertWithKey("y", "Y", y.indexKey, { timestamp: 1, clientId: "b", sequence: 1 });
    b.insertWithKey("x", "X", x.indexKey, { timestamp: 1, clientId: "a", sequence: 1 });
    assert.deepEqual(a.toArray(), b.toArray(), "the order itself converges");
    a.insert("z", "Z", { timestamp: 3, clientId: "a", sequence: 2 }, 1);
    assert.deepEqual(a.toArray(), ["X", "Z", "Y"]);
  });

  it("converges when concurrent updates change different fields of one item", { todo: "open finding: entry-level LWW drops a concurrent partial update that arrives after a newer one" }, () => {
    const failures = failingSeeds({ kinds: ["append", "update"] });
    assert.deepEqual(failures.map((failure) => failure.seed), []);
  });

  it("keeps both fields when two partial updates of one item arrive in either order", { todo: "open finding: minimal case of the partial-update loss" }, () => {
    const make = () => {
      const array = new ReplicableArray();
      array.insertWithKey("x", { title: "t", done: false }, "a0", { timestamp: 1, clientId: "a", sequence: 1 });
      return array;
    };
    const first = { partial: { title: "u" }, id: { timestamp: 5, clientId: "a", sequence: 2 } };
    const second = { partial: { done: true }, id: { timestamp: 6, clientId: "b", sequence: 2 } };
    const inOrder = make();
    inOrder.update("x", first.partial, first.id);
    inOrder.update("x", second.partial, second.id);
    const reversed = make();
    reversed.update("x", second.partial, second.id);
    reversed.update("x", first.partial, first.id);
    assert.deepEqual(reversed.toArray(), inOrder.toArray());
  });

  it("converges with concurrent moves", { todo: "open finding: a remote move carries a target index, not an index key, so replicas compute different keys, and a later move between equal keys throws" }, () => {
    const failures = failingSeeds({ kinds: ["append", "updateFull", "move"] });
    assert.deepEqual(failures.map((failure) => failure.seed), []);
  });
});

describe("legacy LWWRegister merge properties (seeded)", () => {
  it("is commutative, associative and idempotent over shuffled, duplicated writes", () => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const prng = mulberry32(seed);
      const writes = Array.from({ length: 2 + Math.floor(prng() * 8) }, (_, index) => ({
        value: `v${index}`,
        id: { timestamp: 1 + Math.floor(prng() * 5), clientId: `c${Math.floor(prng() * 3)}`, sequence: index + 1 },
      }));
      const expected = writes.reduce((best, write) => (compareMutationIds(write.id, best.id) > 0 ? write : best));
      for (let trial = 0; trial < 4; trial += 1) {
        const order = [...writes, ...writes.filter(() => prng() < 0.4)].sort(() => prng() - 0.5);
        const register = new LWWRegister("initial", { timestamp: 0, clientId: "c0", sequence: 0 });
        for (const write of order) register.merge(write.value, write.id);
        assert.equal(register.value, expected.value, `seed ${seed} trial ${trial}`);
        assert.deepEqual(register.mutationId, expected.id);
        const restored = LWWRegister.fromJSON(register.toJSON());
        assert.equal(restored.value, expected.value);
        assert.equal(restored.set("older", { timestamp: -1, clientId: "c0", sequence: 0 }), false);
      }
    }
  });
});
