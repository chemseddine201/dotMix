/**
 * Legacy ReplicableArray: undoing one local operation (what syncCollection does on rollback or on a
 * rejection) restores only what that operation wrote, and keeps what other operations wrote since.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ReplicableArray } from "../../../packages/sync/dist/crdt/array.js";

const id = (timestamp, clientId = "a", sequence = 1) => ({ timestamp, clientId, sequence });

function withUndo(array, entryId, operationId, operation) {
  const before = array.captureUndo(entryId);
  operation();
  return () => array.undo(entryId, before, operationId);
}

describe("legacy ReplicableArray undo of one operation", () => {
  it("undoing an insert of a new id removes it", () => {
    const array = new ReplicableArray();
    const undo = withUndo(array, "x", id(1), () => array.insert("x", { v: 1 }, id(1)));
    assert.deepEqual(array.toArray(), [{ v: 1 }]);
    undo();
    assert.deepEqual(array.toArray(), []);
  });

  it("undoing a delete brings the item back with its value and place", () => {
    const array = new ReplicableArray();
    array.insert("x", { v: 1 }, id(1));
    array.insert("y", { v: 2 }, id(2));
    const undo = withUndo(array, "x", id(3), () => array.delete("x", id(3)));
    assert.deepEqual(array.toArray(), [{ v: 2 }]);
    undo();
    assert.deepEqual(array.toArray(), [{ v: 1 }, { v: 2 }]);
  });

  it("undoing an update restores its field and keeps a field a later remote update wrote", () => {
    const array = new ReplicableArray();
    array.insert("x", { a: 0, b: 0 }, id(1));
    const undo = withUndo(array, "x", id(2), () => array.update("x", { a: 1 }, id(2)));
    array.update("x", { b: 5 }, id(3, "b"));
    undo();
    assert.deepEqual(array.toArray(), [{ a: 0, b: 5 }]);
  });

  it("does not undo a field that a later operation overwrote", () => {
    const array = new ReplicableArray();
    array.insert("x", { a: 0 }, id(1));
    const undo = withUndo(array, "x", id(2), () => array.update("x", { a: 1 }, id(2)));
    array.update("x", { a: 9 }, id(3, "b"));
    undo();
    assert.deepEqual(array.toArray(), [{ a: 9 }]);
  });

  it("undoing a move restores the old place unless a later move decided it", () => {
    const array = new ReplicableArray();
    array.insert("x", "X", id(1));
    array.insert("y", "Y", id(2));
    array.insert("z", "Z", id(3));
    const undo = withUndo(array, "x", id(4), () => array.move("x", 2, id(4)));
    assert.deepEqual(array.toArray(), ["Y", "Z", "X"]);
    undo();
    assert.deepEqual(array.toArray(), ["X", "Y", "Z"]);

    const undoAgain = withUndo(array, "z", id(5), () => array.move("z", 0, id(5)));
    array.move("z", 1, id(6, "b"));
    undoAgain();
    assert.deepEqual(array.toArray(), ["X", "Z", "Y"], "the later remote move stands");
  });

  it("undoing a local insert keeps a concurrent remote insert of another id", () => {
    const array = new ReplicableArray();
    const undo = withUndo(array, "x", id(1), () => array.insert("x", "X", id(1)));
    array.insertWithKey("r", "R", "b", id(1, "b"));
    undo();
    assert.deepEqual(array.toArray(), ["R"]);
  });
});
