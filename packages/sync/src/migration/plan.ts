/**
 * @dotmix/sync — Production v1 -> v2 Migration Plan Builder
 *
 * Extracts legacy snapshots and mutations into an immutable migration plan.
 * Zero external dependencies.
 */

import type {
  LegacyV1EntryPayload,
  LegacyV1MutationRecord,
  V1MigrationPlan,
} from "./types.js";

export { sha256Hex as computeDigestHex } from "../protocol/sha256.js";

export function buildV1MigrationPlan(
  collectionId: string,
  rawSnapshot: readonly LegacyV1EntryPayload[] | { value: readonly LegacyV1EntryPayload[] } | undefined,
  rawMutations: readonly LegacyV1MutationRecord[] | undefined
): V1MigrationPlan {
  let entriesList: readonly LegacyV1EntryPayload[] = [];
  if (Array.isArray(rawSnapshot)) {
    entriesList = rawSnapshot;
  } else if (
    rawSnapshot &&
    typeof rawSnapshot === "object" &&
    "value" in rawSnapshot &&
    Array.isArray(rawSnapshot.value)
  ) {
    entriesList = rawSnapshot.value;
  }

  const activeEntries: LegacyV1EntryPayload[] = [];
  const deletedEntries: LegacyV1EntryPayload[] = [];

  for (const singleEntry of entriesList) {
    if (singleEntry.deleted === true) {
      deletedEntries.push(singleEntry);
    } else {
      activeEntries.push(singleEntry);
    }
  }

  const pendingMutations = (rawMutations ?? []).filter(
    (mutationCandidate) =>
      mutationCandidate.storeKey === collectionId &&
      (mutationCandidate.state === "pending" || mutationCandidate.state === undefined)
  );

  return {
    collectionId,
    activeEntries,
    deletedEntries,
    pendingMutations,
  };
}
