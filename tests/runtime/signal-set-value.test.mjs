// Regression for dotMix 0.7.2: set(fn) always treated fn as an updater, so a
// signal could not hold a function. set.value(fn) stores it as is.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computed, signal } from "../../packages/runtime/dist/core/index.js";

describe("signal.set.value stores functions", () => {
  it("set(fn) is still an updater", () => {
    const count = signal(1);
    count.set((n) => n + 1);
    assert.equal(count(), 2);
  });

  it("set.value(fn) stores the function itself", () => {
    const greet = () => "hello";
    const handler = signal(null);
    handler.set.value(greet);
    assert.equal(handler(), greet);
    assert.equal(handler()(), "hello");
  });

  it("set.value keeps the equality check and the computed-write guard", () => {
    const fn = () => 1;
    const s = signal(fn);
    assert.equal(s.set.value(fn), fn, "same value is a no-op");
    const bad = computed(() => s.set.value(() => 2));
    assert.throws(() => bad(), /MIX_ERR_REACTIVE_CYCLE|Computed/);
  });
});
