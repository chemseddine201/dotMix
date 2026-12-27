/**
 * @dotmix/sync — Total order and position keys for the legacy ReplicableArray
 *
 * Entries are ordered by a composite string: the entry's index key, "!", then a tie token built
 * from the mutation id that set the position (timestamp, client id, sequence, each encoded so that
 * string order equals compareMutationIds order). Every replica that applied the same operations
 * computes the same composite for every entry, so the order converges even when two replicas
 * chose the same index key for concurrent inserts.
 *
 * For stored data written before this order existed, the tie token falls back to the entry's
 * mutationId, which is exactly the old tie-break (index key, then compareMutationIds), so a stored
 * collection shows the same order as before.
 *
 * New keys are plain fractional keys (crdt/fractional.ts) whenever such a key lands strictly
 * between the neighbours' composites. When the neighbours share an index key (the case the plain
 * generator throws on), the key is derived from the lower neighbour's composite instead.
 * Zero external dependencies.
 */

import type { MutationId } from "../types.js";
import { generateKeyBetween } from "./fractional.js";

/** Lower than every character used in fractional keys and tie tokens. */
const COMPOSITE_SEPARATOR = "!";

function encodeClientId(clientId: string): string {
  let encoded = "";
  for (let index = 0; index < clientId.length; index += 1) {
    encoded += clientId.charCodeAt(index).toString(16).padStart(4, "0");
  }
  return encoded;
}

function encodeNumber(value: number, width: number): string {
  // Negative values only occur in the "never written" id; they sort first.
  if (value < 0) return "".padStart(width, "0");
  return Math.floor(value).toString().padStart(width, "0");
}

/** A string whose order equals compareMutationIds order. */
export function tieToken(id: MutationId): string {
  return (
    encodeNumber(id.timestamp + 1, 17) +
    encodeClientId(id.clientId) +
    COMPOSITE_SEPARATOR +
    encodeNumber(id.sequence + 1, 13)
  );
}

export interface OrderedEntry {
  readonly indexKey: string;
  readonly mutationId: MutationId;
  readonly positionId?: MutationId | undefined;
}

export function compositeKey(entry: OrderedEntry): string {
  return entry.indexKey + COMPOSITE_SEPARATOR + tieToken(entry.positionId ?? entry.mutationId);
}

export function compareByPosition(left: OrderedEntry, right: OrderedEntry): number {
  const leftKey = compositeKey(left);
  const rightKey = compositeKey(right);
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

function plainCandidate(previous: OrderedEntry | null, next: OrderedEntry | null): string | null {
  try {
    return generateKeyBetween(previous?.indexKey ?? null, next?.indexKey ?? null);
  } catch {
    return null; // equal or inverted neighbour keys
  }
}

/** A string strictly below `upper` that is not a prefix of it, appended to `prefix`. */
function below(prefix: string, upper: string): string {
  for (let index = 0; index < upper.length; index += 1) {
    const code = upper.charCodeAt(index);
    if (code > 1) return prefix + upper.slice(0, index) + String.fromCharCode(Math.max(1, code - 1));
  }
  throw new Error(`[sync] no position key fits below ${JSON.stringify(upper)}`);
}

function fits(candidate: string, ownToken: string, lower: string | null, upper: string | null): boolean {
  const composite = candidate + COMPOSITE_SEPARATOR + ownToken;
  return (lower === null || composite > lower) && (upper === null || composite < upper);
}

/**
 * An index key that places an entry whose position is set by `ownId` strictly between the two
 * neighbours (either may be null for an end of the list).
 */
export function keyBetweenEntries(previous: OrderedEntry | null, next: OrderedEntry | null, ownId: MutationId): string {
  const ownToken = tieToken(ownId);
  const lower = previous ? compositeKey(previous) : null;
  const upper = next ? compositeKey(next) : null;

  const plain = plainCandidate(previous, next);
  if (plain !== null && fits(plain, ownToken, lower, upper)) return plain;

  let candidate: string;
  if (lower === null) {
    candidate = below("", upper ?? "a");
  } else if (upper === null || !upper.startsWith(lower)) {
    // Any extension of the lower composite stays below an upper composite it is not a prefix of.
    candidate = lower + "V";
  } else {
    candidate = below(lower, upper.slice(lower.length));
  }
  if (!fits(candidate, ownToken, lower, upper)) {
    throw new Error(`[sync] position key ${JSON.stringify(candidate)} does not fit between neighbours`);
  }
  return candidate;
}
