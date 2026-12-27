/**
 * @dotmix/sync — CRDT State Join Semilattice, Register Resolution & Array Materialization
 */

import {
  sha256Hex,
  toIncarnationId,
  canonicalizeValue,
  compareCausalDots,
  areDotsEqual,
  compareLamportStamps,
} from "../primitives.js";
import { validateEntrySize } from "./quarantine.js";
import { classifyCausalDependency } from "./dependency.js";
import type {
  CausalDot,
  LamportStamp,
  FieldValueRegister,
  PositionRegister,
  EntryStateRecord,
  InTransactionContext,
  ReplicableOperation,
  OperationApplyResult,
} from "../types.js";

export type {
  CausalDot,
  LamportStamp,
  FieldValueRegister,
  PositionRegister,
  EntryStateRecord,
  OperationApplyResult,
};

export * from "../primitives.js";

export function normalizeAndBoundDeleteDots(dots: readonly CausalDot[]): readonly CausalDot[] {
  const byReplica = new Map<string, CausalDot>();
  for (const d of dots) {
    const existing = byReplica.get(d.replicaId);
    if (!existing || compareCausalDots(d, existing) < 0) {
      byReplica.set(d.replicaId, d);
    }
  }
  return [...byReplica.values()].sort(compareCausalDots).slice(0, 64);
}

export function joinFieldRegister(
  a: FieldValueRegister | undefined,
  b: FieldValueRegister | undefined
): FieldValueRegister {
  if (!a && !b) throw new Error("Both field registers undefined");
  if (!a) return b!;
  if (!b) return a;
  const cmp = compareLamportStamps(a.stamp, b.stamp);
  if (cmp > 0) return a;
  if (cmp < 0) return b;
  const cA = canonicalizeValue(a.value);
  const cB = canonicalizeValue(b.value);
  return cA >= cB ? a : b;
}

export function joinPositionRegister(a: PositionRegister, b: PositionRegister): PositionRegister {
  const cmp = compareLamportStamps(a.stamp, b.stamp);
  if (cmp > 0) return a;
  if (cmp < 0) return b;
  return a.indexKey <= b.indexKey ? a : b;
}

export function joinIncarnationStates(a: EntryStateRecord, b: EntryStateRecord): EntryStateRecord {
  if (!areDotsEqual(a.targetBirthDot, b.targetBirthDot)) {
    throw new Error(
      `Cannot join entries with different targetBirthDots: ${JSON.stringify(a.targetBirthDot)} vs ${JSON.stringify(b.targetBirthDot)}`
    );
  }

  const deleted = a.deleted || b.deleted;
  const deleteDots = normalizeAndBoundDeleteDots([...a.deleteDots, ...b.deleteDots]);
  const pos = joinPositionRegister(a.pos, b.pos);

  const fields: Record<string, FieldValueRegister> = {};
  const allFieldKeys = new Set([...Object.keys(a.fields), ...Object.keys(b.fields)]);
  for (const k of allFieldKeys) {
    fields[k] = joinFieldRegister(a.fields[k], b.fields[k]);
  }

  return {
    targetBirthDot: a.targetBirthDot,
    externalId: a.externalId,
    pos,
    fields,
    deleted,
    deleteDots,
  };
}

export function applyOperationToState(
  ctx: InTransactionContext,
  op: ReplicableOperation,
  isRemote: boolean
): OperationApplyResult {
  const { entriesState } = ctx;

  switch (op.kind) {
    case "insert": {
      const incKey = toIncarnationId(op.opDot);
      if (entriesState.has(incKey)) {
        return {
          ok: false,
          code: "SYNC_STATE_TARGET_EQUIVOCATION",
          detail: `Insert dot ${incKey} already exists in entriesState`,
        };
      }

      const fieldRegisters: EntryStateRecord["fields"] = {};
      for (const [k, v] of Object.entries(op.initialFields)) {
        fieldRegisters[k] = { value: v, stamp: op.stamp, present: true };
      }

      const newEntry: EntryStateRecord = {
        targetBirthDot: op.opDot,
        externalId: op.externalId,
        pos: {
          indexKey: op.indexKey,
          stamp: op.stamp,
          leftNeighbor: op.leftNeighborIncarnation,
          rightNeighbor: op.rightNeighborIncarnation,
        },
        fields: fieldRegisters,
        deleted: false,
        deleteDots: [],
      };

      const sizeCheck = validateEntrySize(newEntry);
      if (!sizeCheck.ok) return sizeCheck;

      entriesState.set(incKey, newEntry);
      return { ok: true, disposition: "APPLIED" };
    }

    case "update": {
      const incKey = toIncarnationId(op.targetIncarnation);
      const entry = entriesState.get(incKey);

      if (!entry) {
        return classifyCausalDependency(ctx, op, isRemote);
      }

      const candidateFields: EntryStateRecord["fields"] = {};
      for (const [k, reg] of Object.entries(entry.fields)) {
        candidateFields[k] = { ...reg };
      }
      const candidateEntry: EntryStateRecord = {
        ...entry,
        fields: candidateFields,
      };

      for (const [k, v] of Object.entries(op.partialFields)) {
        const incomingReg: FieldValueRegister = { value: v, stamp: op.stamp, present: true };
        candidateEntry.fields[k] = joinFieldRegister(candidateEntry.fields[k], incomingReg);
      }
      for (const k of op.removedFields) {
        const incomingReg: FieldValueRegister = { value: null, stamp: op.stamp, present: false };
        candidateEntry.fields[k] = joinFieldRegister(candidateEntry.fields[k], incomingReg);
      }

      const sizeCheck = validateEntrySize(candidateEntry);
      if (!sizeCheck.ok) return sizeCheck;

      entriesState.set(incKey, candidateEntry);
      return { ok: true, disposition: "APPLIED" };
    }

    case "move": {
      const incKey = toIncarnationId(op.targetIncarnation);
      const entry = entriesState.get(incKey);

      if (!entry) {
        return classifyCausalDependency(ctx, op, isRemote);
      }

      const candidateEntry: EntryStateRecord = {
        ...entry,
        pos: { ...entry.pos },
      };
      const incomingPos: PositionRegister = {
        indexKey: op.newIndexKey,
        stamp: op.stamp,
        leftNeighbor: op.leftNeighborIncarnation,
        rightNeighbor: op.rightNeighborIncarnation,
      };
      candidateEntry.pos = joinPositionRegister(candidateEntry.pos, incomingPos);
      const sizeCheck = validateEntrySize(candidateEntry);
      if (!sizeCheck.ok) return sizeCheck;

      entriesState.set(incKey, candidateEntry);
      return { ok: true, disposition: "APPLIED" };
    }

    case "delete": {
      const incKey = toIncarnationId(op.targetIncarnation);
      const entry = entriesState.get(incKey);

      if (!entry) {
        return classifyCausalDependency(ctx, op, isRemote);
      }

      const candidateEntry: EntryStateRecord = {
        ...entry,
        deleted: true,
        deleteDots: normalizeAndBoundDeleteDots([...entry.deleteDots, op.opDot]),
      };
      const sizeCheck = validateEntrySize(candidateEntry);
      if (!sizeCheck.ok) return sizeCheck;

      entriesState.set(incKey, candidateEntry);
      return { ok: true, disposition: "APPLIED" };
    }

    case "clear": {
      const candidateModified = new Map<string, EntryStateRecord>();
      for (const targetDot of op.targetIncarnations) {
        const incKey = toIncarnationId(targetDot);
        const entry = entriesState.get(incKey);
        if (entry) {
          const candidateEntry: EntryStateRecord = {
            ...entry,
            deleted: true,
            deleteDots: normalizeAndBoundDeleteDots([...entry.deleteDots, op.opDot]),
          };
          const sizeCheck = validateEntrySize(candidateEntry);
          if (!sizeCheck.ok) return sizeCheck;
          candidateModified.set(incKey, candidateEntry);
        }
      }
      for (const [incKey, modified] of candidateModified) {
        entriesState.set(incKey, modified);
      }
      return { ok: true, disposition: "APPLIED" };
    }
  }
}

export interface MaterializedCollectionView<T = Record<string, unknown>> {
  readonly items: readonly T[];
  readonly totalCount: number;
  readonly conflictedDuplicateExternalIds: readonly string[];
}

export function materializeVisibleArray<T = Record<string, unknown>>(
  entriesState: Map<string, EntryStateRecord>
): MaterializedCollectionView<T> {
  const visibleEntries: EntryStateRecord[] = [];
  const seenExternalIds = new Set<string>();
  const duplicateExternalIds = new Set<string>();

  for (const entry of entriesState.values()) {
    if (!entry.deleted && entry.targetBirthDot.epochNumber >= 1) {
      visibleEntries.push(entry);
      if (entry.externalId) {
        if (seenExternalIds.has(entry.externalId)) {
          duplicateExternalIds.add(entry.externalId);
        } else {
          seenExternalIds.add(entry.externalId);
        }
      }
    }
  }

  visibleEntries.sort((a, b) => {
    if (a.pos.indexKey !== b.pos.indexKey) {
      return a.pos.indexKey < b.pos.indexKey ? -1 : 1;
    }
    const stampCmp = compareLamportStamps(a.pos.stamp, b.pos.stamp);
    if (stampCmp !== 0) return stampCmp;
    return compareCausalDots(a.targetBirthDot, b.targetBirthDot);
  });

  const items = visibleEntries.map((entry) => {
    const objectRecord: Record<string, unknown> = { id: entry.externalId };
    const sortedFieldKeys = Object.keys(entry.fields).sort();
    for (const fieldKey of sortedFieldKeys) {
      const fieldRegister = entry.fields[fieldKey];
      if (fieldRegister && fieldRegister.present) {
        objectRecord[fieldKey] = fieldRegister.value;
      }
    }
    return objectRecord as T;
  });

  return {
    items,
    totalCount: items.length,
    conflictedDuplicateExternalIds: [...duplicateExternalIds].sort(),
  };
}

export function visibleDigest(entriesState: Map<string, EntryStateRecord>): string {
  const visible = materializeVisibleArray(entriesState);
  return sha256Hex(canonicalizeValue(visible.items));
}

export function entriesDigest(entriesState: Map<string, EntryStateRecord>): string {
  const sorted = [...entriesState.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return sha256Hex(canonicalizeValue(sorted));
}