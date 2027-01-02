/* global EventTarget, Event */
// Regression for dotMix 0.7.2: event handlers were not run inside batch(), so
// a handler that wrote two signals made every dependent effect run once per
// write and observe the intermediate state. Uses Node's EventTarget; no DOM
// library is needed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createEffect, createRoot, signal } from "../../packages/runtime/dist/core/index.js";
import { addEventListener } from "../../packages/runtime/dist/dom/attributes.js";
import { __mixOnEvent } from "../../packages/runtime/dist/dom/directives/events.js";

function setup(attach) {
  const seen = [];
  let dispose;
  const target = new EventTarget();
  createRoot((d) => {
    dispose = d;
    const first = signal("Ada");
    const last = signal("Lovelace");
    createEffect(() => {
      seen.push(`${first()} ${last()}`);
    });
    attach(target, "rename", () => {
      first.set("Grace");
      last.set("Hopper");
    });
  });
  return { seen, target, dispose };
}

describe("event handlers run as one batched update", () => {
  it("addEventListener (plain on: bindings)", () => {
    const { seen, target, dispose } = setup(addEventListener);
    target.dispatchEvent(new Event("rename"));
    assert.deepEqual(seen, ["Ada Lovelace", "Grace Hopper"], "one run, no 'Grace Lovelace' state");
    dispose();
  });

  it("__mixOnEvent (bindings with modifiers)", () => {
    const { seen, target, dispose } = setup((t, name, fn) => __mixOnEvent(t, name, fn, { stop: true }));
    target.dispatchEvent(new Event("rename"));
    assert.deepEqual(seen, ["Ada Lovelace", "Grace Hopper"]);
    dispose();
  });
});
