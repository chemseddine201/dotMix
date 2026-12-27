/**
 * @dotmix/sync — Local-First Offline-First Reactive CRDT State Types
 */

export interface MutationId {
  readonly timestamp: number;
  readonly clientId: string;
  readonly sequence: number;
}

export type MutationOp = "set" | "insert" | "update" | "delete" | "move" | "clear";

export interface CollectionInsertPayload<T = unknown> {
  readonly id: string;
  readonly value: T;
  readonly indexKey: string;
  readonly targetIndex?: number | undefined;
}

export interface CollectionUpdatePayload<T = unknown> {
  readonly id: string;
  readonly partial: Partial<T>;
}

export interface CollectionDeletePayload {
  readonly id: string;
}

export interface CollectionMovePayload {
  readonly id: string;
  readonly targetIndex: number;
  /**
   * The index key the moving replica chose. Replicas apply the move with this key, so they all
   * place the item at the same position; a payload without it (from an older version) falls back
   * to targetIndex.
   */
  readonly indexKey?: string | undefined;
}

export type CollectionMutationPayload<T = unknown> =
  | CollectionInsertPayload<T>
  | CollectionUpdatePayload<T>
  | CollectionUpdatePayload<unknown>
  | CollectionDeletePayload
  | CollectionMovePayload;

export interface Mutation<T = unknown> {
  readonly id: MutationId;
  readonly idStr: string;
  readonly storeKey: string;
  readonly op: MutationOp;
  readonly payload: T | CollectionMutationPayload<T> | Record<string, unknown> | unknown;
  readonly previousState?: unknown;
  state: "pending" | "committed" | "rejected";
  readonly createdAt: number;
}

export type SyncStatus = "synced" | "syncing" | "offline" | "error";

export interface SyncDriver {
  readonly name: string;
  init(): Promise<void>;
  getItemSync?<T>(key: string): T | null;
  getItem<T>(key: string): Promise<T | null>;
  setItem<T>(key: string, value: T): Promise<void>;
  removeItem(key: string): Promise<void>;
  appendMutation(mutation: Mutation<unknown>): Promise<void>;
  getPendingMutations(storeKey?: string): Promise<Mutation<unknown>[]>;
  markMutationsCommitted(mutationIdStrs: string[]): Promise<void>;
  markMutationRejected(mutationIdStr: string): Promise<void>;
  pruneMutations?(predicate: (m: Mutation<unknown>) => boolean): Promise<number>;
  clear(): Promise<void>;
  /** Releases the underlying storage connection, if any. */
  close?(): void | Promise<void>;
}

export interface SyncSignalOptions<T> {
  readonly key: string;
  readonly driver?: (SyncDriver | "memory" | "indexeddb" | "opfs") | undefined;
  readonly conflictStrategy?: "lww" | ((local: T, remote: T) => T);
  readonly syncEngine?: unknown; // SyncEngine instance
  readonly engine?: "replicated" | "d137" | "legacy";
}

export interface SyncSignal<T> {
  (): T;
  set(newValue: T | ((prev: T) => T)): void;
  readonly status: () => SyncStatus;
  /** Resolves when the collection has loaded its persisted state. */
  readonly ready: Promise<void>;
  /** The code of the last persistence error, or undefined. */
  readonly errorCode: () => string | undefined;
  readonly isPending: () => boolean;
  readonly pendingCount: () => number;
  rollback(): void;
  commit(): void;
}

export interface SyncCollectionOptions<T> {
  readonly key?: string;
  readonly idField?: keyof T | ((item: T) => string);
  readonly driver?: (SyncDriver | "memory" | "indexeddb" | "opfs") | undefined;
  readonly syncEngine?: unknown; // SyncEngine instance
  readonly initialItems?: readonly T[];
  readonly engine?: "replicated" | "d137" | "legacy";
}

export interface SyncCollection<T> {
  readonly items: () => T[];
  readonly status: () => SyncStatus;
  /** Resolves when the collection has loaded its persisted state. */
  readonly ready: Promise<void>;
  /** The code of the last persistence error, or undefined. */
  readonly errorCode: () => string | undefined;
  /**
   * True in a tab that shares its store with another (primary) tab. Writes there reject with an
   * error whose code is SYNC_TAB_READ_ONLY; reads stay current. Collections that do not share a
   * store across tabs are never read-only.
   */
  readonly isReadOnly?: () => boolean;
  readonly isPending: () => boolean;
  readonly pendingCount: () => number;
  readonly pendingMutations?: () => Mutation<unknown>[];
  readonly engine?: unknown;
  conflictedIds?(): string[];
  compact(ackWatermarkClock?: number): number;
  insert(item: T, targetIndex?: number): Promise<Mutation<T>>;
  update(id: string, partial: Partial<T>): Promise<Mutation<Partial<T>>>;
  delete(id: string): Promise<Mutation<string>>;
  reorder(fromIndex: number, toIndex: number): Promise<Mutation<unknown>>;
  rollback(mutationIdStr?: string): void;
  clear(): Promise<void>;
}

export interface SyncPacket {
  readonly clientId: string;
  readonly mutations: Mutation<unknown>[];
  readonly acks?: string[];
  readonly rejections?: { idStr: string; reason: string }[];
  readonly envelope?: unknown;
}

export interface SyncChannel {
  readonly channelKind?: "broadcast" | "unicast" | "p2p" | undefined;
  readonly isBroadcast?: boolean | undefined;
  send(packet: SyncPacket): Promise<void>;
  onReceive(handler: (packet: SyncPacket) => void | Promise<void>): () => void;
  close(): void;
}

