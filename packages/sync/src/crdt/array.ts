/**
 * @dotmix/sync — Replicable Array CRDT with Fractional Indexing (legacy v1 engine)
 *
 * Each entry keeps separate registers for existence, position and value (per field for object
 * values); see crdt/array-registers.ts. Entries are ordered by index key with a deterministic
 * tie-break; see crdt/array-order.ts. Snapshots stored by earlier versions load unchanged and keep
 * their order and values.
 */

import type { MutationId } from "../types.js";
import { compositeKey, keyBetweenEntries } from "./array-order.js";
import { UNWRITTEN_MUTATION_ID } from "./unwritten-id.js";
import {
  applyExistence,
  applyFullValue,
  applyPartialValue,
  applyPosition,
  createPlaceholderEntry,
  mergeEntry,
  normalizeEntry,
  snapshotEntry,
  undoOperation,
  type RegisterEntry,
} from "./array-registers.js";

export interface ArrayEntry<T> extends RegisterEntry<T> {
  id: string;
  indexKey: string;
  value: T;
  deleted: boolean;
  mutationId: MutationId;
}

export interface ArraySnapshotState<T> {
  entries: ArrayEntry<T>[];
  compactionHorizon?: number;
  purgedTombstoneIds?: string[];
  peerWatermarks?: Record<string, number>;
}

export class ReplicableArray<T> {
  private entries: Map<string, ArrayEntry<T>> = new Map();
  private peerWatermarks: Map<string, number> = new Map();
  private compactionHorizon = 0;
  private purgedTombstoneIds: Set<string> = new Set();

  constructor(initialEntries?: ArrayEntry<T>[] | ArraySnapshotState<T>) {
    if (initialEntries) {
      this.restoreSnapshot(initialEntries);
    }
  }

  registerPeer(peerId: string, watermark = 0): void {
    this.peerWatermarks.set(peerId, watermark);
  }

  unregisterPeer(peerId: string): void {
    this.peerWatermarks.delete(peerId);
  }

  witnessPeer(peerId: string, timestamp: number): void {
    const current = this.peerWatermarks.get(peerId) ?? 0;
    if (timestamp > current) {
      this.peerWatermarks.set(peerId, timestamp);
    }
  }

  getPeerWatermark(peerId: string): number | undefined {
    return this.peerWatermarks.get(peerId);
  }

  getStabilityHorizon(): number {
    if (this.peerWatermarks.size === 0) {
      return 0;
    }
    let min = Infinity;
    for (const wm of this.peerWatermarks.values()) {
      if (wm < min) min = wm;
    }
    return min === Infinity ? 0 : min;
  }

  getCompactionHorizon(): number {
    return this.compactionHorizon;
  }

  getPurgedTombstoneIds(): string[] {
    return Array.from(this.purgedTombstoneIds);
  }

  getMaxKeyLength(): number {
    let max = 0;
    for (const e of this.entries.values()) {
      if (e.indexKey.length > max) max = e.indexKey.length;
    }
    return max;
  }

  get length(): number {
    let count = 0;
    for (const e of this.entries.values()) {
      if (!e.deleted) count++;
    }
    return count;
  }

  get(id: string): T | null {
    const entry = this.entries.get(id);
    return entry && !entry.deleted ? entry.value : null;
  }

  getEntry(id: string): ArrayEntry<T> | null {
    return this.entries.get(id) ?? null;
  }

  getSortedEntries(): ArrayEntry<T>[] {
    // Decorate-sort-undecorate: each composite key is built once per entry, not once per
    // comparison (rebuilding it in the comparator made burst inserts quadratic-plus).
    const decorated: { entry: ArrayEntry<T>; key: string }[] = [];
    for (const entry of this.entries.values()) {
      if (!entry.deleted) decorated.push({ entry, key: compositeKey(entry) });
    }
    decorated.sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
    return decorated.map((d) => d.entry);
  }

  /** The visible entry at one end of the order (excluding `excludeId`), in one scan. */
  private endEntry(excludeId: string, last: boolean): { entry: ArrayEntry<T> | null; count: number } {
    let best: ArrayEntry<T> | null = null;
    let bestKey = "";
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.deleted || entry.id === excludeId) continue;
      count += 1;
      const key = compositeKey(entry);
      if (best === null || (last ? key > bestKey : key < bestKey)) {
        best = entry;
        bestKey = key;
      }
    }
    return { entry: best, count };
  }

  toArray(): T[] {
    return this.getSortedEntries().map((e) => e.value);
  }

  insert(
    id: string,
    value: T,
    mutationId: MutationId,
    targetIndex?: number
  ): ArrayEntry<T> {
    let previous: ArrayEntry<T> | null = null;
    let next: ArrayEntry<T> | null = null;

    if (targetIndex === undefined) {
      previous = this.endEntry(id, true).entry;
    } else if (targetIndex <= 0) {
      next = this.endEntry(id, false).entry;
    } else {
      const end = this.endEntry(id, true);
      if (targetIndex >= end.count) {
        previous = end.entry;
      } else {
        const sorted = this.getSortedEntries().filter((e) => e.id !== id);
        previous = sorted[targetIndex - 1]!;
        next = sorted[targetIndex]!;
      }
    }

    return this.insertWithKey(id, value, keyBetweenEntries(previous, next, mutationId), mutationId);
  }

  /**
   * Seeds an initial item as a default, not a write: every register carries the unwritten id, so
   * any real write (a peer's, or one stored before a restart) wins over it — the same treatment
   * syncSignal gives its initial value. Seeding an id that already exists changes nothing.
   */
  seedInitial(id: string, value: T): ArrayEntry<T> {
    const existing = this.entries.get(id);
    if (existing) return existing;
    const previous = this.endEntry(id, true).entry;
    const entry: ArrayEntry<T> = {
      id,
      indexKey: keyBetweenEntries(previous, null, UNWRITTEN_MUTATION_ID),
      value: value && typeof value === "object" && !Array.isArray(value) ? ({ ...value } as T) : value,
      deleted: false,
      mutationId: UNWRITTEN_MUTATION_ID,
      existenceId: UNWRITTEN_MUTATION_ID,
      positionId: UNWRITTEN_MUTATION_ID,
      valueId: UNWRITTEN_MUTATION_ID,
      fieldIds: {},
    };
    this.entries.set(id, entry);
    return entry;
  }

  insertWithKey(
    id: string,
    value: T,
    indexKey: string,
    mutationId: MutationId
  ): ArrayEntry<T> {
    const entry = this.entryFor(id);
    applyExistence(entry, true, mutationId);
    applyPosition(entry, indexKey, mutationId);
    applyFullValue(entry, value, mutationId);
    return entry;
  }

  /** The entry for `id`, created as an invisible placeholder if this replica has not seen it. */
  private entryFor(id: string): ArrayEntry<T> {
    const existing = this.entries.get(id);
    if (existing) return normalizeEntry(existing) as ArrayEntry<T>;
    const placeholder = createPlaceholderEntry<T>(id) as ArrayEntry<T>;
    this.entries.set(id, placeholder);
    return placeholder;
  }

  restoreSnapshot(snapshot: ArrayEntry<T>[] | ArraySnapshotState<T>): void {
    this.entries.clear();
    if (Array.isArray(snapshot)) {
      for (const e of snapshot) {
        this.entries.set(e.id, { ...e });
      }
      const snapObj = snapshot as unknown as { compactionHorizon?: number; purgedTombstoneIds?: string[] };
      if (typeof snapObj.compactionHorizon === "number") {
        this.compactionHorizon = Math.max(this.compactionHorizon, snapObj.compactionHorizon);
      }
      if (Array.isArray(snapObj.purgedTombstoneIds)) {
        for (const id of snapObj.purgedTombstoneIds) {
          this.purgedTombstoneIds.add(id);
        }
      }
    } else if (snapshot && typeof snapshot === "object") {
      const entries = snapshot.entries || [];
      for (const e of entries) {
        this.entries.set(e.id, { ...e });
      }
      if (typeof snapshot.compactionHorizon === "number") {
        this.compactionHorizon = Math.max(this.compactionHorizon, snapshot.compactionHorizon);
      }
      if (Array.isArray(snapshot.purgedTombstoneIds)) {
        for (const id of snapshot.purgedTombstoneIds) {
          this.purgedTombstoneIds.add(id);
        }
      }
      if (snapshot.peerWatermarks && typeof snapshot.peerWatermarks === "object") {
        for (const [peer, wm] of Object.entries(snapshot.peerWatermarks)) {
          this.peerWatermarks.set(peer, wm);
        }
      }
    }
  }

  /**
   * Writes the given fields. An update for an entry not seen yet is kept (invisible) until its
   * insert arrives; an update never brings a deleted entry back.
   */
  update(id: string, partial: Partial<T>, mutationId: MutationId): boolean {
    return applyPartialValue(this.entryFor(id), partial, mutationId);
  }

  /** Marks the entry deleted unless a newer insert decided its existence; tombstones unseen ids. */
  delete(id: string, mutationId: MutationId): boolean {
    return applyExistence(this.entryFor(id), false, mutationId);
  }

  /** Moves a visible entry to `targetIndex` of the list without it; replicate the resulting key. */
  move(id: string, targetIndex: number, mutationId: MutationId): boolean {
    const entry = this.entries.get(id);
    if (!entry || entry.deleted) {
      return false;
    }

    // Exclude current entry when finding neighbors
    let previous: ArrayEntry<T> | null = null;
    let next: ArrayEntry<T> | null = null;

    if (targetIndex <= 0) {
      next = this.endEntry(id, false).entry;
    } else {
      const end = this.endEntry(id, true);
      if (targetIndex >= end.count) {
        previous = end.entry;
      } else {
        const sorted = this.getSortedEntries().filter((e) => e.id !== id);
        previous = sorted[targetIndex - 1]!;
        next = sorted[targetIndex]!;
      }
    }

    return this.moveWithKey(id, keyBetweenEntries(previous, next, mutationId), mutationId);
  }

  /** Applies a move by the index key the moving replica chose (the same on every replica). */
  moveWithKey(id: string, indexKey: string, mutationId: MutationId): boolean {
    return applyPosition(this.entryFor(id), indexKey, mutationId);
  }

  /** A copy of one entry's registers, taken before a local operation so it can be undone. */
  captureUndo(id: string): ArrayEntry<T> {
    return snapshotEntry<T>(this.entries.get(id), id) as ArrayEntry<T>;
  }

  /**
   * Undoes one local operation on one entry, keeping whatever other operations (for example
   * concurrent remote ones) wrote to that entry or to any other entry since.
   */
  undo(id: string, before: ArrayEntry<T>, operationId: MutationId): boolean {
    const entry = this.entries.get(id);
    return entry ? undoOperation(normalizeEntry(entry), before, operationId) : false;
  }

  merge(remoteEntries: ArrayEntry<T>[]): { merged: number; rejectedStale: number } {
    let merged = 0;
    let rejectedStale = 0;

    for (const remote of remoteEntries) {
      const local = this.entries.get(remote.id);
      if (!local) {
        //: Stale-peer tombstone resurrection fencing
        // If the entry is not marked deleted, but its ID was previously purged on this node,
        // or its mutation timestamp is at or before our compaction horizon:
        if (
          !remote.deleted &&
          (this.purgedTombstoneIds.has(remote.id) ||
            (this.compactionHorizon > 0 && remote.mutationId.timestamp <= this.compactionHorizon))
        ) {
          rejectedStale++;
          continue; // Fence stale resurrection attempt!
        }

        this.entries.set(remote.id, { ...remote });
        merged++;
      } else if (mergeEntry(normalizeEntry(local), remote)) {
        merged++;
      }
    }

    return { merged, rejectedStale };
  }

  compact(ackWatermarkClock?: number): number {
    const stabilityHorizon = this.getStabilityHorizon();
    let effectiveWatermark = ackWatermarkClock ?? stabilityHorizon;

    // If active peers are registered, compaction cannot exceed the stability horizon of the mesh
    if (this.peerWatermarks.size > 0) {
      effectiveWatermark = Math.min(effectiveWatermark, stabilityHorizon);
      if (effectiveWatermark <= 0) {
        return 0; // At least one peer has not acknowledged past 0; cannot purge safely
      }
    }

    let purged = 0;
    for (const [id, entry] of this.entries.entries()) {
      if (entry.deleted && entry.mutationId.timestamp <= effectiveWatermark) {
        this.entries.delete(id);
        this.purgedTombstoneIds.add(id);
        purged++;
      }
    }

    if (purged > 0 || (effectiveWatermark > this.compactionHorizon && this.peerWatermarks.size > 0)) {
      this.compactionHorizon = Math.max(this.compactionHorizon, effectiveWatermark);
    }

    return purged;
  }

  toJSON(): ArrayEntry<T>[] {
    const list = Array.from(this.entries.values());
    Object.defineProperty(list, "compactionHorizon", {
      value: this.compactionHorizon,
      enumerable: false,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(list, "purgedTombstoneIds", {
      value: Array.from(this.purgedTombstoneIds),
      enumerable: false,
      writable: true,
      configurable: true,
    });
    return list;
  }

  toSnapshotState(): ArraySnapshotState<T> {
    const peerWatermarks: Record<string, number> = {};
    for (const [p, wm] of this.peerWatermarks.entries()) {
      peerWatermarks[p] = wm;
    }
    return {
      entries: Array.from(this.entries.values()),
      compactionHorizon: this.compactionHorizon,
      purgedTombstoneIds: Array.from(this.purgedTombstoneIds),
      peerWatermarks,
    };
  }

  static fromJSON<T>(json: ArrayEntry<T>[] | ArraySnapshotState<T>): ReplicableArray<T> {
    return new ReplicableArray<T>(json);
  }
}
