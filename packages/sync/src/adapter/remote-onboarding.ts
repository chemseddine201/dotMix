/**
 * @dotmix/sync — Server-coordinated onboarding for a replicated collection
 *
 * A replica boots in its own single-member epoch. To exchange operations with other replicas it
 * must be in the same epoch certificate: the founder installs the coordinator's certificate
 * (SEED_NEW_REMOTE_EPOCH) and every other replica joins from a cluster snapshot
 * (JOIN_EXISTING_REMOTE_CLUSTER). This runs the engine step, persists
 * the result, refreshes the visible items and sends the outbox (a join exports local state as
 * operations). How the application obtains the certificate or snapshot from its coordinator is
 * outside this package. Zero external dependencies.
 */

import type { SyncChannel } from "../types.js";
import type { ReplicationEngine } from "../protocol/engine.js";
import type { EpochMembershipCertificate, SnapshotRecord } from "../protocol/types.js";
import type { CoordinatorTrustAnchor } from "../protocol/coordinator-trust.js";
import type { StoreBackend } from "../storage/memory-backend.js";
import { persistEngineToStore } from "../bootstrap/boot-recovery.js";
import { sendWireEnvelope } from "../bootstrap/channel-wiring.js";
import { createWireEnvelope } from "../transport/envelope.js";
import { commitCheckpoint } from "../protocol/state/snapshots.js";

export type RemoteSyncMode = "SEED_NEW_REMOTE_EPOCH" | "JOIN_EXISTING_REMOTE_CLUSTER";

export interface RemoteSyncOutcome {
  readonly ok: boolean;
  readonly code?: string | undefined;
  readonly detail?: string | undefined;
  /** Operations sent from the outbox after the step. */
  readonly sentOperations: number;
  /**
   * The replica's active snapshot after the step. After a successful seed it carries the cluster
   * certificate, so it is the snapshot other replicas join from.
   */
  readonly snapshot?: SnapshotRecord | undefined;
}

export interface RemoteSyncOptions {
  /** The replica id the coordinator assigned (join only). */
  readonly assignedReplicaId?: string | undefined;
  /**
   * The coordinator this replica trusts, obtained out of band (for example shipped with the app):
   * replica id, key id and public key. Required to seed or resume unless the replica coordinates
   * itself; checked on join when given. It is pinned in the replica's meta once accepted.
   */
  readonly trustedCoordinator?: CoordinatorTrustAnchor | undefined;
}

export interface RemoteOnboardingTarget {
  readonly engine: ReplicationEngine;
  readonly store: StoreBackend | undefined;
  readonly channel: SyncChannel | undefined;
  readonly refreshItems: () => void;
}

export async function enableAdapterRemoteSync(
  target: RemoteOnboardingTarget,
  mode: RemoteSyncMode,
  certificateOrSnapshot?: EpochMembershipCertificate | SnapshotRecord,
  options: RemoteSyncOptions = {}
): Promise<RemoteSyncOutcome> {
  const { engine } = target;
  // Not wrapped in the allocation queue: a join replays local state through allocateLocalMutation,
  // which takes that queue itself.
  const outcome = await engine.enableRemoteSync(mode, certificateOrSnapshot, options.assignedReplicaId, options.trustedCoordinator);
  if (!outcome.ok) return { ...outcome, sentOperations: 0 };
  if (mode === "SEED_NEW_REMOTE_EPOCH" && engine.meta.lifecycleState === "ACTIVE") {
    // The seed staged its founding checkpoint under the replica's own certificate, then installed the
    // coordinator's; checkpoint again so the exported snapshot names the cluster certificate.
    commitCheckpoint(engine.meta, engine.entriesState, engine.snapshotsV2, engine.mutationJournal);
  }
  if (target.store) await persistEngineToStore(target.store, engine);
  target.refreshItems();
  let sentOperations = 0;
  if (target.channel) {
    for (const outboxRecord of engine.syncOutbox.values()) {
      const envelope = createWireEnvelope("op", engine.meta.collectionId, engine.meta.replicaId, outboxRecord.operation);
      await sendWireEnvelope(target.channel, engine.meta.replicaId, envelope);
      sentOperations += 1;
    }
  }
  return { ...outcome, sentOperations, snapshot: engine.snapshotsV2.get(engine.meta.activeSnapshotSeq) };
}
