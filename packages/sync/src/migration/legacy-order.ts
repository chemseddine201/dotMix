/**
 * @dotmix/sync — Order and position keys of legacy v1 entries for migration
 *
 * The legacy engine orders entries by index key, then by the id that set the position (crdt/
 * array-order.ts). Two kinds of stored data need care when they become replicated-engine entries:
 *
 * - Tied index keys (concurrent inserts at one position): the replicated engine breaks a tie by
 *   the migration's own stamps, which follow the order entries are migrated in, so entries are
 *   migrated in legacy order.
 * - Keys the replicated engine cannot insert between: tied keys, and the composite keys the legacy
 *   engine derives to insert between tied entries (they contain "!"). If any visible key is like
 *   that, the visible entries get fresh keys in legacy order; otherwise every key is kept as is.
 *
 * Entries without a string index key or a mutation id (hand-written records) keep their order.
 */

import { compareByPosition, type OrderedEntry } from "../crdt/array-order.js";
import { generateKeyBetween } from "../crdt/fractional.js";
import type { LegacyV1EntryPayload } from "./types.js";

const PLAIN_KEY = /^[0-9A-Za-z]+$/;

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

/**
 * The index key each visible entry gets in the replicated engine, by entry, for entries given in
 * legacy order. Empty when every key can be kept.
 */
export function migrationIndexKeys(orderedEntries: readonly LegacyV1EntryPayload[]): Map<LegacyV1EntryPayload, string> {
  const keys = orderedEntries.map((entry) => entry.indexKey);
  const keepable = keys.every(
    (key, index) => typeof key === "string" && PLAIN_KEY.test(key) && (index === 0 || key > keys[index - 1]!)
  );
  const assigned = new Map<LegacyV1EntryPayload, string>();
  if (keepable) return assigned;
  let previous: string | null = null;
  for (const entry of orderedEntries) {
    previous = generateKeyBetween(previous, null);
    assigned.set(entry, previous);
  }
  return assigned;
}
