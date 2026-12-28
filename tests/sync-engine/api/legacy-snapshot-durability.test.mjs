/* global setTimeout, process */
// M1 (audit 0.6.0): since 2271ede the legacy syncCollection saves its snapshot on an unref'd
// setTimeout(0) after a mutation resolves, so the save is lost when the page is hidden or closed, or
// the Node process exits, right after `await insert()`. Saves stay coalesced (one per task: a
// sequential loop of awaited inserts must not write the whole snapshot each time), and a pending save
// is now written when the page is hidden (pagehide, visibilitychange to hidden), when the Node process
// is about to exit (beforeExit), and before close() resolves. A failed write is never an unhandled
// rejection.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The page lifecycle the collection hooks into: a window-like event target, installed before the
// first collection is created.
const pageListeners = new Map();
globalThis.addEventListener = (type, listener) => {
  if (!pageListeners.has(type)) pageListeners.set(type, new Set());
  pageListeners.get(type).add(listener);
};
globalThis.removeEventListener = (type, listener) => pageListeners.get(type)?.delete(listener);
const firePage = (type) => {
  for (const listener of pageListeners.get(type) ?? []) listener({ type });
};

const { SyncEngine } = await import("../../../packages/sync/dist/engine/engine.js");
const { MemoryDriver } = await import("../../../packages/sync/dist/storage/memory.js");
const { syncCollection } = await import("../../../packages/sync/dist/primitives/syncCollection.js");

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const distUrl = (rel) => pathToFileURL(path.join(repoRoot, "packages/sync/dist", rel)).href;

class CountingDriver extends MemoryDriver {
  constructor() {
    super();
    this.writes = 0;
  }
  async setItem(key, value) {
    this.writes += 1;
    // An asynchronous backend (IndexedDB, OPFS): the write completes on a later task.
    await new Promise((resolve) => setTimeout(resolve, 2));
    return super.setItem(key, value);
  }
}

class FailingDriver extends MemoryDriver {
  async setItem() {
    throw new Error("quota exceeded");
  }
}

const storedIds = (driver, key) => (driver.getItemSync(key) ?? []).filter((entry) => !entry.deleted).map((entry) => entry.id).sort();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function openList(driver, key) {
  const engine = new SyncEngine({ clientId: "solo", driver, initialOnline: false });
  const list = syncCollection({ key, engine: "legacy", syncEngine: engine, driver });
  await list.ready;
  return { engine, list };
}

describe("legacy syncCollection: a pending snapshot save is not lost (M1)", () => {
  it("pagehide right after await insert() writes the snapshot", async () => {
    const driver = new CountingDriver();
    const { engine, list } = await openList(driver, "pagehide");
    await list.insert({ id: "a", title: "kept" });
    const writesBefore = driver.writes;
    firePage("pagehide");
    assert.equal(driver.writes, writesBefore + 1, "the write starts inside the pagehide handler, before the page goes away");
    await wait(10);
    assert.deepEqual(storedIds(driver, "pagehide"), ["a"]);
    engine.destroy();
  });

  it("visibilitychange to hidden right after await update() writes the snapshot", async () => {
    const driver = new CountingDriver();
    const { engine, list } = await openList(driver, "hidden");
    await list.insert({ id: "a", title: "first" });
    firePage("pagehide");
    await wait(10);
    await list.update("a", { title: "edited" });
    const writesBefore = driver.writes;
    const previous = globalThis.document;
    globalThis.document = { visibilityState: "visible" };
    try {
      firePage("visibilitychange");
      assert.equal(driver.writes, writesBefore, "becoming visible writes nothing");
      globalThis.document = { visibilityState: "hidden" };
      firePage("visibilitychange");
      assert.equal(driver.writes, writesBefore + 1, "the write starts when the page is hidden");
    } finally {
      if (previous === undefined) delete globalThis.document;
      else globalThis.document = previous;
    }
    await wait(10);
    assert.equal(driver.getItemSync("hidden").find((entry) => entry.id === "a").value.title, "edited");
    engine.destroy();
  });

  it("close() resolves after the pending snapshot is written", async () => {
    const driver = new CountingDriver();
    const { engine, list } = await openList(driver, "close");
    await list.insert({ id: "x", title: "x" });
    await list.close();
    assert.deepEqual(storedIds(driver, "close"), ["x"]);
    engine.destroy();
  });

  it("a Node process that exits right after await insert() writes the snapshot first", () => {
    const script = `
      const { SyncEngine } = await import(${JSON.stringify(distUrl("engine/engine.js"))});
      const { MemoryDriver } = await import(${JSON.stringify(distUrl("storage/memory.js"))});
      const { syncCollection } = await import(${JSON.stringify(distUrl("primitives/syncCollection.js"))});
      class ReportingDriver extends MemoryDriver {
        async setItem(key, value) {
          await new Promise((resolve) => setTimeout(resolve, 2));
          await super.setItem(key, value);
          if (key === "exit") process.stdout.write("saved:" + value.map((entry) => entry.id).join(",") + "\\n");
        }
      }
      const driver = new ReportingDriver();
      const engine = new SyncEngine({ clientId: "solo", driver, initialOnline: false });
      const list = syncCollection({ key: "exit", engine: "legacy", syncEngine: engine, driver });
      await list.ready;
      await list.insert({ id: "last", title: "written before exit" });
    `;
    const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf-8", timeout: 20000 });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^saved:last$/m, `stdout: ${JSON.stringify(res.stdout)}`);
  });

  it("saves stay coalesced: 200 awaited inserts and a burst of 200 each write the snapshot a few times at most", async () => {
    const driver = new CountingDriver();
    const { engine, list } = await openList(driver, "coalesced");
    const before = driver.writes;
    for (let i = 0; i < 200; i++) await list.insert({ id: `s${i}`, title: `${i}` });
    await Promise.all(Array.from({ length: 200 }, (_, i) => list.insert({ id: `b${i}`, title: `${i}` })));
    await list.close();
    assert.equal(storedIds(driver, "coalesced").length, 400);
    assert.ok(driver.writes - before <= 4, `snapshot writes: ${driver.writes - before}`);
    engine.destroy();
  });

  it("a failing snapshot write is not an unhandled rejection", async () => {
    const driver = new FailingDriver();
    const { engine, list } = await openList(driver, "failing");
    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      await assert.doesNotReject(list.insert({ id: "z", title: "z" }));
      await wait(10);
      firePage("pagehide");
      await assert.doesNotReject(list.close());
      await wait(10);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    assert.deepEqual(list.items().map((item) => item.title), ["z"]);
    assert.deepEqual(unhandled, []);
    engine.destroy();
  });
});
