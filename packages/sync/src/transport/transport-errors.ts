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
  | "SYNC_TRANSPORT_SEND_FAILED";

export interface TransportErrorEvent {
  readonly code: TransportErrorCode;
  readonly transport: "http" | "websocket" | "broadcast";
  readonly error?: unknown;
  readonly detail?: string | undefined;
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
