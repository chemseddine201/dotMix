/**
 * @dotmix/sync — HTTP Sync Transport
 *
 * Implements wire envelope batching, anti-entropy range pulls, and server
 * session authentication over HTTP with zero external dependencies.
 */

import type { SyncChannel, SyncPacket } from "../types.js";
import type { TransportChannelPrincipal } from "../protocol/types.js";
import {
  decodeWireEnvelope,
  type WireEnvelope,
} from "./envelope.js";
import { createHttpPrincipal } from "./principal.js";
import type { StreamRangeRequest, StreamRangeResponse } from "../protocol/antientropy.js";
import { enforceQueueCap, reportTransportError, runIsolatedListener, type TransportErrorHandler } from "./transport-errors.js";
import { SYNC_PROTOCOL_LIMITS } from "../protocol/limits.js";
import { backoffDelayMilliseconds, DEFAULT_BACKOFF_MAX_MILLISECONDS, type BackoffPolicy } from "./backoff.js";

export interface HttpTransportOptions {
  readonly endpointUrl: string;
  readonly collectionId: string;
  readonly localReplicaId: string;
  readonly serverSessionIdentifier?: string | undefined;
  readonly bearerSessionToken?: string | undefined;
  readonly batchIntervalMilliseconds?: number | undefined;
  readonly customFetchFunction?: typeof fetch | undefined;
  readonly customHeaders?: Record<string, string> | undefined;
  /** Receives a listener that threw or rejected, and failed sends (which are retried). */
  readonly onTransportError?: TransportErrorHandler | undefined;
  /** First retry delay after a failed batch (default 500 ms); it doubles up to retryMaxMilliseconds. */
  readonly retryBaseMilliseconds?: number | undefined;
  /** Longest retry delay (default 30 s). */
  readonly retryMaxMilliseconds?: number | undefined;
  /** Jitter source in [0, 1), for tests (default Math.random). */
  readonly backoffRandom?: (() => number) | undefined;
  /** Most envelopes held while the endpoint is unreachable (default SYNC_PROTOCOL_LIMITS.MAX_OUTBOX_OPS_SOFT_LIMIT). */
  readonly maxQueuedEnvelopes?: number | undefined;
}

export class HttpSyncTransport implements SyncChannel {
  public readonly channelKind = "unicast" as const;
  public readonly collectionId: string;
  public readonly localReplicaId: string;

  private readonly endpointUrl: string;
  private readonly serverSessionIdentifier: string;
  private readonly bearerSessionToken?: string | undefined;
  private readonly batchIntervalMilliseconds: number;
  private readonly performFetch: typeof fetch;
  private readonly customHeaders: Record<string, string>;
  private readonly onTransportError?: TransportErrorHandler | undefined;
  private readonly retryPolicy: BackoffPolicy;
  private retryTimer: unknown = null;
  private failedAttempts = 0;
  private readonly maxQueuedEnvelopes: number;

  private outgoingEnvelopes: WireEnvelope[] = [];
  private batchFlushTimer: unknown = null;
  private isClosed = false;

  private readonly legacyPacketHandlers = new Set<(packet: SyncPacket) => void | Promise<void>>();
  private readonly envelopeListeners = new Set<
    (envelope: WireEnvelope, principal: TransportChannelPrincipal) => Promise<void> | void
  >();

  constructor(options: HttpTransportOptions) {
    this.endpointUrl = options.endpointUrl;
    this.collectionId = options.collectionId;
    this.localReplicaId = options.localReplicaId;
    this.serverSessionIdentifier = options.serverSessionIdentifier ?? `session_${options.localReplicaId}`;
    this.bearerSessionToken = options.bearerSessionToken;
    this.batchIntervalMilliseconds = options.batchIntervalMilliseconds ?? 50;
    this.customHeaders = options.customHeaders ?? {};
    this.onTransportError = options.onTransportError;
    this.maxQueuedEnvelopes = options.maxQueuedEnvelopes ?? SYNC_PROTOCOL_LIMITS.MAX_OUTBOX_OPS_SOFT_LIMIT;
    this.retryPolicy = {
      baseMilliseconds: options.retryBaseMilliseconds ?? 500,
      maxMilliseconds: options.retryMaxMilliseconds ?? DEFAULT_BACKOFF_MAX_MILLISECONDS,
      random: options.backoffRandom,
    };
    this.performFetch =
      options.customFetchFunction ??
      (typeof fetch !== "undefined" ? fetch : (null as unknown as typeof fetch));
  }

  public getPrincipal(): TransportChannelPrincipal {
    return createHttpPrincipal(
      this.serverSessionIdentifier,
      this.localReplicaId,
      this.bearerSessionToken
    );
  }

  public async send(packet: SyncPacket): Promise<void> {
    if (this.isClosed) return;
    // For legacy packets, convert or forward
    await this.postRawJsonPayload(`${this.endpointUrl}/legacy`, packet);
  }

  public async sendEnvelope(envelope: WireEnvelope): Promise<void> {
    if (this.isClosed) return;
    this.outgoingEnvelopes.push(envelope);
    enforceQueueCap(this.outgoingEnvelopes, this.maxQueuedEnvelopes, "http", this.onTransportError);

    // While a retry is pending the envelope waits for it, so an outage is not hammered per send.
    if (!this.batchFlushTimer && !this.retryTimer) {
      this.batchFlushTimer = globalThis.setTimeout(() => {
        this.batchFlushTimer = null;
        void this.flushBatch();
      }, this.batchIntervalMilliseconds);
    }
  }

  public async flushBatch(): Promise<void> {
    if (this.outgoingEnvelopes.length === 0 || this.isClosed || !this.performFetch) {
      return;
    }

    const envelopesToTransmit = this.outgoingEnvelopes.splice(0, this.outgoingEnvelopes.length);

    try {
      const transmissionResult = await this.performFetch(`${this.endpointUrl}/envelope`, {
        method: "POST",
        headers: this.requestHeaders(),
        body: JSON.stringify({ envelopes: envelopesToTransmit }),
      });

      if (transmissionResult.ok) {
        this.failedAttempts = 0;
        const responseData = (await transmissionResult.json()) as { incomingEnvelopes?: unknown[] };
        if (responseData && Array.isArray(responseData.incomingEnvelopes)) {
          this.processIncomingEnvelopes(responseData.incomingEnvelopes);
        }
      } else {
        // Re-queue uncommitted envelopes upon transmission failure
        this.outgoingEnvelopes.unshift(...envelopesToTransmit);
        this.scheduleRetry(`HTTP ${transmissionResult.status}`);
      }
    } catch (networkError) {
      // Re-queue uncommitted envelopes upon network failure
      this.outgoingEnvelopes.unshift(...envelopesToTransmit);
      this.scheduleRetry(undefined, networkError);
    }
  }

  private scheduleRetry(detail: string | undefined, error?: unknown): void {
    // Sends made during the failed request queued behind the re-queued batch.
    enforceQueueCap(this.outgoingEnvelopes, this.maxQueuedEnvelopes, "http", this.onTransportError);
    reportTransportError(this.onTransportError, { code: "SYNC_TRANSPORT_SEND_FAILED", transport: "http", error, detail });
    if (this.isClosed || this.retryTimer) return;
    const delay = backoffDelayMilliseconds(this.failedAttempts, this.retryPolicy);
    this.failedAttempts += 1;
    this.retryTimer = globalThis.setTimeout(() => {
      this.retryTimer = null;
      void this.flushBatch();
    }, delay);
  }

  /** The headers every request carries: content type, session, bearer token, custom headers. */
  private requestHeaders(): Record<string, string> {
    return {
      "Content-Type": "application/json",
      "X-Mix-Session": this.serverSessionIdentifier,
      ...(this.bearerSessionToken ? { Authorization: `Bearer ${this.bearerSessionToken}` } : {}),
      ...this.customHeaders,
    };
  }

  /**
   * Performs an anti-entropy range pull against the remote coordinator.
   */
  public async pullStreamRange(
    rangeRequest: StreamRangeRequest
  ): Promise<StreamRangeResponse | null> {
    if (this.isClosed || !this.performFetch) return null;

    try {
      const rangePullResult = await this.performFetch(`${this.endpointUrl}/range`, {
        method: "POST",
        headers: this.requestHeaders(),
        body: JSON.stringify(rangeRequest),
      });

      if (!rangePullResult.ok) return null;
      const responseJson = (await rangePullResult.json()) as unknown;
      return responseJson as StreamRangeResponse;
    } catch {
      return null;
    }
  }

  public onReceiveEnvelope(
    listener: (envelope: WireEnvelope, principal: TransportChannelPrincipal) => Promise<void> | void
  ): () => void {
    this.envelopeListeners.add(listener);
    return () => {
      this.envelopeListeners.delete(listener);
    };
  }

  public onReceive(handler: (packet: SyncPacket) => void | Promise<void>): () => void {
    this.legacyPacketHandlers.add(handler);
    return () => {
      this.legacyPacketHandlers.delete(handler);
    };
  }

  public close(): void {
    this.isClosed = true;
    if (this.batchFlushTimer) {
      globalThis.clearTimeout(this.batchFlushTimer as ReturnType<typeof setTimeout>);
      this.batchFlushTimer = null;
    }
    if (this.retryTimer) {
      globalThis.clearTimeout(this.retryTimer as ReturnType<typeof setTimeout>);
      this.retryTimer = null;
    }
    this.outgoingEnvelopes = [];
    this.legacyPacketHandlers.clear();
    this.envelopeListeners.clear();
  }

  private processIncomingEnvelopes(rawEnvelopes: unknown[]): void {
    const principal = this.getPrincipal();
    for (const rawEnvelope of rawEnvelopes) {
      const decodeResult = decodeWireEnvelope(rawEnvelope);
      if (decodeResult.ok) {
        for (const listener of this.envelopeListeners) {
          runIsolatedListener(() => listener(decodeResult.value, principal), "http", this.onTransportError);
        }
      }
    }
  }

  private async postRawJsonPayload(targetUrl: string, jsonBody: unknown): Promise<void> {
    if (!this.performFetch) return;
    try {
      await this.performFetch(targetUrl, {
        method: "POST",
        headers: this.requestHeaders(),
        body: JSON.stringify(jsonBody),
      });
    } catch {
      // Suppress background push error
    }
  }
}
