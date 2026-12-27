/**
 * @dotmix/sync — Storage value cloning
 *
 * Single home for the defensive clone used by the storage backends:
 * structuredClone where possible, JSON round-trip as fallback.
 * Zero external dependencies.
 */

export function safeClone<T>(itemToClone: T): T {
  try {
    return structuredClone(itemToClone);
  } catch {
    return JSON.parse(JSON.stringify(itemToClone)) as T;
  }
}
