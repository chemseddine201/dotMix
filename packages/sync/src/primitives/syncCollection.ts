/**
 * @dotmix/sync — Local-First Reactive Collection Primitive (Replicable Array CRDT)
 */

import { signal } from "@dotmix/runtime/core";
import type {
  CollectionDeletePayload,
  CollectionInsertPayload,
  CollectionMovePayload,
  CollectionUpdatePayload,
  Mutation,
  MutationId,
  SyncCollection,
  SyncCollectionOptions,
  SyncDriver,
  SyncStatus,
} from "../types.js";
import { formatMutationId } from "../crdt/clock.js";
import { type ArrayEntry, ReplicableArray } from "../crdt/array.js";
import { getDefaultSyncEngine, SyncEngine } from "../engine/engine.js";
import { IndexedDbDriver } from "../storage/indexeddb.js";
import { OpfsDriver } from "../storage/opfs.js";
import { createReplicatedCollectionAdapter } from "../adapter/collection-adapter.js";
import { warnImplicitLegacyOpfs } from "../storage/opfs-notice.js";

function resolveDriver(
  driverOpt: SyncDriver | "memory" | "indexeddb" | "opfs" | undefined,
  engine: SyncEngine
): SyncDriver {
  if (typeof driverOpt === "object" && driverOpt !== null) {
    return driverOpt;
  }
  if (driverOpt === "opfs") return new OpfsDriver();
  if (driverOpt === "indexeddb") return new IndexedDbDriver();
  return engine.driver;
}

/**
 * Snapshot saves pending on a timer, per driver and key. Persisting the whole snapshot on every
 * mutation made a burst of inserts quadratic (each save clones/serializes every entry), so saves
 * coalesce into one per macrotask. A pending save is flushed before another collection reads the
 * same driver and key, and on close, so no reader observes a stale snapshot through this module.
 */
const pendingSnapshotFlushes = new WeakMap<SyncDriver, Map<string, () => unknown>>();

/**
 * Every pending save, so none is lost when the page is hidden or closed (pagehide, visibilitychange
 * to hidden) or the Node process is about to exit (beforeExit): the timer is unref'd and would not
 * keep the process alive, and a page may never run it. A flush starts its driver write
 * synchronously, inside the handler.
 */
const pendingSnapshotSaves = new Set<() => unknown>();
let lifecycleHooked = false;

function flushAllPendingSnapshots(): void {
  for (const flush of Array.from(pendingSnapshotSaves)) flush();
}

function hookLifecycleFlush(): void {
  if (lifecycleHooked) return;
  lifecycleHooked = true;
  const host = globalThis as {
    addEventListener?: (type: string, listener: () => void) => void;
    document?: { readonly visibilityState?: string };
    process?: { on?: (event: string, listener: () => void) => unknown };
  };
  if (typeof host.addEventListener === "function") {
    host.addEventListener("pagehide", flushAllPendingSnapshots);
    host.addEventListener("visibilitychange", () => {
      if (host.document?.visibilityState === "hidden") flushAllPendingSnapshots();
    });
  }
  if (typeof host.process?.on === "function") host.process.on("beforeExit", flushAllPendingSnapshots);
}

function flushPendingSnapshot(driver: SyncDriver, key: string): void {
  pendingSnapshotFlushes.get(driver)?.get(key)?.();
}

function resolveItemId<T>(item: T, idField?: keyof T | ((item: T) => string)): string {
  if (typeof idField === "function") {
    return idField(item);
  }
  if (typeof idField === "string" && item && typeof item === "object") {
    return String((item as Record<string, unknown>)[idField as string]);
  }
  const candidateRecord = item as { id?: unknown; key?: unknown };
  if (candidateRecord?.id !== undefined) return String(candidateRecord.id);
  if (candidateRecord?.key !== undefined) return String(candidateRecord.key);
  return String(item);
}

export function syncCollection<T>(
  keyOrOptions: string | SyncCollectionOptions<T>,
  opts?: SyncCollectionOptions<T>
): SyncCollection<T> {
  const options: SyncCollectionOptions<T> =
    typeof keyOrOptions === "string"
      ? { ...opts, key: keyOrOptions }
      : keyOrOptions;

  const key = options.key ?? "default_collection";
  const engine = (options.syncEngine as SyncEngine) || getDefaultSyncEngine();

  let selectedEngine = options.engine === "d137" ? "replicated" : options.engine;
  if (!selectedEngine) {
    selectedEngine = options.driver === "opfs" ? "legacy" : "replicated";
    if (options.driver === "opfs") warnImplicitLegacyOpfs("syncCollection", key);
  }
  if (selectedEngine === "replicated") {
    return engine.getOrCreateCollection(key, () => createReplicatedCollectionAdapter<T>(options));
  }

  return engine.getOrCreateCollection(key, () => {
    const driver = resolveDriver(options.driver, engine);
    flushPendingSnapshot(driver, key);
    const crdtArray = new ReplicableArray<T>();

    const itemsSig = signal<T[]>([]);
    const pendingCountSig = signal<number>(0);
    const statusSig = signal<SyncStatus>(engine.isOnline() ? "synced" : "offline");

    // Rollback state: per pending local mutation, the touched entry as it was before. Undoing it
    // restores only the registers that mutation still owns, so concurrent remote mutations stay.
    interface PendingUndo {
      readonly entryId: string;
      readonly before: ArrayEntry<T>;
      readonly operationId: MutationId;
    }
    const rollbackHistory = new Map<string, PendingUndo>();
    const recordUndo = (idStr: string, entryId: string, operationId: MutationId): void => {
      rollbackHistory.set(idStr, { entryId, before: crdtArray.captureUndo(entryId), operationId });
      pendingCountSig.set(rollbackHistory.size);
    };
    const undo = (idStr: string): boolean => {
      const pending = rollbackHistory.get(idStr);
      if (!pending) return false;
      crdtArray.undo(pending.entryId, pending.before, pending.operationId);
      rollbackHistory.delete(idStr);
      pendingCountSig.set(rollbackHistory.size);
      return true;
    };

    function updateItems(): void {
      itemsSig.set(crdtArray.toArray());
    }

    let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
    // Writes for this key never overlap, so an older snapshot cannot land after a newer one; with no
    // write in flight a flush calls the driver at once. The legacy engine reports no persistence
    // errors: a failed write is dropped, never rethrown or left unhandled.
    let snapshotWritesInFlight = 0;
    let lastSnapshotWrite: Promise<void> = Promise.resolve();
    function writeSnapshot(snapshot: ArrayEntry<T>[]): Promise<void> {
      snapshotWritesInFlight += 1;
      let write: Promise<unknown>;
      try {
        write = Promise.resolve(driver.setItem(key, snapshot));
      } catch (error) {
        write = Promise.reject(error);
      }
      return write.then(
        () => { snapshotWritesInFlight -= 1; },
        () => { snapshotWritesInFlight -= 1; }
      );
    }
    function flushSnapshot(): Promise<void> {
      if (snapshotTimer === null) return lastSnapshotWrite;
      clearTimeout(snapshotTimer);
      snapshotTimer = null;
      pendingSnapshotSaves.delete(flushSnapshot);
      const byKey = pendingSnapshotFlushes.get(driver);
      if (byKey?.get(key) === flushSnapshot) byKey.delete(key);
      const snapshot = crdtArray.toJSON();
      lastSnapshotWrite =
        snapshotWritesInFlight === 0 ? writeSnapshot(snapshot) : lastSnapshotWrite.then(() => writeSnapshot(snapshot));
      return lastSnapshotWrite;
    }
    function saveSnapshot(): void {
      if (snapshotTimer !== null) return;
      snapshotTimer = setTimeout(flushSnapshot, 0);
      (snapshotTimer as { unref?: () => void }).unref?.();
      hookLifecycleFlush();
      pendingSnapshotSaves.add(flushSnapshot);
      let byKey = pendingSnapshotFlushes.get(driver);
      if (!byKey) {
        byKey = new Map();
        pendingSnapshotFlushes.set(driver, byKey);
      }
      byKey.set(key, flushSnapshot);
    }

    function restoreAndWitness(saved: ArrayEntry<T>[]): void {
      for (const entry of saved) {
        if (entry.mutationId && typeof entry.mutationId.timestamp === "number") {
          engine.clock.witness(entry.mutationId.timestamp);
        }
      }
      crdtArray.restoreSnapshot(saved);
      updateItems();
    }

    // 1. Check synchronous snapshot cache / storage first so route changes preserve state in 0ms
    const syncSaved = driver.getItemSync?.<ArrayEntry<T>[]>(key) ?? null;
    let initialSeeded = false;
    if (Array.isArray(syncSaved)) {
      restoreAndWitness(syncSaved);
    } else if (options.initialItems && options.initialItems.length > 0) {
      // Pre-seed initial items in-memory for immediate UI rendering. They are defaults, not
      // writes (unwritten id), so a stored or peer write for the same item always wins.
      for (const it of options.initialItems) {
        const id = resolveItemId(it, options.idField);
        crdtArray.seedInitial(id, it);
      }
      updateItems();
      initialSeeded = true;
    }

    // Register with SyncEngine
    engine.registerStore(key, {
      applyRemoteMutation(remoteMut: Mutation<unknown>) {
        if (remoteMut.op === "insert") {
          const payload = remoteMut.payload as CollectionInsertPayload<T>;
          crdtArray.insertWithKey(payload.id, payload.value, payload.indexKey, remoteMut.id);
        } else if (remoteMut.op === "update") {
          const payload = remoteMut.payload as CollectionUpdatePayload<T>;
          crdtArray.update(payload.id, payload.partial, remoteMut.id);
        } else if (remoteMut.op === "delete") {
          const payload = remoteMut.payload as CollectionDeletePayload;
          crdtArray.delete(payload.id, remoteMut.id);
        } else if (remoteMut.op === "move") {
          const payload = remoteMut.payload as CollectionMovePayload;
          if (typeof payload.indexKey === "string") crdtArray.moveWithKey(payload.id, payload.indexKey, remoteMut.id);
          else crdtArray.move(payload.id, payload.targetIndex, remoteMut.id);
        }
        updateItems();
        saveSnapshot();
      },
      rollbackMutation(mutationIdStr: string) {
        if (undo(mutationIdStr)) {
          updateItems();
          saveSnapshot();
        }
      },
      commitMutation(mutationIdStr: string) {
        if (rollbackHistory.has(mutationIdStr)) {
          rollbackHistory.delete(mutationIdStr);
          pendingCountSig.set(rollbackHistory.size);
          if (rollbackHistory.size === 0 && engine.isOnline()) {
            statusSig.set("synced");
          }
        }
      },
      compact(ackWatermarkClock: number): number {
        const purged = crdtArray.compact(ackWatermarkClock);
        updateItems();
        saveSnapshot();
        return purged;
      },
      registerPeer(peerId: string, watermark?: number): void {
        crdtArray.registerPeer(peerId, watermark);
      },
      witnessPeer(peerId: string, timestamp: number): void {
        crdtArray.witnessPeer(peerId, timestamp);
      },
    });

    // Attempt async hydration from driver on init; `ready` resolves when it has finished
    const hydrationFinished = (async (): Promise<void> => {
      try {
        await driver.init();
        const saved = await driver.getItem<ArrayEntry<T>[]>(key);
        if (Array.isArray(saved) && saved.length > 0) {
          restoreAndWitness(saved);
        } else if (initialSeeded && crdtArray.length > 0) {
          saveSnapshot();
        }
      } catch {
        // Ignore hydration errors
      }
    })();

    async function deleteEntry(id: string): Promise<Mutation<string>> {
      const mutId: MutationId = engine.clock.tick();
      const idStr = formatMutationId(mutId);

      recordUndo(idStr, id, mutId);

      crdtArray.delete(id, mutId);
      updateItems();
      saveSnapshot();

      const payload: CollectionDeletePayload = { id };
      const mutation: Mutation<string> = {
        id: mutId,
        idStr,
        storeKey: key,
        op: "delete",
        payload,
        state: "pending",
        createdAt: Date.now(),
      };

      await engine.enqueueMutation(mutation);
      return mutation;
    }

    return {
      items: () => itemsSig(),
      status: () => engine.status(),
      ready: hydrationFinished,
      // The legacy engine does not report persistence error codes.
      errorCode: () => undefined,
      isPending: () => pendingCountSig() > 0,
      pendingCount: () => pendingCountSig(),
      pendingMutations: () => engine.queue,
      engine,

      async insert(item: T, targetIndex?: number): Promise<Mutation<T>> {
        const id = resolveItemId(item, options.idField);
        const mutId: MutationId = engine.clock.tick();
        const idStr = formatMutationId(mutId);

        recordUndo(idStr, id, mutId);

        // Immediate optimistic update
        const entry = crdtArray.insert(id, item, mutId, targetIndex);
        updateItems();
        saveSnapshot();

        const payload: CollectionInsertPayload<T> = {
          id,
          value: item,
          indexKey: entry.indexKey,
          targetIndex,
        };
        const mutation: Mutation<T> = {
          id: mutId,
          idStr,
          storeKey: key,
          op: "insert",
          payload,
          state: "pending",
          createdAt: Date.now(),
        };

        await engine.enqueueMutation(mutation);
        if (engine.isOnline() && rollbackHistory.size === 0) {
          statusSig.set("synced");
        }
        return mutation;
      },

      async update(id: string, partial: Partial<T>): Promise<Mutation<Partial<T>>> {
        const mutId: MutationId = engine.clock.tick();
        const idStr = formatMutationId(mutId);

        recordUndo(idStr, id, mutId);

        crdtArray.update(id, partial, mutId);
        updateItems();
        saveSnapshot();

        const payload: CollectionUpdatePayload<T> = { id, partial };
        const mutation: Mutation<Partial<T>> = {
          id: mutId,
          idStr,
          storeKey: key,
          op: "update",
          payload,
          state: "pending",
          createdAt: Date.now(),
        };

        await engine.enqueueMutation(mutation);
        return mutation;
      },

      delete: deleteEntry,

      async reorder(fromIndex: number, toIndex: number): Promise<Mutation<unknown>> {
        const sorted = crdtArray.getSortedEntries();
        const target = sorted[fromIndex];
        if (!target) {
          throw new Error(`[syncCollection] Invalid fromIndex ${fromIndex}`);
        }

        const mutId: MutationId = engine.clock.tick();
        const idStr = formatMutationId(mutId);

        recordUndo(idStr, target.id, mutId);

        crdtArray.move(target.id, toIndex, mutId);
        updateItems();
        saveSnapshot();

        // The key travels with the move so every replica places the item at the same position.
        const indexKey = crdtArray.getEntry(target.id)?.indexKey;
        const payload: CollectionMovePayload = { id: target.id, targetIndex: toIndex, indexKey };
        const mutation: Mutation<unknown> = {
          id: mutId,
          idStr,
          storeKey: key,
          op: "move",
          payload,
          state: "pending",
          createdAt: Date.now(),
        };

        await engine.enqueueMutation(mutation);
        return mutation;
      },

      rollback(mutationIdStr?: string): void {
        if (mutationIdStr) {
          undo(mutationIdStr);
        } else if (rollbackHistory.size > 0) {
          undo(Array.from(rollbackHistory.keys()).pop()!);
        }
        updateItems();
        saveSnapshot();
      },

      /** Deletes every visible item, as replicated deletes (an item inserted concurrently stays). */
      async clear(): Promise<void> {
        for (const entry of crdtArray.getSortedEntries()) {
          await deleteEntry(entry.id);
        }
      },

      compact(ackWatermarkClock?: number): number {
        const clock = ackWatermarkClock ?? engine.clock.currentTime;
        const purged = crdtArray.compact(clock);
        updateItems();
        saveSnapshot();
        return purged;
      },

      async close(): Promise<void> {
        await flushSnapshot();
        await driver.close?.();
      },
    };
  });
}
