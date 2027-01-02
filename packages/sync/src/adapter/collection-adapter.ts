/**
 * @dotmix/sync — Collection Adapter
 *
 * Implements the SyncCollection<T> facade backed by the protocol engine,
 * optimistic overlay reconciliation compensating rollback, and
 * microtask transaction coalescing.
 * Zero external dependencies.
 */

import { signal } from "@dotmix/runtime/core";
import type {
  Mutation,
  SyncChannel,
  SyncCollectionOptions,
  SyncStatus,
} from "../types.js";
import { getDefaultSyncEngine, type SyncEngine as SyncEngineType } from "../engine/engine.js";
import { generateKeyBetween } from "../crdt/fractional.js";
import type { ReplicationEngine } from "../protocol/engine.js";
import type { CausalDot, ReplicableOperation } from "../protocol/types.js";
import type { StoreBackend } from "../storage/memory-backend.js";
import { ProductionV1MigrationRunner } from "../migration/runner.js";
import type { MultiTabCoordinator } from "../transport/multi-tab.js";
import type {
  ReplicatedCollectionAdapter,
  MigrationRunner,
  OverlayHost,
  TransportHost,
} from "../contracts.js";
import { DefaultOverlayHost } from "../overlay/host.js";
import {
  buildMutationRecord, buildPendingIntent, createCompensatingAllocationInput,
  resolveItemIdentifier, type RecordedMutationHistoryEntry,
} from "./compensation.js";
import {
  computeCommittedItems, detectConflictedExternalIds, findAllLiveEntries,
  findWinningLiveEntry, populateInitialEntries, resolveNeighborPositions,
} from "./projection.js";
import { bindToSyncEngine } from "./sync-engine-binding.js";
import { DurableCommitQueue } from "./commit-queue.js";
import type { TabAccess } from "../bootstrap/tab-access.js";
import { createReadOnlyTabError } from "../transport/primary-election.js";
import { enableAdapterRemoteSync, type RemoteSyncMode, type RemoteSyncOptions, type RemoteSyncOutcome } from "./remote-onboarding.js";
import type { EpochMembershipCertificate, SnapshotRecord } from "../protocol/types.js";
import {
  createInitialTemporaryEngine, flushBatchOperations, flushBatchWithBackpressure, initializeAdapterStorage,
} from "../bootstrap/storage-init.js";

let hasWarnedCompactDeprecation = false;

export class ReplicatedCollectionAdapterImpl<T> implements ReplicatedCollectionAdapter<T> {
  public engineInstance: ReplicationEngine;
  public readonly overlayHost: OverlayHost<T>;
  public readonly migrationRunner: MigrationRunner = new ProductionV1MigrationRunner();
  public readonly transportHost?: TransportHost | undefined;
  public readonly options: SyncCollectionOptions<T>;
  public readonly ready: Promise<void>;
  private storeBackend?: StoreBackend | undefined;
  public isBackpressure: boolean = false;
  private multiTabCoordinator?: MultiTabCoordinator | undefined;
  private ownsMultiTabCoordinator = false;
  private activeSyncChannel?: SyncChannel | undefined;
  private detachChannel?: (() => void) | undefined;
  private tabAccess?: TabAccess | undefined;
  private readonly boundSyncEngine?: SyncEngineType | undefined;
  private readonly unregisterSyncStore?: (() => void) | undefined;
  private readonly mutationHistory = new Map<string, RecordedMutationHistoryEntry<T>>();
  private readonly allocatedBirthDots = new Map<string, CausalDot>();

  private statusSignal = signal<SyncStatus>("synced");
  private errorCodeSignal = signal<string | undefined>(undefined);
  private readOnlySignal = signal(false);
  private committedItemsSignal = signal<readonly T[]>([]);
  private sequenceCounter = 0;

  private readonly commitQueue: DurableCommitQueue;
  private batchedTransactionCounter = 0;

  public get transactionCount(): number { return this.batchedTransactionCounter; }
  public get engine(): unknown { return this.boundSyncEngine ?? getDefaultSyncEngine(); }

  constructor(options: SyncCollectionOptions<T>) {
    this.options = options;
    const collectionIdentifier = options.key ?? "default_collection";
    this.overlayHost = new DefaultOverlayHost<T>();

    // Initial temporary engine so items() is immediately callable synchronously
    this.engineInstance = createInitialTemporaryEngine(collectionIdentifier, options.syncEngine);

    const binding = bindToSyncEngine(options.syncEngine, collectionIdentifier, {
      getEngine: () => this.engineInstance,
      onTopologyError: (code) => { this.statusSignal.set("error"); this.errorCodeSignal.set(code); },
      onAccepted: () => {
        this.committedItemsSignal.set(computeCommittedItems(this.engineInstance.entriesState, this.options.idField));
        if (this.storeBackend) {
          void flushBatchOperations(this.engineInstance, this.storeBackend, this.activeSyncChannel, this.multiTabCoordinator, []);
        }
      },
      rollback: (mutationIdStr) => this.rollback(mutationIdStr),
      commit: (mutationIdStr) => this.overlayHost.removeIntent(mutationIdStr),
      compact: () => this.compact(),
    });
    this.boundSyncEngine = binding.boundSyncEngine;
    this.unregisterSyncStore = binding.unregister;

    if (options.initialItems && options.initialItems.length > 0) {
      populateInitialEntries(
        this.engineInstance.entriesState,
        options.initialItems,
        this.engineInstance.meta.replicaId,
        options.idField
      );
      this.committedItemsSignal.set(
        computeCommittedItems(this.engineInstance.entriesState, options.idField)
      );
    }

    this.ready = this.bootStorageContext();
    this.commitQueue = new DurableCommitQueue({
      whenReady: () => this.ready,
      assertWritable: () => this.tabAccess?.assertWritable(),
      onRefused: (item) => {
        if (!item.intentId) return;
        this.overlayHost.removeIntent(item.intentId);
        this.mutationHistory.delete(item.intentId);
      },
      countTransaction: () => { if (this.storeBackend) this.batchedTransactionCounter++; },
      flush: (newlyCommittedOps) => flushBatchWithBackpressure(
        this.engineInstance, this.storeBackend, this.activeSyncChannel, this.multiTabCoordinator, newlyCommittedOps,
        () => { this.isBackpressure = true; this.statusSignal.set("error"); this.errorCodeSignal.set("SYNC_STORAGE_QUOTA_EXCEEDED"); }
      ),
      onFlushed: (batch) => {
        // A successful durable flush ends the QuotaExceededError backpressure state.
        if (this.isBackpressure) { this.isBackpressure = false; this.statusSignal.set("synced"); this.errorCodeSignal.set(undefined); }
        this.committedItemsSignal.set(computeCommittedItems(this.engineInstance.entriesState, this.options.idField));
        for (const item of batch) if (item.intentId) this.overlayHost.removeIntent(item.intentId);
      },
    });
  }

  private async bootStorageContext(): Promise<void> {
    const storageContext = await initializeAdapterStorage<T>(
      this.options,
      (refreshedEngine: ReplicationEngine) => {
        this.engineInstance = refreshedEngine;
        this.committedItemsSignal.set(computeCommittedItems(this.engineInstance.entriesState, this.options.idField));
      },
      async () => {
        this.committedItemsSignal.set(computeCommittedItems(this.engineInstance.entriesState, this.options.idField));
      },
      (topologyError: string) => {
        this.statusSignal.set("error");
        this.errorCodeSignal.set(topologyError);
      }
    );

    this.storeBackend = storageContext.storeBackend;
    this.engineInstance = storageContext.engineInstance;
    this.multiTabCoordinator = storageContext.multiTabCoordinator;
    this.ownsMultiTabCoordinator = storageContext.ownsMultiTabCoordinator === true;
    this.activeSyncChannel = storageContext.activeSyncChannel;
    this.detachChannel = storageContext.detachChannel;
    const tabAccess = storageContext.tabAccess;
    if (tabAccess) {
      this.tabAccess = tabAccess;
      this.readOnlySignal.set(tabAccess.isReadOnly());
      tabAccess.onChange(() => this.readOnlySignal.set(tabAccess.isReadOnly()));
    }

    if (storageContext.initialErrorStatus) {
      this.statusSignal.set(storageContext.initialErrorStatus);
      if (storageContext.initialErrorCode) this.errorCodeSignal.set(storageContext.initialErrorCode);
    }

    this.committedItemsSignal.set(
      computeCommittedItems(this.engineInstance.entriesState, this.options.idField)
    );
  }

  private scheduleDurableCommit(actionTask: () => Promise<ReplicableOperation | undefined>, intentId?: string): Promise<void> {
    return this.commitQueue.schedule(actionTask, intentId);
  }

  public readonly items = (): T[] => this.overlayHost.getEffectiveItems(this.committedItemsSignal());
  public readonly status = (): SyncStatus => (this.boundSyncEngine && this.boundSyncEngine.isOnline() === false) ? "offline" : (this.isPending() ? "syncing" : this.statusSignal());
  public readonly errorCode = (): string | undefined => this.errorCodeSignal();
  /** True in a tab that shares its store with a primary tab: writes there reject with SYNC_TAB_READ_ONLY. */
  public readonly isReadOnly = (): boolean => this.readOnlySignal();
  public readonly isPending = (): boolean => this.pendingCount() > 0;
  public readonly pendingCount = (): number => this.overlayHost.pendingIntents().length;
  public readonly pendingMutations = (): Mutation<unknown>[] => this.overlayHost.pendingIntents().map((pendingIntent) => pendingIntent.associatedMutation);

  public conflictedIds(): string[] {
    return detectConflictedExternalIds(this.engineInstance.entriesState, this.engineInstance.quarantineJournal);
  }

  public compact(_ackWatermarkClock?: number): number {
    if (!hasWarnedCompactDeprecation) {
      hasWarnedCompactDeprecation = true;
      console.warn("@dotmix/sync: compact() is deprecated and no-op under the active sync engine. Storage compaction is managed automatically by certified checkpoints.");
    }
    return 0;
  }

  public async insert(itemToInsert: T, targetIndex?: number): Promise<Mutation<T>> {
    this.refuseIfReadOnly();
    const externalIdentifier = resolveItemIdentifier(itemToInsert, this.options.idField);
    const effectiveItems = this.items();
    const computedTargetIndex = targetIndex !== undefined
      ? Math.max(0, Math.min(targetIndex, effectiveItems.length))
      : effectiveItems.length;

    const { previousKey, nextKey, leftDot, rightDot } = resolveNeighborPositions(
      effectiveItems, computedTargetIndex, this.options.idField, this.engineInstance.entriesState, this.overlayHost
    );
    const computedIndexKey = generateKeyBetween(previousKey, nextKey);
    const mutationPayload = {
      ...(itemToInsert as Record<string, unknown>),
      value: itemToInsert,
      __indexKey: computedIndexKey,
    } as unknown as T;

    const mutationRecord = buildMutationRecord<T>(
      this.engineInstance.meta.replicaId, this.engineInstance.meta.collectionId, "insert", mutationPayload, ++this.sequenceCounter
    );

    this.mutationHistory.set(mutationRecord.idStr, {
      mutationRecord, targetExternalId: externalIdentifier, priorIndexKey: computedIndexKey, createdAt: mutationRecord.createdAt,
    });

    this.overlayHost.addIntent(
      buildPendingIntent<T>(this.engineInstance.meta.collectionId, "insert", externalIdentifier, mutationRecord, {
        indexKey: computedIndexKey, targetIndex: computedTargetIndex, fullFields: itemToInsert,
      })
    );

    await this.scheduleDurableCommit(async () => {
      const outcome = await this.engineInstance.allocateLocalMutation({
        kind: "insert",
        externalId: externalIdentifier,
        indexKey: computedIndexKey,
        leftNeighborIncarnation: leftDot,
        rightNeighborIncarnation: rightDot,
        initialFields: itemToInsert as Record<string, unknown>,
      });
      if (outcome.ok && outcome.op) {
        this.allocatedBirthDots.set(externalIdentifier, outcome.op.opDot);
        return outcome.op;
      }
      return undefined;
    }, mutationRecord.idStr);

    return mutationRecord;
  }

  public async update(itemIdentifier: string, partialUpdate: Partial<T>): Promise<Mutation<Partial<T>>> {
    this.refuseIfReadOnly();
    const winningEntry = findWinningLiveEntry(this.engineInstance.entriesState, itemIdentifier);
    const recordedPriorFields: Record<string, unknown> = {};

    if (winningEntry) {
      for (const fieldName of Object.keys(partialUpdate)) {
        const existingRegister = winningEntry.fields[fieldName];
        recordedPriorFields[fieldName] = existingRegister && existingRegister.present ? existingRegister.value : undefined;
      }
    }

    const mutationPayload = {
      id: itemIdentifier, changes: partialUpdate, value: partialUpdate, ...(partialUpdate as Record<string, unknown>),
    } as unknown as Partial<T>;

    const mutationRecord = buildMutationRecord<Partial<T>>(
      this.engineInstance.meta.replicaId, this.engineInstance.meta.collectionId, "update", mutationPayload, ++this.sequenceCounter
    );

    this.mutationHistory.set(mutationRecord.idStr, {
      mutationRecord, targetExternalId: itemIdentifier, priorFields: recordedPriorFields, createdAt: mutationRecord.createdAt,
    });

    this.overlayHost.addIntent(
      buildPendingIntent<T>(this.engineInstance.meta.collectionId, "update", itemIdentifier, mutationRecord, {
        partialFields: partialUpdate,
      })
    );

    await this.scheduleDurableCommit(async () => {
      const winning = findWinningLiveEntry(this.engineInstance.entriesState, itemIdentifier);
      const targetDot = winning?.targetBirthDot ?? this.allocatedBirthDots.get(itemIdentifier);
      if (!targetDot) return undefined;

      const outcome = await this.engineInstance.allocateLocalMutation({
        kind: "update",
        externalId: itemIdentifier,
        targetIncarnation: targetDot,
        partialFields: partialUpdate as Record<string, unknown>,
      });
      return (outcome.ok && outcome.op) ? outcome.op : undefined;
    }, mutationRecord.idStr);

    return mutationRecord;
  }

  public async delete(itemIdentifier: string): Promise<Mutation<string>> {
    this.refuseIfReadOnly();
    const liveEntries = findAllLiveEntries(this.engineInstance.entriesState, itemIdentifier);
    const winningEntry = findWinningLiveEntry(this.engineInstance.entriesState, itemIdentifier);
    const recordedPriorFields: Record<string, unknown> = {};

    if (winningEntry) {
      for (const [fieldName, fieldRegister] of Object.entries(winningEntry.fields)) {
        if (fieldRegister.present) recordedPriorFields[fieldName] = fieldRegister.value;
      }
    }

    const mutationRecord = buildMutationRecord<string>(
      this.engineInstance.meta.replicaId, this.engineInstance.meta.collectionId, "delete", itemIdentifier, ++this.sequenceCounter
    );

    this.mutationHistory.set(mutationRecord.idStr, {
      mutationRecord, targetExternalId: itemIdentifier, priorFields: recordedPriorFields, createdAt: mutationRecord.createdAt,
    });
    this.overlayHost.addIntent(
      buildPendingIntent<T>(this.engineInstance.meta.collectionId, "delete", itemIdentifier, mutationRecord)
    );

    await this.scheduleDurableCommit(async () => {
      const currentLive = findAllLiveEntries(this.engineInstance.entriesState, itemIdentifier);
      const targetEntries = currentLive.length > 0 ? currentLive : liveEntries;
      if (targetEntries.length === 0) return undefined;
      let lastDeletedOp: ReplicableOperation | undefined;

      for (const liveEntry of targetEntries) {
        const outcome = await this.engineInstance.allocateLocalMutation({
          kind: "delete",
          externalId: itemIdentifier,
          targetIncarnation: liveEntry.targetBirthDot,
        });
        if (outcome.ok && outcome.op) lastDeletedOp = outcome.op;
      }
      return lastDeletedOp;
    }, mutationRecord.idStr);

    return mutationRecord;
  }

  public async reorder(fromIndex: number, toIndex: number): Promise<Mutation<unknown>> {
    this.refuseIfReadOnly();
    const currentEffective = this.items();
    if (fromIndex < 0 || fromIndex >= currentEffective.length || toIndex < 0 || toIndex >= currentEffective.length) {
      throw new Error(`[syncCollection] Invalid fromIndex ${fromIndex}`);
    }
    if (fromIndex === toIndex) {
      return buildMutationRecord<{ fromIndex: number; toIndex: number }>(
        this.engineInstance.meta.replicaId, this.engineInstance.meta.collectionId, "move", { fromIndex, toIndex }, ++this.sequenceCounter
      ) as unknown as Mutation<unknown>;
    }

    const itemToMove = currentEffective[fromIndex]!;
    const itemIdentifier = resolveItemIdentifier(itemToMove, this.options.idField);
    const remainingItems = currentEffective.filter((_, itemCandidateIndex) => itemCandidateIndex !== fromIndex);
    const clampedTargetIndex = Math.max(0, Math.min(toIndex, remainingItems.length));

    const { previousKey, nextKey, leftDot, rightDot } = resolveNeighborPositions(
      remainingItems, clampedTargetIndex, this.options.idField, this.engineInstance.entriesState, this.overlayHost
    );
    const computedNewIndexKey = generateKeyBetween(previousKey, nextKey);
    const winningEntry = findWinningLiveEntry(this.engineInstance.entriesState, itemIdentifier);

    const mutationRecord = buildMutationRecord<{ fromIndex: number; toIndex: number; id: string; __indexKey: string }>(
      this.engineInstance.meta.replicaId,
      this.engineInstance.meta.collectionId,
      "move",
      { fromIndex, toIndex, id: itemIdentifier, __indexKey: computedNewIndexKey },
      ++this.sequenceCounter
    );

    this.mutationHistory.set(mutationRecord.idStr, {
      mutationRecord: mutationRecord as unknown as Mutation<T>,
      targetExternalId: itemIdentifier,
      priorIndexKey: winningEntry?.pos.indexKey,
      createdAt: mutationRecord.createdAt,
    });

    this.overlayHost.addIntent(
      buildPendingIntent<T>(this.engineInstance.meta.collectionId, "move", itemIdentifier, mutationRecord as unknown as Mutation<T>, {
        indexKey: computedNewIndexKey, targetIndex: clampedTargetIndex,
      })
    );

    await this.scheduleDurableCommit(async () => {
      const winning = findWinningLiveEntry(this.engineInstance.entriesState, itemIdentifier);
      const targetDot = winning?.targetBirthDot ?? this.allocatedBirthDots.get(itemIdentifier);
      if (!targetDot) return undefined;

      const outcome = await this.engineInstance.allocateLocalMutation({
        kind: "move",
        externalId: itemIdentifier,
        targetIncarnation: targetDot,
        newIndexKey: computedNewIndexKey,
        leftNeighborIncarnation: leftDot,
        rightNeighborIncarnation: rightDot,
      });
      return (outcome.ok && outcome.op) ? outcome.op : undefined;
    }, mutationRecord.idStr);

    return mutationRecord as unknown as Mutation<unknown>;
  }

  public async clear(): Promise<void> {
    this.refuseIfReadOnly();
    const liveIncarnations = [...this.engineInstance.entriesState.values()]
      .filter((entryCandidate) => !entryCandidate.deleted)
      .map((entryCandidate) => entryCandidate.targetBirthDot);

    const mutationRecord = buildMutationRecord<null>(
      this.engineInstance.meta.replicaId, this.engineInstance.meta.collectionId, "clear", null, ++this.sequenceCounter
    );
    this.overlayHost.addIntent(
      buildPendingIntent<T>(this.engineInstance.meta.collectionId, "clear", "*", mutationRecord as unknown as Mutation<T>)
    );

    await this.scheduleDurableCommit(async () => {
      const chunkSize = 2000;
      let lastClearOp: ReplicableOperation | undefined;
      for (let chunkOffset = 0; chunkOffset < liveIncarnations.length; chunkOffset += chunkSize) {
        const targetChunk = liveIncarnations.slice(chunkOffset, chunkOffset + chunkSize);
        const outcome = await this.engineInstance.allocateLocalMutation({ kind: "clear", targetIncarnations: targetChunk });
        if (outcome.ok && outcome.op) lastClearOp = outcome.op;
      }
      return lastClearOp;
    }, mutationRecord.idStr);
  }

  private refuseIfReadOnly(): void {
    if (this.readOnlySignal()) throw createReadOnlyTabError(this.engineInstance.meta.collectionId);
  }

  public rollback(targetMutationIdStr?: string): void {
    if (targetMutationIdStr) {
      let historyEntry = this.mutationHistory.get(targetMutationIdStr);
      let foundKey = targetMutationIdStr;
      if (!historyEntry) {
        for (const [recordedKey, candidateEntry] of this.mutationHistory.entries()) {
          if (candidateEntry.targetExternalId === targetMutationIdStr) { historyEntry = candidateEntry; foundKey = recordedKey; break; }
        }
      }
      if (historyEntry) {
        const winning = findWinningLiveEntry(this.engineInstance.entriesState, historyEntry.targetExternalId);
        const compensatingInput = createCompensatingAllocationInput(historyEntry, winning);
        if (compensatingInput) {
          this.scheduleDurableCommit(async () => {
            const outcome = await this.engineInstance.allocateLocalMutation(compensatingInput);
            return outcome.ok ? outcome.op : undefined;
          }).catch((error: unknown) => this.errorCodeSignal.set((error as { code?: string }).code ?? "SYNC_ROLLBACK_FAILED"));
        }
        this.overlayHost.removeIntent(foundKey);
        this.mutationHistory.delete(foundKey);
      }
    } else {
      this.overlayHost.clearIntents();
    }
    this.committedItemsSignal.set(computeCommittedItems(this.engineInstance.entriesState, this.options.idField));
  }

  /** Seeds or joins a coordinator's cluster (see remote-onboarding.ts); persists and sends the outbox. */
  public async enableRemoteSync(
    mode: RemoteSyncMode, certificateOrSnapshot?: EpochMembershipCertificate | SnapshotRecord, options?: RemoteSyncOptions
  ): Promise<RemoteSyncOutcome> {
    await this.ready;
    try {
      await this.tabAccess?.assertWritable();
    } catch (error: unknown) {
      return { ok: false, code: (error as { code?: string }).code, detail: String(error), sentOperations: 0 };
    }
    return enableAdapterRemoteSync({
      engine: this.engineInstance, store: this.storeBackend, channel: this.activeSyncChannel,
      refreshItems: () => this.committedItemsSignal.set(computeCommittedItems(this.engineInstance.entriesState, this.options.idField)),
    }, mode, certificateOrSnapshot, options);
  }

  public async close(): Promise<void> {
    await this.ready;
    this.detachChannel?.();
    this.tabAccess?.dispose();
    this.unregisterSyncStore?.();
    if (this.ownsMultiTabCoordinator) this.multiTabCoordinator?.dispose();
    if (this.storeBackend) await this.storeBackend.close();
  }
}

export const createReplicatedCollectionAdapter = <T>(options: SyncCollectionOptions<T>): ReplicatedCollectionAdapter<T> =>
  new ReplicatedCollectionAdapterImpl<T>(options);
