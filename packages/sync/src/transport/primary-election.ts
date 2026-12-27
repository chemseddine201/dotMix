/**
 * @dotmix/sync — Primary election for tabs that share one store
 *
 * Tabs that share an IndexedDB store load the same replica identity, so two writers would allocate
 * the same causal dots and overwrite each other's operations in the store. Only the primary tab
 * writes; every other tab is read-only and its writes are refused with SYNC_TAB_READ_ONLY.
 *
 * Where the Web Locks API exists (navigator.locks, every current browser) the primary is the tab
 * that holds an exclusive lock named after the collection, so two tabs can never both be primary.
 * The others queue for the lock and take over when the primary closes. Without Web Locks the
 * heartbeat lease decides: a new tab first asks for a primary and waits a settle period before
 * taking the lease, then waits again so that two tabs that booted together hear each other and
 * resolve the tie (smaller tab identifier wins) before either can write. Messages slower than the
 * settle period can still leave a short window with two primaries in that fallback.
 * Zero external dependencies.
 */

import type { MultiTabCoordinator } from "./multi-tab.js";

/** The part of the Web Locks API used here. */
export interface TabLockManager {
  request(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => unknown
  ): Promise<unknown>;
}

export const SYNC_TAB_READ_ONLY = "SYNC_TAB_READ_ONLY" as const;

export interface SyncReadOnlyTabError extends Error {
  readonly name: "SyncReadOnlyTabError";
  readonly code: typeof SYNC_TAB_READ_ONLY;
  readonly collectionId: string;
}

export function createReadOnlyTabError(collectionId: string): SyncReadOnlyTabError {
  const error = new Error(
    `[sync] This tab is read-only for "${collectionId}": another tab writes to the shared store. ` +
      "Write from that tab, or close it and this tab takes over."
  );
  return Object.assign(error, { name: "SyncReadOnlyTabError" as const, code: SYNC_TAB_READ_ONLY, collectionId });
}

export function defaultTabLockManager(): TabLockManager | undefined {
  const locks = (globalThis as { navigator?: { locks?: unknown } }).navigator?.locks;
  return locks && typeof (locks as TabLockManager).request === "function" ? (locks as TabLockManager) : undefined;
}

export interface PrimaryElectionOptions {
  /** Defaults to navigator.locks; null forces the heartbeat fallback. */
  readonly lockManager?: TabLockManager | null | undefined;
  /** Heartbeat fallback only: how long to wait for other tabs to answer (default 50 ms). */
  readonly settleMilliseconds?: number | undefined;
}

export interface PrimaryElection {
  readonly mode: "lock" | "heartbeat";
  /** Releases the lock (lock mode) or stops listening for a released lease. */
  dispose(): void;
}

const sleep = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Elects this tab primary or follower; resolves once the role is settled. */
export async function electSharedStorePrimary(
  coordinator: MultiTabCoordinator,
  options: PrimaryElectionOptions = {}
): Promise<PrimaryElection> {
  const lockManager = options.lockManager === undefined ? defaultTabLockManager() : options.lockManager ?? undefined;
  if (lockManager) return electWithLock(coordinator, lockManager);

  const settle = options.settleMilliseconds ?? 50;
  coordinator.queryPrimary();
  await sleep(settle);
  coordinator.acquirePrimaryLease();
  await sleep(settle);
  coordinator.startFollowerMonitoring();
  const stopListening = coordinator.onLeaseReleased(() => {
    if (!coordinator.isPrimary()) coordinator.acquirePrimaryLease();
  });
  return { mode: "heartbeat", dispose: stopListening };
}

async function electWithLock(coordinator: MultiTabCoordinator, lockManager: TabLockManager): Promise<PrimaryElection> {
  const lockName = `dotmix-sync-primary:${coordinator.collectionId}`;
  let releaseLock!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  const cancelWaiting = new AbortController();
  let disposed = false;
  const hold = (): Promise<void> => {
    coordinator.assumePrimary();
    return held;
  };

  const tookLock = await new Promise<boolean>((decided) => {
    lockManager
      .request(lockName, { ifAvailable: true }, (lock) => {
        if (!lock) {
          decided(false);
          return undefined;
        }
        decided(true);
        return hold();
      })
      .catch(() => decided(false));
  });
  if (!tookLock) {
    // Queue for the lock; it is granted when the primary tab closes or releases it.
    lockManager
      .request(lockName, { signal: cancelWaiting.signal }, () => (disposed ? undefined : hold()))
      .catch(() => undefined);
  }
  return {
    mode: "lock",
    dispose: () => {
      disposed = true;
      cancelWaiting.abort();
      releaseLock();
    },
  };
}
