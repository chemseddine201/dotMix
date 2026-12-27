/**
 * @dotmix/sync — Replicated adapter <-> transport channel wiring
 *
 * The production transports (WebSocket, HTTP, BroadcastChannel) carry wire envelopes through
 * sendEnvelope / onReceiveEnvelope and give the authenticated channel principal either with each
 * envelope or through getPrincipal(). Simple channels (tests, custom bridges) only offer
 * send / onReceive with legacy SyncPackets that wrap the envelope; they may carry a `principal`
 * property. Both are wired here so a replica receives, verifies and answers envelopes on either.
 * Zero external dependencies.
 */

import type { SyncChannel, SyncPacket } from "../types.js";
import type { ReplicationEngine } from "../protocol/engine.js";
import type { TransportChannelPrincipal } from "../protocol/types.js";
import type { WireEnvelope } from "../transport/envelope.js";

interface EnvelopeCapableChannel {
  sendEnvelope?: (envelope: WireEnvelope) => Promise<void>;
  onReceiveEnvelope?: (
    listener: (envelope: WireEnvelope, principal: TransportChannelPrincipal) => Promise<void> | void
  ) => () => void;
  getPrincipal?: () => TransportChannelPrincipal;
  principal?: TransportChannelPrincipal;
}

/** The principal of a channel: the transport's own, else a `principal` the channel or packet carries. */
export function resolveChannelPrincipal(
  channel: SyncChannel,
  packet?: unknown
): TransportChannelPrincipal | undefined {
  const capable = channel as SyncChannel & EnvelopeCapableChannel;
  if (typeof capable.getPrincipal === "function") return capable.getPrincipal();
  return capable.principal ?? (packet as { principal?: TransportChannelPrincipal } | null | undefined)?.principal;
}

/** Sends one wire envelope: natively when the transport supports envelopes, else wrapped in a packet. */
export async function sendWireEnvelope(
  channel: SyncChannel,
  senderReplicaId: string,
  envelope: WireEnvelope
): Promise<void> {
  const capable = channel as SyncChannel & EnvelopeCapableChannel;
  if (typeof capable.sendEnvelope === "function") {
    await capable.sendEnvelope(envelope);
    return;
  }
  await channel.send({ clientId: senderReplicaId, mutations: [], envelope } as SyncPacket);
}

/** What processing one incoming envelope produced: at least an optional reply to send back. */
export interface ChannelProcessingOutcome {
  readonly reply?: WireEnvelope | undefined;
}

export interface ChannelWiringHooks<Outcome extends ChannelProcessingOutcome> {
  /** The engine to ingest into (it can be replaced after boot, for example by a follower refresh). */
  readonly getEngine: () => ReplicationEngine;
  /**
   * Verifies and applies one envelope. Passed in by the caller (storage-init passes the adapter's
   * processRemoteWireEnvelope) so this bootstrap module does not import the adapter layer.
   */
  readonly process: (
    candidateEnvelope: unknown,
    engine: ReplicationEngine,
    principal: TransportChannelPrincipal | undefined
  ) => Promise<Outcome>;
  readonly onProcessed: (outcome: Outcome) => Promise<void>;
  /** When given and false, incoming envelopes are ignored (for example in a read-only tab). */
  readonly accepts?: (() => boolean) | undefined;
}

/** Subscribes the replica to the channel; the returned function unsubscribes. */
export function attachRemoteChannel<Outcome extends ChannelProcessingOutcome>(
  channel: SyncChannel,
  hooks: ChannelWiringHooks<Outcome>
): () => void {
  const capable = channel as SyncChannel & EnvelopeCapableChannel;
  const handle = async (candidateEnvelope: unknown, principal: TransportChannelPrincipal | undefined): Promise<void> => {
    if (hooks.accepts && !hooks.accepts()) return;
    const engine = hooks.getEngine();
    const outcome = await hooks.process(candidateEnvelope, engine, principal);
    if (outcome.reply) await sendWireEnvelope(channel, engine.meta.replicaId, outcome.reply);
    await hooks.onProcessed(outcome);
  };

  if (typeof capable.onReceiveEnvelope === "function") {
    return capable.onReceiveEnvelope((envelope, principal) =>
      handle(envelope, principal ?? resolveChannelPrincipal(channel))
    );
  }
  if (typeof channel.onReceive === "function") {
    return channel.onReceive((packet: SyncPacket) => {
      const candidateEnvelope = (packet as { envelope?: unknown }).envelope ?? packet;
      return handle(candidateEnvelope, resolveChannelPrincipal(channel, packet));
    });
  }
  const legacyMessageChannel = channel as unknown as { onMessage?: (handler: (packet: unknown) => Promise<void>) => (() => void) | void };
  if (typeof legacyMessageChannel.onMessage === "function") {
    const unsubscribe = legacyMessageChannel.onMessage((packet: unknown) =>
      handle((packet as { envelope?: unknown }).envelope ?? packet, resolveChannelPrincipal(channel, packet))
    );
    return typeof unsubscribe === "function" ? unsubscribe : () => undefined;
  }
  return () => undefined;
}
