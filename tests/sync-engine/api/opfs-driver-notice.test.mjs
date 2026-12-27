/* global console */
// SY-8: driver "opfs" is not silent any more.
// Before: driver "opfs" with no engine quietly selected the legacy engine (with its known
// convergence defects), and engine "replicated" with driver "opfs" kept everything in memory with
// only a status flag (SYNC_OPFS_NOT_SUPPORTED) to say nothing is persisted. Now both print a
// console warning that says what happens and what to do instead. An explicit engine "legacy"
// stays quiet (it is a deliberate opt-in), and the behaviour itself is unchanged.
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { MemoryDriver, SyncEngine, syncCollection, syncSignal } from "../../../packages/sync/dist/index.js";

let warnings;
beforeEach(() => {
  warnings = [];
  mock.method(console, "warn", (...args) => warnings.push(args.join(" ")));
});
afterEach(() => mock.restoreAll());

const engine = () => new SyncEngine({ driver: new MemoryDriver() });

describe("driver opfs notices", () => {
  it("an implicit legacy engine for opfs warns, naming the legacy engine and the alternative", async () => {
    syncCollection({ key: "opfs-implicit", driver: "opfs", syncEngine: engine() });
    syncSignal(0, { key: "opfs-implicit-signal", driver: "opfs", syncEngine: engine() });
    const notices = warnings.filter((text) => text.includes("opfs"));
    assert.equal(notices.length, 2, warnings.join("\n"));
    for (const text of notices) {
      assert.match(text, /legacy engine/);
      assert.match(text, /indexeddb/);
    }
  });

  it("an explicit legacy engine with opfs stays quiet", async () => {
    syncCollection({ key: "opfs-explicit", driver: "opfs", engine: "legacy", syncEngine: engine() });
    assert.deepEqual(warnings.filter((text) => text.includes("opfs")), []);
  });

  it("the replicated engine with opfs warns that nothing is persisted, and keeps the error status", async () => {
    const collection = syncCollection({ key: "opfs-replicated", driver: "opfs", engine: "replicated", syncEngine: engine() });
    await collection.ready;
    assert.equal(collection.status(), "error");
    assert.equal(collection.errorCode(), "SYNC_OPFS_NOT_SUPPORTED");
    const notices = warnings.filter((text) => text.includes("SYNC_OPFS_NOT_SUPPORTED"));
    assert.equal(notices.length, 1, warnings.join("\n"));
    assert.match(notices[0], /not persisted/);
  });
});
