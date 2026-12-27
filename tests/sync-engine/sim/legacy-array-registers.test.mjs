/**
 * Legacy ReplicableArray registers: whole-entry merge between replicas (ReplicableArray.merge, used
 * for snapshot exchange) gives the same result as applying the same operations, for object and
 * plain values, and in either merge direction.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ReplicableArray } from "../../../packages/sync/dist/crdt/array.js";

const id = (timestamp, clientId = "a", sequence = 1) => ({ timestamp, clientId, sequence });
const copy = (array) => JSON.parse(JSON.stringify(array.toJSON()));

function mergedBothWays(left, right) {
  const leftCopy = new ReplicableArray(copy(left));
  const rightCopy = new ReplicableArray(copy(right));
  leftCopy.merge(copy(right));
  rightCopy.merge(copy(left));
  return [leftCopy, rightCopy];
}

describe("legacy ReplicableArray merge of whole entries", () => {
  it("keeps both replicas' concurrent field updates", () => {
    const left = new ReplicableArray();
    left.insert("x", { a: 0, b: 0 }, id(1));
    const right = new ReplicableArray(copy(left));
    left.update("x", { a: 1 }, id(2, "a"));
    right.update("x", { b: 2 }, id(2, "b"));
    for (const replica of mergedBothWays(left, right)) assert.deepEqual(replica.toArray(), [{ a: 1, b: 2 }]);
  });

  it("a newer insert replaces fields that older updates wrote, and keeps a field a newer update wrote", () => {
    const left = new ReplicableArray();
    left.insert("x", { a: 0, b: 0 }, id(1));
    const right = new ReplicableArray(copy(left));
    left.update("x", { a: 5 }, id(2, "a"));
    right.insert("x", { a: 9, b: 9 }, id(3, "b"));
    left.update("x", { b: 7 }, id(4, "a"));
    for (const replica of mergedBothWays(left, right)) assert.deepEqual(replica.toArray(), [{ a: 9, b: 7 }]);
  });

  it("plain values behave as one register in both merge directions", () => {
    const left = new ReplicableArray();
    left.insert("x", "first", id(1));
    const right = new ReplicableArray(copy(left));
    left.update("x", "left edit", id(2, "a"));
    right.update("x", "right edit", id(2, "b"));
    for (const replica of mergedBothWays(left, right)) assert.deepEqual(replica.toArray(), ["right edit"]);
  });

  it("a value that changes between a plain value and an object converges", () => {
    const left = new ReplicableArray();
    left.insert("x", "plain", id(1));
    const right = new ReplicableArray(copy(left));
    left.insert("x", { now: "object" }, id(2, "a"));
    right.update("x", "still plain", id(3, "b"));
    for (const replica of mergedBothWays(left, right)) assert.deepEqual(replica.toArray(), ["still plain"]);
  });

  it("a delete and a concurrent update merge to the same result both ways", () => {
    const left = new ReplicableArray();
    left.insert("x", { a: 0 }, id(1));
    left.insert("y", { a: 0 }, id(1, "b"));
    const right = new ReplicableArray(copy(left));
    left.delete("x", id(2, "a"));
    right.update("x", { a: 3 }, id(3, "b"));
    right.move("y", 0, id(4, "b"));
    const [one, two] = mergedBothWays(left, right);
    assert.deepEqual(one.toArray(), [{ a: 0 }]);
    assert.deepEqual(two.toArray(), one.toArray());
    assert.deepEqual(one.getSortedEntries().map((entry) => entry.id), two.getSortedEntries().map((entry) => entry.id));
  });

  it("an entry stored before the fix merges with a new-format copy of it", () => {
    const stored = [{ id: "x", indexKey: "a", value: { a: 1, b: 1 }, deleted: false, mutationId: id(5) }];
    const fresh = new ReplicableArray(JSON.parse(JSON.stringify(stored)));
    fresh.update("x", { b: 2 }, id(6, "b"));
    const old = new ReplicableArray(JSON.parse(JSON.stringify(stored)));
    for (const replica of mergedBothWays(old, fresh)) assert.deepEqual(replica.toArray(), [{ a: 1, b: 2 }]);
  });

  it("undo of a plain-value update restores the previous value unless a later write owns it", () => {
    const array = new ReplicableArray();
    array.insert("x", "v1", id(1));
    const before = array.captureUndo("x");
    array.update("x", "v2", id(2));
    array.undo("x", before, id(2));
    assert.deepEqual(array.toArray(), ["v1"]);
    const again = array.captureUndo("x");
    array.update("x", "v3", id(3));
    array.update("x", "remote", id(4, "b"));
    array.undo("x", again, id(3));
    assert.deepEqual(array.toArray(), ["remote"]);
  });
});
