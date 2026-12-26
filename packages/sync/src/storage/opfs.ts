/**
 * @dotmix/sync — Origin Private File System (OPFS) Storage Driver
 */

import type { Mutation, SyncDriver } from "../types.js";
import { IndexedDbDriver } from "./indexeddb.js";

/**
 * Snapshot written to IndexedDB when the OPFS write or delete for a key failed. It is kept under its
 * own key (never the plain key, which the IndexedDB-only mode uses for raw values) and is removed as
 * soon as a later OPFS write or delete for the same key succeeds.
 */
interface OpfsOverride {
  readonly value?: unknown;
  readonly deleted?: true;
}

const overrideKey = (key: string): string => `opfs-override:${key}`;

export class OpfsDriver implements SyncDriver {
  readonly name = "opfs";
  private rootDir: FileSystemDirectoryHandle | null = null;
  private fallback: SyncDriver = new IndexedDbDriver();

  async init(): Promise<void> {
    if (
      typeof navigator === "undefined" ||
      !navigator.storage ||
      typeof navigator.storage.getDirectory !== "function"
    ) {
      return this.fallback.init();
    }

    try {
      this.rootDir = await navigator.storage.getDirectory();
    } catch {
      await this.fallback.init();
    }
  }

  async getItem<T>(key: string): Promise<T | null> {
    if (!this.rootDir) return this.fallback.getItem<T>(key);
    // A record under the override key means the newest write or delete for this key could not reach
    // OPFS and went to IndexedDB instead; it wins over whatever (stale) file OPFS still holds.
    const override = await this.readOverride(key);
    if (override) return override.deleted ? null : (override.value as T);
    try {
      const fileHandle = await this.rootDir.getFileHandle(`snapshot_${key}.json`);
      const file = await fileHandle.getFile();
      const text = await file.text();
      return JSON.parse(text) as T;
    } catch {
      return null;
    }
  }

  async setItem<T>(key: string, value: T): Promise<void> {
    if (!this.rootDir) return this.fallback.setItem<T>(key, value);
    try {
      const fileHandle = await this.rootDir.getFileHandle(`snapshot_${key}.json`, {
        create: true,
      });
      const writable = await (fileHandle as unknown as { createWritable: () => Promise<FileSystemWritableFileStream> }).createWritable();
      await writable.write(JSON.stringify(value));
      await writable.close();
    } catch {
      await this.fallback.setItem<OpfsOverride>(overrideKey(key), { value });
      return;
    }
    await this.fallback.removeItem(overrideKey(key));
  }

  async removeItem(key: string): Promise<void> {
    if (!this.rootDir) return this.fallback.removeItem(key);
    try {
      await this.rootDir.removeEntry(`snapshot_${key}.json`);
    } catch (error) {
      if ((error as { name?: string } | null)?.name !== "NotFoundError") {
        await this.fallback.setItem<OpfsOverride>(overrideKey(key), { deleted: true });
        return;
      }
    }
    await this.fallback.removeItem(overrideKey(key));
  }

  private async readOverride(key: string): Promise<OpfsOverride | null> {
    const override = await this.fallback.getItem<OpfsOverride>(overrideKey(key));
    return override !== null && typeof override === "object" ? override : null;
  }

  async appendMutation(mutation: Mutation<unknown>): Promise<void> {
    // Forward mutations to indexeddb log for fast indexed querying
    return this.fallback.appendMutation(mutation);
  }

  async getPendingMutations(storeKey?: string): Promise<Mutation<unknown>[]> {
    return this.fallback.getPendingMutations(storeKey);
  }

  async markMutationsCommitted(mutationIdStrs: string[]): Promise<void> {
    return this.fallback.markMutationsCommitted(mutationIdStrs);
  }

  async markMutationRejected(mutationIdStr: string): Promise<void> {
    return this.fallback.markMutationRejected(mutationIdStr);
  }

  async clear(): Promise<void> {
    if (!this.rootDir) return this.fallback.clear();
    try {
      // Clear entries in OPFS
      for await (const name of (this.rootDir as unknown as { keys: () => AsyncIterable<string> }).keys()) {
        await this.rootDir.removeEntry(name);
      }
    } catch {
      // Ignore
    }
    await this.fallback.clear();
  }
}

