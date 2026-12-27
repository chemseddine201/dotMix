/**
 * @dotmix/sync — WebSocket Sync Transport
 *
 * Implements real-time duplex wire envelope streaming, handshake authentication,
 * and automatic anti-entropy range pull upon reconnect with zero external dependencies.
 */

import type { SyncChannel, SyncPacket } from "../types.js";
import type { TransportChannelPrincipal } from "../protocol/types.js";
import {
  createWireEnvelope,
  decodeWireEnvelope,
  type WireEnvelope,
} from "./envelope.js";
import { createWebSocketPrincipal } from "./principal.js";
import type { StreamRangeRequest } from "../protocol/antientropy.js";
import { enforceQueueCap, runIsolatedListener, type TransportErrorHandler } from "./transport-errors.js";
import { SYNC_PROTOCOL_LIMITS } from "../protocol/limits.js";
import { backoffDelayMilliseconds, DEFAULT_BACKOFF_MAX_MILLISECONDS, type BackoffPolicy } from "./backoff.js";

export interface WebSocketTransportOptions {
  readonly serverWebSocketUrl?: string | undefined;
  readonly url?: string | undefined;
  readonly collectionId?: string | undefined;
  readonly localReplicaId?: string | undefined;
  readonly connectionIdentifier?: string | undefined;
  readonly reconnectIntervalMilliseconds?: number | undefined;
  readonly reconnectIntervalMs?: number | undefined;
  /** Longest reconnect delay (default 30 s): the delay doubles from the interval up to this. */
  readonly reconnectMaxMilliseconds?: number | undefined;
  /** Jitter source in [0, 1), for tests (default Math.random). */
  readonly backoffRandom?: (() => number) | undefined;
  /** Most envelopes (and, separately, packets) held while disconnected (default SYNC_PROTOCOL_LIMITS.MAX_OUTBOX_OPS_SOFT_LIMIT). */
  readonly maxQueuedEnvelopes?: number | undefined;
  readonly handshakeToken?: string | undefined;
  readonly getResumeRangeRequests?: (() => StreamRangeRequest[]) | undefined;
  readonly webSocketFactory?: ((targetUrl: string) => WebSocket) | undefined;
  /** Receives a listener that threw or rejected (the other listeners still run). */
  readonly onTransportError?: TransportErrorHandler | undefined;
}

export class AuthenticatedWebSocketTransport implements SyncChannel {
  public readonly channelKind = "unicast" as const;
  public readonly collectionId: string;
  public readonly localReplicaId: string;

  private readonly serverWebSocketUrl: string;
  private readonly connectionIdentifier: string;
  private readonly reconnectIntervalMilliseconds: number;
  private readonly handshakeToken?: string | undefined;
  private readonly getResumeRangeRequests?: (() => StreamRangeRequest[]) | undefined;
  private readonly webSocketFactory?: ((targetUrl: string) => WebSocket) | undefined;
  private readonly onTransportError?: TransportErrorHandler | undefined;
  private readonly reconnectPolicy: BackoffPolicy;
  private reconnectAttempts = 0;
  private readonly maxQueuedEnvelopes: number;

  private activeWebSocket: WebSocket | null = null;
  private outgoingEnvelopeQueue: WireEnvelope[] = [];
  private outgoingPacketQueue: SyncPacket[] = [];
  private reconnectTimer: unknown = null;
  private isClosed = false;
  private isHandshakeComplete = false;

  private readonly legacyPacketHandlers = new Set<(packet: SyncPacket) => void | Promise<void>>();
  private readonly envelopeListeners = new Set<
    (envelope: WireEnvelope, principal: TransportChannelPrincipal) => Promise<void> | void
  >();

  constructor(options: WebSocketTransportOptions) {
    this.serverWebSocketUrl = options.serverWebSocketUrl ?? options.url ?? "";
    this.collectionId = options.collectionId ?? "default";
    this.localReplicaId = options.localReplicaId ?? `anon_${Date.now()}`;
    this.connectionIdentifier =
      options.connectionIdentifier ?? `ws_${this.localReplicaId}_${Date.now()}`;
    this.reconnectIntervalMilliseconds =
      options.reconnectIntervalMilliseconds ?? options.reconnectIntervalMs ?? 1000;
    this.handshakeToken = options.handshakeToken;
    this.getResumeRangeRequests = options.getResumeRangeRequests;
    this.webSocketFactory = options.webSocketFactory;
    this.onTransportError = options.onTransportError;
    this.maxQueuedEnvelopes = options.maxQueuedEnvelopes ?? SYNC_PROTOCOL_LIMITS.MAX_OUTBOX_OPS_SOFT_LIMIT;
    this.reconnectPolicy = {
      baseMilliseconds: this.reconnectIntervalMilliseconds,
      maxMilliseconds: options.reconnectMaxMilliseconds ?? DEFAULT_BACKOFF_MAX_MILLISECONDS,
      random: options.backoffRandom,
    };

    this.setupSocket();
  }

  public getPrincipal(): TransportChannelPrincipal {
    return createWebSocketPrincipal(
      this.connectionIdentifier,
      this.localReplicaId,
      this.isHandshakeComplete
    );
  }

  public async send(packet: SyncPacket): Promise<void> {
    if (this.isClosed) return;
    if (this.activeWebSocket && this.activeWebSocket.readyState === WebSocket.OPEN) {
      this.activeWebSocket.send(JSON.stringify(packet));
    } else {
      this.outgoingPacketQueue.push(packet);
      enforceQueueCap(this.outgoingPacketQueue, this.maxQueuedEnvelopes, "websocket", this.onTransportError);
    }
  }

  public async sendEnvelope(envelope: WireEnvelope): Promise<void> {
    if (this.isClosed) return;

    if (
      this.activeWebSocket &&
      this.activeWebSocket.readyState === WebSocket.OPEN &&
      this.isHandshakeComplete
    ) {
      this.activeWebSocket.send(JSON.stringify(envelope));
    } else {
      this.outgoingEnvelopeQueue.push(envelope);
      enforceQueueCap(this.outgoingEnvelopeQueue, this.maxQueuedEnvelopes, "websocket", this.onTransportError);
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
    if (this.reconnectTimer) {
      globalThis.clearTimeout(this.reconnectTimer as ReturnType<typeof setTimeout>);
      this.reconnectTimer = null;
    }
    if (this.activeWebSocket) {
      this.activeWebSocket.close();
      this.activeWebSocket = null;
    }
    this.outgoingEnvelopeQueue = [];
    this.outgoingPacketQueue = [];
    this.legacyPacketHandlers.clear();
    this.envelopeListeners.clear();
  }

  private setupSocket(): void {
    if (this.isClosed) return;

    try {
      if (this.webSocketFactory) {
        this.activeWebSocket = this.webSocketFactory(this.serverWebSocketUrl);
      } else if (typeof WebSocket !== "undefined") {
        this.activeWebSocket = new WebSocket(this.serverWebSocketUrl);
      } else {
        return;
      }

      this.activeWebSocket.onopen = () => {
        this.handleSocketOpen();
      };

      this.activeWebSocket.onmessage = (messageEvent: MessageEvent<unknown>) => {
        this.handleSocketMessage(messageEvent.data);
      };

      this.activeWebSocket.onclose = () => {
        this.handleSocketClose();
      };

      this.activeWebSocket.onerror = () => {
        // Handled through close event
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  private handleSocketOpen(): void {
    this.reconnectAttempts = 0;
    if (this.handshakeToken) {
      const handshakeEnvelope = createWireEnvelope(
        "serverAck",
        this.collectionId,
        this.localReplicaId,
        {
          serverTimestamp: Date.now(),
          originStreamKey: this.connectionIdentifier,
        },
        this.handshakeToken
      );

      if (this.activeWebSocket && this.activeWebSocket.readyState === WebSocket.OPEN) {
        this.activeWebSocket.send(JSON.stringify(handshakeEnvelope));
        this.isHandshakeComplete = true;
      }
    } else {
      this.isHandshakeComplete = true;
    }

    if (this.activeWebSocket && this.activeWebSocket.readyState === WebSocket.OPEN) {
      // Reconnect resumes through anti-entropy range pull
      if (this.getResumeRangeRequests) {
        try {
          const rangeRequests = this.getResumeRangeRequests();
          for (const rangeRequest of rangeRequests) {
            const rangeEnvelope = createWireEnvelope(
              "rangeRequest",
              this.collectionId,
              this.localReplicaId,
              rangeRequest
            );
            this.activeWebSocket.send(JSON.stringify(rangeEnvelope));
          }
        } catch {
          // Suppress resume range request errors
        }
      }

      // Flush queued envelopes
      while (
        this.outgoingEnvelopeQueue.length > 0 &&
        this.activeWebSocket.readyState === WebSocket.OPEN
      ) {
        const queuedEnvelope = this.outgoingEnvelopeQueue.shift();
        if (queuedEnvelope) {
          this.activeWebSocket.send(JSON.stringify(queuedEnvelope));
        }
      }

      // Flush queued packets
      while (
        this.outgoingPacketQueue.length > 0 &&
        this.activeWebSocket.readyState === WebSocket.OPEN
      ) {
        const queuedPacket = this.outgoingPacketQueue.shift();
        if (queuedPacket) {
          this.activeWebSocket.send(JSON.stringify(queuedPacket));
        }
      }
    }
  }

  private handleSocketMessage(messageData: unknown): void {
    if (!messageData) return;

    try {
      const parsedJson =
        typeof messageData === "string" ? (JSON.parse(messageData) as unknown) : messageData;

      const decodeResult = decodeWireEnvelope(parsedJson);
      if (decodeResult.ok) {
        const principal = this.getPrincipal();
        for (const listener of this.envelopeListeners) {
          runIsolatedListener(() => listener(decodeResult.value, principal), "websocket", this.onTransportError);
        }
        return;
      }

      // Check legacy packet format
      const candidatePacket = parsedJson as Partial<SyncPacket>;
      if (Array.isArray(candidatePacket.mutations) || Array.isArray(candidatePacket.acks)) {
        for (const handler of this.legacyPacketHandlers) {
          runIsolatedListener(() => handler(parsedJson as SyncPacket), "websocket", this.onTransportError);
        }
      }
    } catch {
      // Discard invalid JSON frame
    }
  }

  private handleSocketClose(): void {
    this.isHandshakeComplete = false;
    this.activeWebSocket = null;
    this.scheduleReconnect();
  }

  /** Reconnects with exponential backoff and jitter; a successful open resets the backoff. */
  private scheduleReconnect(): void {
    if (this.isClosed || this.reconnectTimer) return;
    const delay = backoffDelayMilliseconds(this.reconnectAttempts, this.reconnectPolicy);
    this.reconnectAttempts += 1;
    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = null;
      this.setupSocket();
    }, delay);
  }
}
