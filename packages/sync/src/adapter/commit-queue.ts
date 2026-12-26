/**
 * @dotmix/sync — Durable commit queue for the replicated collection adapter
 *
 * Writes issued in the same microtask are allocated in order and persisted in one store
 * transaction (one flush per batch). Each write's promise settles once its batch is durable.
 * Zero external dependencies.
 */

import type { ReplicableOperation } from "../protocol/types.js";

export interface QueuedCommit {
  readonly actionTask: () => Promise<ReplicableOperation | undefined>;
  readonly resolve: () => void;
  readonly reject: (err: unknown) => void;
  readonly intentId?: string | undefined;
}

export interface CommitQueueHost {
  /** Read when a batch runs, not when the queue is built: the adapter's ready promise can be replaced. */
  readonly whenReady: () => Promise<void>;
  /** Rejects when this replica may not write now (for example a read-only tab); checked per write. */
  readonly assertWritable?: (() => Promise<void> | undefined) | undefined;
  /** Called for a write refused by assertWritable, before its promise rejects. */
  readonly onRefused?: ((item: QueuedCommit) => void) | undefined;
  /** Persists and sends the operations committed by one batch. */
  flush(newlyCommittedOps: ReplicableOperation[]): Promise<void>;
  /** Called after a successful flush, before the batch's promises resolve. */
  onFlushed(batch: readonly QueuedCommit[]): void;
  /** Counts a batch that has a store to persist into. */
  countTransaction(): void;
}

export class DurableCommitQueue {
  private queued: QueuedCommit[] = [];
  private batchScheduled = false;

  private readonly host: CommitQueueHost;

  constructor(host: CommitQueueHost) {
    this.host = host;
  }

  public schedule(actionTask: () => Promise<ReplicableOperation | undefined>, intentId?: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.queued.push({ actionTask, resolve, reject, intentId });
      if (this.batchScheduled) return;
      this.batchScheduled = true;
      queueMicrotask(() => void this.runBatch());
    });
  }

  private async runBatch(): Promise<void> {
    this.batchScheduled = false;
    await this.host.whenReady();

    const currentBatch = [...this.queued];
    this.queued = [];
    const newlyCommittedOps: ReplicableOperation[] = [];

    const accepted: QueuedCommit[] = [];
    for (const item of currentBatch) {
      try {
        await this.host.assertWritable?.();
      } catch (refusal) {
        this.host.onRefused?.(item);
        item.reject(refusal);
        continue;
      }
      accepted.push(item);
      try {
        const committedOp = await item.actionTask();
        if (committedOp) newlyCommittedOps.push(committedOp);
      } catch (executionError) {
        item.reject(executionError);
      }
    }

    this.host.countTransaction();

    try {
      await this.host.flush(newlyCommittedOps);
      this.host.onFlushed(accepted);
      for (const item of accepted) item.resolve();
    } catch (flushError: unknown) {
      for (const item of accepted) item.reject(flushError);
    }
  }
}
