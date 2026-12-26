/**
 * @dotmix/sync — Multi-Tab Lease Coordination & Follower Refresh
 *
 * Implements clock-safe tab lease fencing, BroadcastChannel heartbeats,
 * leader election / failover, and post-commit follower notifications with
 * zero external dependencies.
 */

import {
  acquireOrRenewTabLease,
  assertActiveLeaseFencing,
  type TabLeaseMeta,
  type TabLeaseRecord,
} from "../protocol/leases.js";
import { SYNC_PROTOCOL_LIMITS } from "../protocol/limits.js";
import { type ProtocolVersion, PROTOCOL_VERSION } from "../protocol/types.js";

export type TabRole = "primary" | "follower" | "candidate";

export interface TabHeartbeatMessage {
  readonly protocolVersion: ProtocolVersion;
  readonly type: "tab_heartbeat";
  readonly collectionId: string;
  readonly tabIdentifier: string;
  readonly leaseFencingTerm: number;
  readonly heartbeatCounter: number;
  readonly timestamp: number;
}

export interface PostCommitNotificationMessage {
  readonly protocolVersion: ProtocolVersion;
  readonly type: "post_commit_refresh";
  readonly collectionId: string;
  readonly tabIdentifier: string;
  readonly leaseFencingTerm: number;
  readonly committedOperationKeys: readonly string[];
  readonly timestamp: number;
}

/** lease_query asks a primary to announce itself now; lease_released says a primary stepped down. */
export interface LeaseSignalMessage {
  readonly protocolVersion: ProtocolVersion;
  readonly type: "lease_query" | "lease_released";
  readonly collectionId: string;
  readonly tabIdentifier: string;
}

export type MultiTabWireMessage = TabHeartbeatMessage | PostCommitNotificationMessage | LeaseSignalMessage;

export interface MultiTabCoordinatorOptions {
  readonly collectionId: string;
  readonly tabIdentifier: string;
  readonly channelName?: string | undefined;
  readonly heartbeatIntervalMilliseconds?: number | undefined;
  readonly staleTimeoutMilliseconds?: number | undefined;
  readonly clock?: (() => number) | undefined;
  readonly broadcastChannelFactory?: ((channelName: string) => BroadcastChannel) | undefined;
  readonly sharedLeaseStateMap?: Map<string, TabLeaseRecord> | undefined;
}

export class MultiTabCoordinator {
  public readonly collectionId: string;
  public readonly tabIdentifier: string;
  private readonly heartbeatIntervalMilliseconds: number;
  private readonly staleTimeoutMilliseconds: number;
  private readonly getSystemTime: () => number;

  private currentRole: TabRole = "follower";
  private leaseStateMap: Map<string, TabLeaseRecord>;
  private tabLeaseMetadata: TabLeaseMeta;

  private broadcastChannel: BroadcastChannel | null = null;
  private heartbeatTimer: unknown = null;
  private followerMonitorTimer: unknown = null;

  private latestObservedHeartbeatCounter: number = 0;
  private latestObservedHeartbeatTime: number = 0;
  private activeFencingTerm: number = 0;

  private refreshListeners = new Set<(message: PostCommitNotificationMessage) => void>();
  private roleChangeListeners = new Set<(newRole: TabRole) => void>();
  private leaseReleasedListeners = new Set<() => void>();
  /** Set by assumePrimary: an exclusive lock, not heartbeats, decides this tab's role. */
  private primaryUnderLock = false;
  private isDisposed = false;

  constructor(options: MultiTabCoordinatorOptions) {
    this.collectionId = options.collectionId;
    this.tabIdentifier = options.tabIdentifier;
    this.heartbeatIntervalMilliseconds = options.heartbeatIntervalMilliseconds ?? 1000;
    this.staleTimeoutMilliseconds =
      options.staleTimeoutMilliseconds ?? SYNC_PROTOCOL_LIMITS.TAB_LEASE_TAKEOVER_STALE_MS;
    this.getSystemTime = options.clock ?? (() => Date.now());
    this.leaseStateMap = options.sharedLeaseStateMap ?? new Map<string, TabLeaseRecord>();

    this.tabLeaseMetadata = {
      collectionId: this.collectionId,
      leaseHolderTabId: null,
      leaseFencingTerm: 0,
    };

    const effectiveChannelName = options.channelName ?? `mix_multitab_${this.collectionId}`;
    if (options.broadcastChannelFactory) {
      this.broadcastChannel = options.broadcastChannelFactory(effectiveChannelName);
    } else if (typeof BroadcastChannel !== "undefined") {
      this.broadcastChannel = new BroadcastChannel(effectiveChannelName);
    }

    if (this.broadcastChannel) {
      const channelCandidate = this.broadcastChannel as unknown as { unref?: () => void };
      if (typeof channelCandidate.unref === "function") {
        channelCandidate.unref();
      }
      this.broadcastChannel.onmessage = (messageEvent: MessageEvent<MultiTabWireMessage>) => {
        this.handleIncomingBroadcastMessage(messageEvent.data);
      };
    }
  }

  public getRole(): TabRole {
    return this.currentRole;
  }

  public isPrimary(): boolean {
    return this.currentRole === "primary";
  }

  public getFencingTerm(): number {
    return this.activeFencingTerm;
  }

  public getLeaseRecord(): TabLeaseRecord | undefined {
    return this.leaseStateMap.get(this.collectionId);
  }

  /**
   * Attempts to acquire or renew the primary lease for this tab.
   */
  public acquirePrimaryLease(): boolean {
    if (this.isDisposed) return false;

    const currentTimestamp = this.getSystemTime();
    let observedContenderStallMilliseconds = 0;

    if (this.latestObservedHeartbeatTime > 0) {
      observedContenderStallMilliseconds = currentTimestamp - this.latestObservedHeartbeatTime;
    } else {
      observedContenderStallMilliseconds = this.staleTimeoutMilliseconds;
    }

    const acquisitionResult = acquireOrRenewTabLease(
      this.leaseStateMap,
      this.tabLeaseMetadata,
      this.tabIdentifier,
      currentTimestamp,
      observedContenderStallMilliseconds,
      this.staleTimeoutMilliseconds
    );

    if (acquisitionResult.ok) {
      this.activeFencingTerm = acquisitionResult.fencingTerm;
      const wasPrimary = this.currentRole === "primary";
      this.currentRole = "primary";
      this.startHeartbeatBroadcast();
      if (!wasPrimary) {
        this.notifyRoleChange("primary");
      }
      return true;
    }

    if (this.currentRole === "primary") {
      this.currentRole = "follower";
      this.stopHeartbeatBroadcast();
      this.notifyRoleChange("follower");
    }

    return false;
  }

  /**
   * Asserts that this tab remains the active, unfenced primary lease holder.
   */
  public assertActivePrimary(): { ok: boolean; code?: string; detail?: string } {
    if (this.currentRole !== "primary") {
      return {
        ok: false,
        code: "SYNC_STALE_TAB_LEASE_FENCED",
        detail: `Tab ${this.tabIdentifier} is not active primary (current role: ${this.currentRole})`,
      };
    }

    return assertActiveLeaseFencing(
      this.tabLeaseMetadata,
      this.tabIdentifier,
      this.activeFencingTerm
    );
  }

  /**
   * Broadcasts a post-commit refresh notification to all follower tabs.
   */
  public broadcastPostCommitRefresh(committedOperationKeys: readonly string[]): boolean {
    const fencingCheck = this.assertActivePrimary();
    if (!fencingCheck.ok) return false;

    const notificationMessage: PostCommitNotificationMessage = {
      protocolVersion: PROTOCOL_VERSION,
      type: "post_commit_refresh",
      collectionId: this.collectionId,
      tabIdentifier: this.tabIdentifier,
      leaseFencingTerm: this.activeFencingTerm,
      committedOperationKeys,
      timestamp: this.getSystemTime(),
    };

    if (this.broadcastChannel) {
      this.broadcastChannel.postMessage(notificationMessage);
    }
    return true;
  }

  /**
   * Simulates a heartbeat broadcast manually (useful for deterministic tests).
   */
  public emitHeartbeat(): TabHeartbeatMessage | null {
    if (this.currentRole !== "primary") return null;

    this.latestObservedHeartbeatCounter++;
    const heartbeatMessage: TabHeartbeatMessage = {
      protocolVersion: PROTOCOL_VERSION,
      type: "tab_heartbeat",
      collectionId: this.collectionId,
      tabIdentifier: this.tabIdentifier,
      leaseFencingTerm: this.activeFencingTerm,
      heartbeatCounter: this.latestObservedHeartbeatCounter,
      timestamp: this.getSystemTime(),
    };

    if (this.broadcastChannel) {
      this.broadcastChannel.postMessage(heartbeatMessage);
    }
    return heartbeatMessage;
  }

  /**
   * Registers a follower refresh listener.
   */
  public onFollowerRefresh(
    listener: (notificationMessage: PostCommitNotificationMessage) => void
  ): () => void {
    this.refreshListeners.add(listener);
    return () => {
      this.refreshListeners.delete(listener);
    };
  }

  /**
   * Registers a role change listener.
   */
  public onRoleChange(listener: (newRole: TabRole) => void): () => void {
    this.roleChangeListeners.add(listener);
    return () => {
      this.roleChangeListeners.delete(listener);
    };
  }

  /**
   * Takes the lease at the next fencing term without a stall check. Only for a caller that holds an
   * exclusive lock shared by every tab (see transport/primary-election.ts).
   */
  public assumePrimary(): void {
    if (this.isDisposed || this.currentRole === "primary") return;
    const recordedTerm = this.leaseStateMap.get(this.collectionId)?.leaseFencingTerm ?? 0;
    const term = Math.max(recordedTerm, this.activeFencingTerm) + 1;
    const now = this.getSystemTime();
    this.leaseStateMap.set(this.collectionId, {
      collectionId: this.collectionId, leaseHolderTabId: this.tabIdentifier, leaseFencingTerm: term,
      leaseAcquiredAtWallMs: now, heartbeatCounter: 1, monotonicHeartbeatObservationMs: 0,
    });
    this.tabLeaseMetadata.leaseHolderTabId = this.tabIdentifier;
    this.tabLeaseMetadata.leaseFencingTerm = term;
    this.activeFencingTerm = term;
    this.currentRole = "primary";
    this.primaryUnderLock = true;
    this.startHeartbeatBroadcast();
    this.notifyRoleChange("primary");
  }

  /** Asks a primary, if any, to announce itself now (it answers with a heartbeat). */
  public queryPrimary(): void {
    this.postLeaseSignal("lease_query");
  }

  /** Registers a listener for another tab stepping down as primary. */
  public onLeaseReleased(listener: () => void): () => void {
    this.leaseReleasedListeners.add(listener);
    return () => {
      this.leaseReleasedListeners.delete(listener);
    };
  }

  private postLeaseSignal(type: LeaseSignalMessage["type"]): void {
    this.broadcastChannel?.postMessage({
      protocolVersion: PROTOCOL_VERSION, type, collectionId: this.collectionId, tabIdentifier: this.tabIdentifier,
    } satisfies LeaseSignalMessage);
  }

  /**
   * Yields primary lease voluntarily, reverting to follower.
   */
  public releasePrimaryLease(): void {
    if (this.currentRole === "primary") {
      this.postLeaseSignal("lease_released");
      this.primaryUnderLock = false;
      this.currentRole = "follower";
      this.stopHeartbeatBroadcast();
      this.tabLeaseMetadata.leaseHolderTabId = null;
      this.notifyRoleChange("follower");
    }
  }

  /**
   * Disposes coordinator and cleans up intervals and channel listeners.
   */
  public dispose(): void {
    if (this.currentRole === "primary") this.postLeaseSignal("lease_released");
    this.isDisposed = true;
    this.stopHeartbeatBroadcast();
    this.stopFollowerMonitoring();
    if (this.broadcastChannel) {
      this.broadcastChannel.close();
      this.broadcastChannel = null;
    }
    this.refreshListeners.clear();
    this.roleChangeListeners.clear();
    this.leaseReleasedListeners.clear();
  }

  private handleIncomingBroadcastMessage(broadcastMessage: MultiTabWireMessage): void {
    if (!broadcastMessage || broadcastMessage.collectionId !== this.collectionId) {
      return;
    }

    if (broadcastMessage.type === "tab_heartbeat") {
      this.handleHeartbeatMessage(broadcastMessage);
    } else if (broadcastMessage.type === "post_commit_refresh") {
      this.handleRefreshNotification(broadcastMessage);
    } else if (broadcastMessage.tabIdentifier !== this.tabIdentifier) {
      if (broadcastMessage.type === "lease_query") {
        if (this.currentRole === "primary") this.emitHeartbeat();
      } else if (broadcastMessage.type === "lease_released") {
        // The primary is gone: a stall check would wait for the full stale timeout.
        this.latestObservedHeartbeatTime = 0;
        for (const listener of this.leaseReleasedListeners) {
          try {
            listener();
          } catch {
            // Suppress listener callback errors
          }
        }
      }
    }
  }

  private handleHeartbeatMessage(heartbeatMessage: TabHeartbeatMessage): void {
    if (heartbeatMessage.tabIdentifier === this.tabIdentifier) {
      return;
    }

    const currentTimestamp = this.getSystemTime();
    this.latestObservedHeartbeatTime = currentTimestamp;
    this.latestObservedHeartbeatCounter = heartbeatMessage.heartbeatCounter;

    // Record remote primary lease state. Two tabs can both hold the same term (each took term 1
    // before seeing the other); the smaller tab identifier wins that tie on every tab, so the
    // recorded holder and the surviving primary agree.
    const currentRecordedLease = this.leaseStateMap.get(this.collectionId);
    const winsTermTie = (recorded: TabLeaseRecord): boolean =>
      heartbeatMessage.leaseFencingTerm === recorded.leaseFencingTerm &&
      heartbeatMessage.tabIdentifier < recorded.leaseHolderTabId;
    if (this.primaryUnderLock) return;
    if (
      !currentRecordedLease ||
      heartbeatMessage.leaseFencingTerm > currentRecordedLease.leaseFencingTerm ||
      currentRecordedLease.leaseHolderTabId === heartbeatMessage.tabIdentifier ||
      winsTermTie(currentRecordedLease)
    ) {
      this.leaseStateMap.set(this.collectionId, {
        collectionId: this.collectionId,
        leaseHolderTabId: heartbeatMessage.tabIdentifier,
        leaseFencingTerm: heartbeatMessage.leaseFencingTerm,
        leaseAcquiredAtWallMs: heartbeatMessage.timestamp,
        heartbeatCounter: heartbeatMessage.heartbeatCounter,
        monotonicHeartbeatObservationMs: 0,
      });
      this.tabLeaseMetadata.leaseHolderTabId = heartbeatMessage.tabIdentifier;
      this.tabLeaseMetadata.leaseFencingTerm = heartbeatMessage.leaseFencingTerm;
    }

    // Fencing check: a remote primary with a strictly higher term, or with the same term and a
    // smaller tab identifier, demotes the local tab.
    const higherTerm = heartbeatMessage.leaseFencingTerm > this.activeFencingTerm;
    const sameTermTieLost =
      heartbeatMessage.leaseFencingTerm === this.activeFencingTerm &&
      heartbeatMessage.tabIdentifier < this.tabIdentifier;
    if (higherTerm) this.activeFencingTerm = heartbeatMessage.leaseFencingTerm;
    if ((higherTerm || sameTermTieLost) && this.currentRole === "primary" && !this.primaryUnderLock) {
      this.currentRole = "follower";
      this.stopHeartbeatBroadcast();
      this.notifyRoleChange("follower");
    }
  }

  private handleRefreshNotification(refreshNotification: PostCommitNotificationMessage): void {
    if (refreshNotification.tabIdentifier === this.tabIdentifier) {
      return;
    }

    for (const refreshListener of this.refreshListeners) {
      try {
        refreshListener(refreshNotification);
      } catch {
        // Suppress listener callback errors
      }
    }
  }

  private startHeartbeatBroadcast(): void {
    this.stopHeartbeatBroadcast();
    this.emitHeartbeat();
    this.heartbeatTimer = globalThis.setInterval(() => {
      this.emitHeartbeat();
    }, this.heartbeatIntervalMilliseconds);
    if (typeof (this.heartbeatTimer as { unref?: () => void }).unref === "function") {
      (this.heartbeatTimer as { unref: () => void }).unref();
    }
  }

  public stopHeartbeat(): void {
    this.stopHeartbeatBroadcast();
  }

  private stopHeartbeatBroadcast(): void {
    if (this.heartbeatTimer) {
      globalThis.clearInterval(this.heartbeatTimer as ReturnType<typeof setInterval>);
      this.heartbeatTimer = null;
    }
  }

  public startFollowerMonitoring(): void {
    this.stopFollowerMonitoring();
    this.followerMonitorTimer = globalThis.setInterval(() => {
      if (this.currentRole === "follower") {
        const currentTimestamp = this.getSystemTime();
        const stallDuration = currentTimestamp - this.latestObservedHeartbeatTime;
        if (stallDuration >= this.staleTimeoutMilliseconds) {
          // Leader stalled; attempt takeover
          this.acquirePrimaryLease();
        }
      }
    }, Math.max(500, Math.floor(this.staleTimeoutMilliseconds / 4)));
    if (typeof (this.followerMonitorTimer as { unref?: () => void }).unref === "function") {
      (this.followerMonitorTimer as { unref: () => void }).unref();
    }
  }

  private stopFollowerMonitoring(): void {
    if (this.followerMonitorTimer) {
      globalThis.clearInterval(this.followerMonitorTimer as ReturnType<typeof setInterval>);
      this.followerMonitorTimer = null;
    }
  }

  private notifyRoleChange(newRole: TabRole): void {
    for (const roleListener of this.roleChangeListeners) {
      try {
        roleListener(newRole);
      } catch {
        // Suppress listener callback errors
      }
    }
  }
}
