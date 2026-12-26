/**
 * @dotmix/sync — Read-only follower tabs for a store shared across tabs
 *
 * Owner decision (2026-12-26): only the primary tab writes to a store that several tabs share.
 * This module elects the tab's role at boot (transport/primary-election.ts), refuses writes from a
 * follower with SyncReadOnlyTabError (code SYNC_TAB_READ_ONLY), exposes the read-only state for the
 * application, and reloads the store when a follower becomes primary so it never writes from a
 * stale engine. Zero external dependencies.
 */

import type { MultiTabCoordinator } from "../transport/multi-tab.js";
import {
  createReadOnlyTabError,
  electSharedStorePrimary,
  type PrimaryElection,
  type PrimaryElectionOptions,
} from "../transport/primary-election.js";

export interface TabAccess {
  /** True while another tab is primary for the shared store. */
  isReadOnly(): boolean;
  /** Notifies when isReadOnly() may have changed. */
  onChange(listener: () => void): () => void;
  /** Resolves when this tab may write; rejects with SyncReadOnlyTabError otherwise. */
  assertWritable(): Promise<void>;
  dispose(): void;
}

export interface TabAccessOptions extends PrimaryElectionOptions {
  readonly collectionId: string;
  readonly coordinator: MultiTabCoordinator;
  /** Elect with an exclusive lock (a coordinator this collection owns) or use the coordinator as it is. */
  readonly elect: boolean;
  /** Reloads the engine from the shared store. */
  readonly reloadFromStore: () => Promise<void>;
}

export async function createTabAccess(options: TabAccessOptions): Promise<TabAccess> {
  const { coordinator } = options;
  let election: PrimaryElection | undefined;
  if (options.elect) {
    election = await electSharedStorePrimary(coordinator, options);
  } else {
    coordinator.acquirePrimaryLease();
    coordinator.startFollowerMonitoring();
  }

  // Registered after the election, so only a later promotion reloads (boot just loaded the store).
  let promotionReload: Promise<void> = Promise.resolve();
  const listeners = new Set<() => void>();
  const stopRoleWatch = coordinator.onRoleChange((role) => {
    if (role === "primary") promotionReload = options.reloadFromStore().catch(() => undefined);
    for (const listener of listeners) listener();
  });

  return {
    isReadOnly: () => !coordinator.isPrimary(),
    onChange: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    assertWritable: async () => {
      await promotionReload;
      if (!coordinator.assertActivePrimary().ok) throw createReadOnlyTabError(options.collectionId);
    },
    dispose: () => {
      stopRoleWatch();
      listeners.clear();
      election?.dispose();
    },
  };
}
