/**
 * @dotmix/sync — Order and position keys of legacy v1 entries for migration
 *
 * The legacy engine orders entries by index key, then by the id that set the position (crdt/
 * array-order.ts). Stored data needs care when it becomes replicated-engine entries:
 *
 * - Tied index keys (concurrent inserts at one position): the replicated engine breaks a tie by
 *   the migration's own stamps, which follow the order entries are migrated in, so entries are
 *   migrated in legacy order.
 *
 * Entries without a string index key or a mutation id (hand-written records) keep their order.
 */

import { compareByPosition, type OrderedEntry } from "../crdt/array-order.js";
import type { LegacyV1EntryPayload } from "./types.js";

function isMutationId(candidate: unknown): boolean {
  const record = candidate as { timestamp?: unknown; clientId?: unknown; sequence?: unknown } | null;
  return (
    typeof record === "object" &&
    record !== null &&
    typeof record.timestamp === "number" &&
    typeof record.clientId === "string" &&
    typeof record.sequence === "number"
  );
}

function isOrderable(entry: LegacyV1EntryPayload): boolean {
  return (
    typeof entry.indexKey === "string" &&
    isMutationId(entry["mutationId"]) &&
    (entry["positionId"] === undefined || isMutationId(entry["positionId"]))
  );
}

/** The visible entries in legacy order (stable; unchanged unless every entry can be ordered). */
export function orderLegacyEntries(entries: readonly LegacyV1EntryPayload[]): LegacyV1EntryPayload[] {
  const ordered = [...entries];
  if (ordered.every(isOrderable)) {
    ordered.sort((left, right) => compareByPosition(left as unknown as OrderedEntry, right as unknown as OrderedEntry));
  }
  return ordered;
}
