/**
 * @dotmix/sync — Per-entry registers of the legacy ReplicableArray
 *
 * An entry used to be one last-writer-wins register: any newer operation replaced the whole entry,
 * so a concurrent partial update was lost, an update and a delete gave a different result in each
 * arrival order, and an update that arrived before its insert was dropped. Each entry now carries
 * independent registers, each decided by its own newest mutation id:
 *
 * - existence (`deleted`, `existenceId`): set by insert (alive) and delete (gone); updates never
 *   change it, so a delete is not undone by a concurrent update.
 * - position (`indexKey`, `positionId`): set by insert and move.
 * - value: a full write (insert) sets `valueId`; for object values each field written later by an
 *   update keeps its own id in `fieldIds`. A field's id is `fieldIds[field]`, else `valueId`. An
 *   insert replaces the whole value, so a field it leaves out is gone unless a newer update wrote it.
 *
 * Entries stored before this change have none of these fields. Their `mutationId` (the newest
 * operation the old code applied) stands in for every register, which is exactly how the old code
 * compared them, so stored data keeps its meaning. `mutationId` stays the newest id applied.
 * Zero external dependencies.
 */

import type { MutationId } from "../types.js";
import { compareMutationIds } from "./clock.js";
import { UNWRITTEN_MUTATION_ID } from "./unwritten-id.js";

export interface RegisterEntry<T> {
  id: string;
  indexKey: string;
  value: T;
  deleted: boolean;
  mutationId: MutationId;
  existenceId?: MutationId | undefined;
  positionId?: MutationId | undefined;
  valueId?: MutationId | undefined;
  fieldIds?: Record<string, MutationId> | undefined;
}

const newer = (candidate: MutationId, current: MutationId | undefined): boolean =>
  compareMutationIds(candidate, current ?? UNWRITTEN_MUTATION_ID) > 0;

const maxId = (left: MutationId, right: MutationId): MutationId => (compareMutationIds(left, right) >= 0 ? left : right);

export function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An entry for an id this replica has not seen inserted: invisible until an insert arrives. */
export function createPlaceholderEntry<T>(id: string): RegisterEntry<T> {
  return {
    id,
    indexKey: "",
    value: {} as T,
    deleted: true,
    mutationId: UNWRITTEN_MUTATION_ID,
    existenceId: UNWRITTEN_MUTATION_ID,
    positionId: UNWRITTEN_MUTATION_ID,
    valueId: UNWRITTEN_MUTATION_ID,
    fieldIds: {},
  };
}

/** Gives an entry stored before the registers existed explicit register ids (its mutationId). */
export function normalizeEntry<T>(entry: RegisterEntry<T>): RegisterEntry<T> {
  entry.existenceId ??= entry.mutationId;
  entry.positionId ??= entry.mutationId;
  entry.valueId ??= entry.mutationId;
  entry.fieldIds ??= {};
  return entry;
}

function touch<T>(entry: RegisterEntry<T>, id: MutationId): void {
  entry.mutationId = maxId(entry.mutationId, id);
}

export function applyExistence<T>(entry: RegisterEntry<T>, alive: boolean, id: MutationId): boolean {
  if (!newer(id, entry.existenceId)) return false;
  entry.deleted = !alive;
  entry.existenceId = id;
  touch(entry, id);
  return true;
}

export function applyPosition<T>(entry: RegisterEntry<T>, indexKey: string, id: MutationId): boolean {
  if (!newer(id, entry.positionId)) return false;
  entry.indexKey = indexKey;
  entry.positionId = id;
  touch(entry, id);
  return true;
}

/** The id that decides the whole value: the newest of the full write and every field write. */
function wholeValueId<T>(entry: RegisterEntry<T>): MutationId {
  let current = entry.valueId ?? UNWRITTEN_MUTATION_ID;
  for (const fieldId of Object.values(entry.fieldIds ?? {})) current = maxId(current, fieldId);
  return current;
}

/** A full write (insert): replaces the value except fields that a newer update wrote. */
export function applyFullValue<T>(entry: RegisterEntry<T>, value: T, id: MutationId): boolean {
  if (!isRecordValue(value) || !isRecordValue(entry.value)) {
    if (!newer(id, wholeValueId(entry))) return false;
    entry.value = isRecordValue(value) ? ({ ...value } as T) : value;
    entry.valueId = id;
    entry.fieldIds = {};
    touch(entry, id);
    return true;
  }
  if (!newer(id, entry.valueId)) return false;
  const current = entry.value as Record<string, unknown>;
  const fieldIds = entry.fieldIds ?? {};
  const merged: Record<string, unknown> = { ...value };
  const keptFieldIds: Record<string, MutationId> = {};
  for (const [field, fieldId] of Object.entries(fieldIds)) {
    if (compareMutationIds(fieldId, id) > 0) {
      keptFieldIds[field] = fieldId;
      if (field in current) merged[field] = current[field];
    }
  }
  entry.value = merged as T;
  entry.valueId = id;
  entry.fieldIds = keptFieldIds;
  touch(entry, id);
  return true;
}

/** A partial write (update): each field is written only if this id is newer than the field's. */
export function applyPartialValue<T>(entry: RegisterEntry<T>, partial: unknown, id: MutationId): boolean {
  if (!isRecordValue(partial) || !isRecordValue(entry.value)) {
    // Non-object values have no fields: the update replaces the value, as the old code did.
    if (!newer(id, wholeValueId(entry))) return false;
    entry.value = partial as T;
    entry.valueId = id;
    entry.fieldIds = {};
    touch(entry, id);
    return true;
  }
  const current = { ...(entry.value as Record<string, unknown>) };
  const fieldIds = { ...(entry.fieldIds ?? {}) };
  let changed = false;
  for (const [field, fieldValue] of Object.entries(partial)) {
    if (!newer(id, fieldIds[field] ?? entry.valueId)) continue;
    current[field] = fieldValue;
    fieldIds[field] = id;
    changed = true;
  }
  if (!changed) return false;
  entry.value = current as T;
  entry.fieldIds = fieldIds;
  touch(entry, id);
  return true;
}

/** Merges another replica's copy of the same entry, register by register. */
export function mergeEntry<T>(local: RegisterEntry<T>, remote: RegisterEntry<T>): boolean {
  const incoming = normalizeEntry({ ...remote, fieldIds: { ...(remote.fieldIds ?? {}) } });
  let changed = applyExistence(local, !incoming.deleted, incoming.existenceId ?? incoming.mutationId);
  changed = applyPosition(local, incoming.indexKey, incoming.positionId ?? incoming.mutationId) || changed;
  const remoteBase = isRecordValue(incoming.value) ? { ...incoming.value } : incoming.value;
  if (isRecordValue(remoteBase)) {
    // The remote base value without the fields that its newer field writes carry separately.
    for (const field of Object.keys(incoming.fieldIds ?? {})) delete (remoteBase as Record<string, unknown>)[field];
  }
  changed = applyFullValue(local, remoteBase as T, incoming.valueId ?? incoming.mutationId) || changed;
  if (isRecordValue(incoming.value)) {
    for (const [field, fieldId] of Object.entries(incoming.fieldIds ?? {})) {
      const fieldValue = (incoming.value as Record<string, unknown>)[field];
      changed = applyPartialValue(local, { [field]: fieldValue }, fieldId) || changed;
    }
  }
  return changed;
}

/** A copy of an entry's registers, for undoing one local operation later. */
export function snapshotEntry<T>(entry: RegisterEntry<T> | undefined, id: string): RegisterEntry<T> {
  const source = entry ? normalizeEntry(entry) : createPlaceholderEntry<T>(id);
  return JSON.parse(JSON.stringify(source)) as RegisterEntry<T>;
}

/**
 * Undoes one local operation: every register that this operation still owns (its id is
 * `operationId`) goes back to its value before the operation; registers that a later operation,
 * local or remote, has written since are left alone.
 */
export function undoOperation<T>(entry: RegisterEntry<T>, before: RegisterEntry<T>, operationId: MutationId): boolean {
  const owns = (registerId: MutationId | undefined): boolean =>
    registerId !== undefined && compareMutationIds(registerId, operationId) === 0;
  let changed = false;
  if (owns(entry.existenceId)) {
    entry.deleted = before.deleted;
    entry.existenceId = before.existenceId;
    changed = true;
  }
  if (owns(entry.positionId)) {
    entry.indexKey = before.indexKey;
    entry.positionId = before.positionId;
    changed = true;
  }
  if (owns(entry.valueId)) {
    // Restore the previous full value, then keep the fields written after this operation.
    const later = Object.entries(entry.fieldIds ?? {}).filter(([, fieldId]) => !owns(fieldId));
    const current = isRecordValue(entry.value) ? (entry.value as Record<string, unknown>) : {};
    entry.value = isRecordValue(before.value) ? ({ ...before.value } as T) : before.value;
    entry.valueId = before.valueId;
    entry.fieldIds = { ...(before.fieldIds ?? {}) };
    if (isRecordValue(entry.value)) {
      for (const [field, fieldId] of later) {
        (entry.value as Record<string, unknown>)[field] = current[field];
        entry.fieldIds[field] = fieldId;
      }
    }
    changed = true;
  } else if (isRecordValue(entry.value)) {
    const value = entry.value as Record<string, unknown>;
    const fieldIds = entry.fieldIds ?? {};
    for (const [field, fieldId] of Object.entries(fieldIds)) {
      if (!owns(fieldId)) continue;
      const previousValue = isRecordValue(before.value) ? (before.value as Record<string, unknown>) : {};
      if (field in previousValue) value[field] = previousValue[field];
      else delete value[field];
      const previousId = before.fieldIds?.[field];
      if (previousId) fieldIds[field] = previousId;
      else delete fieldIds[field];
      changed = true;
    }
  }
  return changed;
}
