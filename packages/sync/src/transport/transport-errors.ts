/**
 * @dotmix/sync — Transport error reporting
 *
 * Transports keep a failing listener away from the other listeners and from the process (a
 * rejected listener promise must not become an unhandled rejection), but a failure kept inside the
 * transport was invisible. Each transport takes an optional onTransportError callback that
 * receives these events. Zero external dependencies.
 */

export type TransportErrorCode =
  /** An envelope listener or legacy packet handler threw or rejected. */
  | "SYNC_TRANSPORT_LISTENER_FAILED"
  /** A send failed; the envelopes stay queued and a retry is scheduled. */
  | "SYNC_TRANSPORT_SEND_FAILED"
  /**
   * The outgoing queue reached its cap and its oldest entries were dropped. The operations stay in
   * the replica's durable outbox and journal; peers get them back through range pulls.
   */
  | "SYNC_TRANSPORT_QUEUE_OVERFLOW";

export interface TransportErrorEvent {
  readonly code: TransportErrorCode;
  readonly transport: "http" | "websocket" | "broadcast";
  readonly error?: unknown;
  readonly detail?: string | undefined;
  /** For SYNC_TRANSPORT_QUEUE_OVERFLOW: how many queued entries were dropped. */
  readonly dropped?: number | undefined;
}

export type TransportErrorHandler = (event: TransportErrorEvent) => void;

/** Calls the handler; a handler that throws is ignored, as a listener would be. */
export function reportTransportError(handler: TransportErrorHandler | undefined, event: TransportErrorEvent): void {
  if (!handler) return;
  try {
    handler(event);
  } catch {
    // The error hook must not break delivery.
  }
}

/** Keeps at most `cap` entries, dropping the oldest; returns how many were dropped. */
export function trimQueueToCap<T>(queue: T[], cap: number): number {
  const excess = queue.length - Math.max(1, cap);
  if (excess <= 0) return 0;
  queue.splice(0, excess);
  return excess;
}

/** Trims the queue and reports an overflow, if any. */
export function enforceQueueCap<T>(
  queue: T[],
  cap: number,
  transport: TransportErrorEvent["transport"],
  handler: TransportErrorHandler | undefined
): void {
  const dropped = trimQueueToCap(queue, cap);
  if (dropped > 0) {
    reportTransportError(handler, {
      code: "SYNC_TRANSPORT_QUEUE_OVERFLOW", transport, dropped, detail: `outgoing queue capped at ${cap}`,
    });
  }
}

/**
 * Runs one listener with the transport's isolation: a synchronous throw or a rejected promise is
 * reported and goes no further.
 */
export function runIsolatedListener(
  invoke: () => unknown,
  transport: TransportErrorEvent["transport"],
  handler: TransportErrorHandler | undefined
): void {
  const report = (error: unknown): void =>
    reportTransportError(handler, { code: "SYNC_TRANSPORT_LISTENER_FAILED", transport, error });
  try {
    void Promise.resolve(invoke()).catch(report);
  } catch (error) {
    report(error);
  }
}
