/**
 * @dotmix/sync — Protocol primitives: hashing, key formatting and ordering of causal dots and Lamport stamps,
 * and the canonical value encoding used by the replicated state (moved verbatim from apply.ts).
 */

import { sha256 } from "./sha256.js";
import type { CausalDot, LamportStamp } from "./types.js";

export function sha256Hex(utf8Str: string): string {
  const bytes = sha256(utf8Str);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b !== undefined) {
      hex += b.toString(16).padStart(2, "0");
    }
  }
  return hex;
}

export function toIncarnationId(dot: CausalDot): string {
  return `${dot.epochNumber}:${dot.replicaId}:${dot.sequence}`;
}

export function toOriginStreamKey(epochNumber: number, replicaId: string): string {
  return `${epochNumber}:${replicaId}`;
}

export function toOperationKey(collectionId: string, dot: CausalDot): string {
  return `${collectionId}:${dot.epochNumber}:${dot.replicaId}:${dot.sequence}`;
}

export function canonicalizeValue(targetValue: unknown): string {
  if (targetValue === null || targetValue === undefined) return "null";
  const targetType = typeof targetValue;
  if (targetType === "boolean") return targetValue ? "true" : "false";
  if (targetType === "number") {
    if (!Number.isFinite(targetValue as number)) {
      throw new Error("SYNC_NON_CANONICAL_VALUE: Non-finite number encountered");
    }
    return JSON.stringify(targetValue);
  }
  if (targetType === "string") return JSON.stringify(targetValue);
  if (Array.isArray(targetValue)) {
    return "[" + (targetValue as unknown[]).map(canonicalizeValue).join(",") + "]";
  }
  if (targetType === "object") {
    const objectRecord = targetValue as Record<string, unknown>;
    const sortedKeys = Object.keys(objectRecord)
      .filter((recordKey) => objectRecord[recordKey] !== undefined)
      .sort();
    return "{" + sortedKeys.map((recordKey) => JSON.stringify(recordKey) + ":" + canonicalizeValue(objectRecord[recordKey])).join(",") + "}";
  }
  throw new Error(`SYNC_NON_CANONICAL_VALUE: Unsupported value type: ${targetType}`);
}

export function compareCausalDots(a: CausalDot, b: CausalDot): number {
  if (a.epochNumber !== b.epochNumber) return a.epochNumber - b.epochNumber;
  if (a.replicaId !== b.replicaId) return a.replicaId < b.replicaId ? -1 : 1;
  return a.sequence - b.sequence;
}

export function areDotsEqual(a: CausalDot, b: CausalDot): boolean {
  return a.epochNumber === b.epochNumber && a.replicaId === b.replicaId && a.sequence === b.sequence;
}

export function compareLamportStamps(a: LamportStamp, b: LamportStamp): number {
  if (a.lamport !== b.lamport) return a.lamport - b.lamport;
  if (a.epochNumber !== b.epochNumber) return a.epochNumber - b.epochNumber;
  if (a.replicaId !== b.replicaId) return a.replicaId < b.replicaId ? -1 : 1;
  return a.sequence - b.sequence;
}
