/**
 * @dotmix/sync — Reconnect and retry backoff
 *
 * Exponential backoff with equal jitter: step n waits between half and all of
 * min(max, base * 2^n), so many clients that failed together do not retry together.
 * Zero external dependencies.
 */

export interface BackoffPolicy {
  readonly baseMilliseconds: number;
  readonly maxMilliseconds: number;
  /** A number in [0, 1); Math.random by default. */
  readonly random?: (() => number) | undefined;
}

export const DEFAULT_BACKOFF_MAX_MILLISECONDS = 30_000;

/** The delay before retry number `attempt` (0 for the first retry). */
export function backoffDelayMilliseconds(attempt: number, policy: BackoffPolicy): number {
  const step = Math.min(policy.maxMilliseconds, policy.baseMilliseconds * 2 ** Math.max(0, attempt));
  const random = policy.random ?? Math.random;
  return Math.round(step / 2 + (random() * step) / 2);
}
