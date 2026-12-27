// Overlay host and reconciler: optimistic intents shown at once, removed on commit, rolled back with an
// error on failure, commits batched in order per microtask; and a seeded property that the optimized
// reconcile() equals folding applyIntent() over the same intents.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DefaultOverlayHost } from "../../../packages/sync/dist/overlay/host.js";
import { DefaultOverlayReconciler } from "../../../packages/sync/dist/overlay/reconciler.js";
import { mulberry32 } from "../sim/cluster.mjs";

let intentCounter = 0;
function intent(kind, externalId, extra = {}) {
  intentCounter += 1;
  return { intentId: `i${intentCounter}`, collectionId: "items", kind, externalId, createdAt: intentCounter, associatedMutation: {}, ...extra };
}

describe("overlay host", () => {
  it("shows an optimistic insert at once and drops the intent after the commit succeeds", async () => {
    const changes = [];
    const host = new DefaultOverlayHost({ onChange: (items) => changes.push(items.map((item) => item.id)) });
    const committed = [{ id: "a" }];
    let finishCommit;
    const commit = new Promise((resolve) => {
      finishCommit = resolve;
    });
    const action = host.applyOptimisticAction(intent("insert", "b", { fullFields: { id: "b" } }), committed, () => commit);
    assert.deepEqual(changes, [["a", "b"]], "visible before the commit");
    assert.equal(host.pendingCount(), 1);
    assert.equal(host.pendingIntents()[0].externalId, "b");
    finishCommit();
    await action;
    assert.equal(host.pendingCount(), 0);
    assert.deepEqual(changes.at(-1), ["a"], "after commit the overlay no longer adds the item");
  });

  it("rolls back a failed commit, reports the error, and wraps non-Error failures", async () => {
    const errors = [];
    const changes = [];
    const host = new DefaultOverlayHost({ onChange: (items) => changes.push(items.length), onError: (id, error) => errors.push([id, error.message]) });
    const failing = intent("delete", "a");
    await assert.rejects(host.applyOptimisticAction(failing, [{ id: "a" }], async () => {
      throw new Error("quota exceeded");
    }), /quota exceeded/);
    const nonError = intent("delete", "a");
    await assert.rejects(host.applyOptimisticAction(nonError, [{ id: "a" }], async () => {
      throw "string failure";
    }), /string failure/);
    assert.deepEqual(errors, [[failing.intentId, "quota exceeded"], [nonError.intentId, "string failure"]]);
    assert.equal(host.pendingCount(), 0);
    assert.deepEqual(changes, [0, 1, 0, 1], "hidden while pending, restored after the rollback");
  });

  it("runs commits scheduled in one turn as one ordered batch, isolating a failing one", async () => {
    const host = new DefaultOverlayHost();
    const order = [];
    const first = host.scheduleMicrotaskCommit(async () => {
      await Promise.resolve();
      order.push(1);
    });
    const second = host.scheduleMicrotaskCommit(async () => {
      order.push(2);
      throw new Error("second failed");
    });
    const third = host.scheduleMicrotaskCommit(async () => {
      order.push(3);
    });
    assert.deepEqual(order, [], "nothing runs synchronously");
    await first;
    await assert.rejects(second, /second failed/);
    await third;
    assert.deepEqual(order, [1, 2, 3]);
    await host.scheduleMicrotaskCommit(async () => order.push(4));
    assert.deepEqual(order, [1, 2, 3, 4], "a later turn starts a new batch");
  });

  it("removes one intent, rolls back all of them, and works without listeners", () => {
    const host = new DefaultOverlayHost();
    const a = intent("insert", "a");
    host.addIntent(a);
    host.addIntent(intent("insert", "b"));
    host.rollbackIntent(a.intentId);
    host.rollbackIntent(a.intentId, new Error("no listener to tell"));
    assert.deepEqual(host.getEffectiveItems([]), [{ id: "b" }]);
    host.rollbackIntent();
    assert.equal(host.pendingCount(), 0);
    host.addIntent(intent("clear", "*"));
    assert.deepEqual(host.getEffectiveItems([{ id: "x" }]), []);
    host.clearIntents();
    assert.deepEqual(host.getEffectiveItems([{ id: "x" }]), [{ id: "x" }]);
  });
});

describe("overlay reconciler", () => {
  const reconciler = new DefaultOverlayReconciler();

  it("applies each intent kind and leaves unknown kinds and missing targets alone", () => {
    const items = [{ id: "a", v: 1 }, { externalId: "b", v: 2 }, "plain"];
    assert.deepEqual(reconciler.applyIntent(items, intent("insert", "c", { targetIndex: 1, fullFields: { id: "c" } })).map((item) => item.id ?? item.externalId ?? item), ["a", "c", "b", "plain"]);
    assert.deepEqual(reconciler.applyIntent(items, intent("insert", "a", { partialFields: { id: "a", v: 9 } }))[0], { id: "a", v: 9 });
    assert.deepEqual(reconciler.applyIntent(items, intent("update", "b", { partialFields: { v: 3 } }))[1], { externalId: "b", v: 3 });
    assert.deepEqual(reconciler.applyIntent(items, intent("update", "zz", { partialFields: { v: 3 } })), items);
    assert.deepEqual(reconciler.applyIntent(items, intent("delete", "a")).length, 2);
    assert.deepEqual(reconciler.applyIntent(items, intent("move", "a", { targetIndex: 99 }))[2], { id: "a", v: 1 });
    assert.deepEqual(reconciler.applyIntent(items, intent("move", "a")), items);
    assert.deepEqual(reconciler.applyIntent(items, intent("clear", "*")), []);
    assert.deepEqual(reconciler.applyIntent(items, intent("teleport", "a")), items);
    assert.deepEqual(reconciler.rollbackIntent(items, "i1"), items);
  });

  it("reconcile() equals folding applyIntent() over the intents (300 seeded cases)", () => {
    const kinds = ["insert", "insert", "update", "delete", "move", "clear"];
    for (let seed = 1; seed <= 300; seed += 1) {
      const prng = mulberry32(seed);
      const pick = (list) => list[Math.floor(prng() * list.length)];
      const ids = ["a", "b", "c", "d", "e", "f"];
      const committed = ids.filter(() => prng() < 0.6).map((id, index) => (index % 3 === 0 ? { externalId: id, v: index } : { id, v: index }));
      if (prng() < 0.2) committed.push({ id: committed[0]?.id ?? "a", v: "duplicate" });
      const intents = Array.from({ length: Math.floor(prng() * 8) }, () => {
        const kind = prng() < 0.05 ? "clear" : pick(kinds.slice(0, 5));
        const externalId = pick(ids);
        const extra = {};
        if (prng() < 0.5) extra.targetIndex = Math.floor(prng() * 8) - 1;
        if (kind === "insert" && prng() < 0.7) extra.fullFields = prng() < 0.8 ? { id: externalId, v: `n${seed}` } : { id: `${externalId}-renamed` };
        if (kind === "update" || (kind === "insert" && !extra.fullFields && prng() < 0.5)) extra.partialFields = { v: `p${seed}` };
        return intent(kind, externalId, extra);
      });
      const folded = intents.reduce((items, pending) => reconciler.applyIntent(items, pending), committed);
      assert.deepEqual(reconciler.reconcile(committed, intents), folded, `seed ${seed}`);
    }
  });
});
