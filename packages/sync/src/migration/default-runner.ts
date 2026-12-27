/**
 * @dotmix/sync — Default v1 migration runner used when no legacy data exists (moved verbatim from adapter/contract.ts).
 */

import type { MigrationResult, MigrationRunner, MigrationStatus } from "../contracts.js";

export class DefaultMigrationRunner implements MigrationRunner {
  private currentStatus: MigrationStatus = "uninitialized";

  public status(): MigrationStatus {
    return this.currentStatus;
  }

  public async isMigrationRequired(_collectionIdentifier: string): Promise<boolean> {
    return false;
  }

  public async runV1Migration(
    _collectionIdentifier: string,
    _legacyDriver?: unknown
  ): Promise<MigrationResult> {
    this.currentStatus = "completed";
    return {
      ok: true,
      status: "completed",
      migratedCount: 0,
    };
  }
}
