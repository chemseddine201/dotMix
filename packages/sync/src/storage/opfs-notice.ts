/**
 * @dotmix/sync — Console notices for driver "opfs" (SY-8)
 *
 * The replicated engine has no OPFS store yet. Without an explicit engine, driver "opfs" selects
 * the legacy engine, and engine "replicated" with driver "opfs" keeps data in memory only. Both
 * used to happen silently. Zero external dependencies.
 */

/** Warns when driver "opfs" picked the legacy engine because no engine was named. */
export function warnImplicitLegacyOpfs(kind: "syncCollection" | "syncSignal", key: string | undefined): void {
  console.warn(
    `@dotmix/sync: ${kind}("${key ?? ""}") with driver "opfs" runs on the legacy engine, which has known ` +
      'convergence defects (docs/sync/api.md). Use driver "indexeddb" for the replicated engine, or pass ' +
      'engine: "legacy" to choose the legacy engine explicitly.'
  );
}

/** Warns that a replicated collection on driver "opfs" is not persisted. */
export function warnReplicatedOpfsNotPersisted(key: string): void {
  console.warn(
    `@dotmix/sync: "${key}" uses engine "replicated" with driver "opfs" (SYNC_OPFS_NOT_SUPPORTED): the replicated ` +
      'engine has no OPFS store yet, so its data is kept in memory and not persisted. Use driver "indexeddb".'
  );
}
