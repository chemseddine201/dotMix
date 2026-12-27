/**
 * @dotmix/sync — Remote Wire Envelope Processing Bridge
 *
 * Ingests incoming wire envelopes strictly through ReplicationEngine.ingestRemoteOperation
 * (enforcing cryptographic signatures, certificate membership, and lease fencing).
 * Zero external dependencies.
 */

import type { Mutation } from "../types.js";
import type { ReplicationEngine } from "../protocol/engine.js";
import {
  createWireEnvelope,
  decodeWireEnvelope,
  type ServerAckPayload,
  type WireEnvelope,
} from "../transport/envelope.js";
import type {
  DurableAckMessage,
  EpochMembershipCertificate,
  ReplicableOperation,
  TransportChannelPrincipal,
} from "../protocol/types.js";
import { ingestDurableAck } from "../protocol/acks.js";
import {
  handleStreamRangeRequest,
  ingestStreamRangeResponse,
  type StreamRangeRequest,
  type StreamRangeResponse,
} from "../protocol/antientropy.js";

export interface RemoteWireProcessingResult {
  readonly accepted: boolean;
  readonly topologyError?: string | undefined;
  /** An envelope to send back on the same channel (a range response to a range request). */
  readonly reply?: WireEnvelope | undefined;
  /** The protocol code when the engine refused the envelope. */
  readonly code?: string | undefined;
}

const isAuthenticated = (principal?: TransportChannelPrincipal): principal is TransportChannelPrincipal =>
  Boolean(principal && principal.channelAuthenticated);

/**
 * Ingests an incoming wire envelope strictly through the protocol engine.
 * Never bypasses signature checks, preverification, or membership bindings.
 */
export async function processRemoteWireEnvelope(
  candidateEnvelopeOrPayload: unknown,
  engineInstance: ReplicationEngine,
  channelPrincipal?: TransportChannelPrincipal
): Promise<RemoteWireProcessingResult> {
  const decodeOutcome = decodeWireEnvelope(candidateEnvelopeOrPayload);
  if (!decodeOutcome.ok) return { accepted: false };
  const wireEnvelope = decodeOutcome.value;

  if (wireEnvelope.type === "op" && wireEnvelope.payload) {
    const operation = wireEnvelope.payload as ReplicableOperation;

    // Topology enforcement:
    // Release 1 supports isolated-local, browser-shared-origin, and server-coordinated.
    // Coordinator-less peer-to-peer multi-device is deferred.
    // Two replicated clients wired peer-to-peer with no coordinator exchange NO data.
    const memberBinding = engineInstance.meta.epochMemberBindings[operation.opDot.replicaId];
    if (!memberBinding) {
      return {
        accepted: false,
        topologyError: "SYNC_TOPOLOGY_REQUIRES_COORDINATOR",
      };
    }

    if (!channelPrincipal || !channelPrincipal.channelAuthenticated) {
      return { accepted: false };
    }

    const ingestOutcome = await engineInstance.ingestRemoteOperation(operation, channelPrincipal);
    return { accepted: ingestOutcome.ok };
  }

  if (wireEnvelope.type === "cert" && wireEnvelope.payload) {
    const certOutcome = await engineInstance.ingestEpochTransitionCertificate(
      wireEnvelope.payload as EpochMembershipCertificate
    );
    return { accepted: certOutcome.ok };
  }

  // Durable acks are signed by their sender and verified against its epoch binding.
  if (wireEnvelope.type === "ack" && wireEnvelope.payload) {
    if (!isAuthenticated(channelPrincipal)) return { accepted: false };
    const ackOutcome = await ingestDurableAck(engineInstance, wireEnvelope.payload as DurableAckMessage);
    return { accepted: ackOutcome.ok, code: ackOutcome.ok ? undefined : ackOutcome.code };
  }

  // Anti-entropy: answer a member's range pull from the local journal ...
  if (wireEnvelope.type === "rangeRequest" && wireEnvelope.payload) {
    const request = wireEnvelope.payload as StreamRangeRequest;
    if (!isAuthenticated(channelPrincipal) || !engineInstance.meta.epochMemberBindings[request.requesterReplicaId]) {
      return { accepted: false };
    }
    const rangeOutcome = await handleStreamRangeRequest(engineInstance, request);
    if (!rangeOutcome.ok || !rangeOutcome.response) return { accepted: false, code: rangeOutcome.code };
    return {
      accepted: true,
      reply: createWireEnvelope("rangeResponse", engineInstance.meta.collectionId, engineInstance.meta.replicaId, rangeOutcome.response),
    };
  }

  // ... and apply a range response (every operation's digest and signature is verified).
  if (wireEnvelope.type === "rangeResponse" && wireEnvelope.payload) {
    if (!isAuthenticated(channelPrincipal)) return { accepted: false };
    const responseOutcome = await ingestStreamRangeResponse(engineInstance, wireEnvelope.payload as StreamRangeResponse);
    return { accepted: responseOutcome.ok && (responseOutcome.countApplied ?? 0) > 0, code: responseOutcome.code };
  }

  // A coordinator's serverAck for one of this replica's operations: the operation no longer needs
  // to wait in the outbox for retransmission.
  if (wireEnvelope.type === "serverAck" && wireEnvelope.payload) {
    const opKey = (wireEnvelope.payload as ServerAckPayload).opKey;
    if (!isAuthenticated(channelPrincipal) || !opKey) return { accepted: false };
    const outboxRecord = engineInstance.syncOutbox.get(opKey);
    if (!outboxRecord || outboxRecord.replicaId !== engineInstance.meta.replicaId) return { accepted: false };
    engineInstance.syncOutbox.delete(opKey);
    return { accepted: true };
  }

  return { accepted: false };
}

/**
 * Processes incoming mutations delivered through legacy channels or adapters.
 * On replicated, a remote change is accepted ONLY as a signed op through ingestRemoteOperation.
 * Plain legacy mutations are rejected.
 */
export async function processRemoteMutation(
  remoteMutation: Mutation<unknown>,
  engineInstance: ReplicationEngine,
  channelPrincipal?: TransportChannelPrincipal
): Promise<RemoteWireProcessingResult> {
  const candidateEnvelope =
    (remoteMutation as unknown as { replicationEnvelope?: WireEnvelope }).replicationEnvelope ??
    (remoteMutation as unknown as { envelope?: WireEnvelope }).envelope;

  if (candidateEnvelope) {
    return processRemoteWireEnvelope(candidateEnvelope, engineInstance, channelPrincipal);
  }

  return { accepted: false };
}
