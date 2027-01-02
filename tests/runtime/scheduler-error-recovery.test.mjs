import test from "node:test";
import assert from "node:assert/strict";
import {
  signal,
  createEffect,
  createRoot,
  configureScheduler
} from "../../node_modules/@dotmix/runtime/dist/core/index.js";

// Regression for dotMix 0.7.2: a cleanup that throws during a flush froze the
// throwing effect and every effect queued after it, forever.

test("a throwing effect cleanup does not freeze effects in the same flush", () => {
  const errors = [];
  configureScheduler({ onUncaughtError: err => errors.push(err) });
  try {
    createRoot(dispose => {
      const s = signal(0);
      const other = signal(0);
      const aRuns = [];
      const bRuns = [];
      let throwOnce = true;

      createEffect(() => {
        aRuns.push([s(), other()]);
        return () => {
          if (throwOnce) {
            throwOnce = false;
            throw new Error("cleanup boom");
          }
        };
      });
      createEffect(() => {
        bRuns.push(s());
      });

      s.set(1); // A's cleanup throws during this flush; B is queued after A
      assert.equal(errors.length, 1);
      assert.equal(errors[0].message, "cleanup boom");
      assert.deepEqual(aRuns.at(-1), [1, 0], "A still ran after its cleanup threw");
      assert.deepEqual(bRuns, [0, 1], "B ran in the same flush");

      s.set(2);
      assert.deepEqual(aRuns.at(-1), [2, 0], "A reacts to the next write");
      assert.deepEqual(bRuns, [0, 1, 2], "B reacts to the next write");

      other.set(5); // independent signal only read by A
      assert.deepEqual(aRuns.at(-1), [2, 5], "A reacts to an independent signal");
      dispose();
    });
  } finally {
    configureScheduler({ onUncaughtError: null });
  }
});

test("without an error handler the cleanup error is rethrown but effects keep working", () => {
  createRoot(dispose => {
    const s = signal(0);
    const aRuns = [];
    const bRuns = [];
    let throwOnce = true;

    createEffect(() => {
      aRuns.push(s());
      return () => {
        if (throwOnce) {
          throwOnce = false;
          throw new Error("cleanup boom");
        }
      };
    });
    createEffect(() => {
      bRuns.push(s());
    });

    assert.throws(() => s.set(1), /cleanup boom/);
    assert.deepEqual(aRuns, [0, 1]);
    assert.deepEqual(bRuns, [0, 1]);

    s.set(2);
    assert.deepEqual(aRuns, [0, 1, 2]);
    assert.deepEqual(bRuns, [0, 1, 2]);
    dispose();
  });
});

test("an error handler that throws does not freeze later queued effects", () => {
  createRoot(dispose => {
    const s = signal(0);
    const bRuns = [];
    configureScheduler({
      onUncaughtError: err => {
        throw err;
      }
    });
    try {
      let fail = false;
      createEffect(() => {
        s();
        if (fail) {
          throw new Error("body boom");
        }
      });
      createEffect(() => {
        bRuns.push(s());
      });
      fail = true;
      assert.throws(() => s.set(1), /body boom/);
      fail = false;
      s.set(2);
      assert.equal(bRuns.at(-1), 2, "B keeps reacting after the handler threw");
    } finally {
      configureScheduler({ onUncaughtError: null });
    }
    dispose();
  });
});
