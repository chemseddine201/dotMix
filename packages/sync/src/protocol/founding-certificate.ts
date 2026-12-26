/**
 * @dotmix/sync — Founding epoch membership certificates (moved verbatim from adapter/compensation.ts).
 */

import {
  type EpochMemberKeyBinding,
  type EpochMembershipCertificate,
  PROTOCOL_VERSION,
} from "./types.js";
import { canonicalizeValue } from "./canonical.js";
import { signPayloadAsync, type LocalKeyPair } from "./signing.js";

export async function createSelfSignedFoundingCertificateAsync(
  collectionIdentifier: string,
  replicaIdentifier: string,
  keyPair: LocalKeyPair
): Promise<EpochMembershipCertificate> {
  const authorKeyId = `key:${replicaIdentifier}:v1`;
  const memberBindings: Record<string, EpochMemberKeyBinding> = {
    [replicaIdentifier]: {
      role: "WRITER_REPLICA",
      authorKeyId,
      authorPublicKeyHex: keyPair.publicKeyHex,
      signingAlgorithm: "ECDSA_P256",
    },
  };
  const baselineStableFrontier: Record<string, number> = {
    [`1:${replicaIdentifier}`]: 0,
  };
  const unsignedPayload = {
    protocolVersion: PROTOCOL_VERSION,
    collectionId: collectionIdentifier,
    epochNumber: 1,
    epochCertificateId: `cert:${collectionIdentifier}:1`,
    coordinatorReplicaId: replicaIdentifier,
    coordinatorKeyId: authorKeyId,
    memberBindings,
    baselineStableFrontier,
  };
  const canonicalPayload = canonicalizeValue(unsignedPayload);
  const coordinatorSignature = await signPayloadAsync(
    canonicalPayload,
    keyPair.privateKey,
    "ECDSA_P256"
  );
  return {
    ...unsignedPayload,
    coordinatorSignature,
  };
}

export function createDefaultFoundingCertificate(
  collectionIdentifier: string,
  replicaIdentifier: string,
  publicKeyHex = "00".repeat(64),
  coordinatorSignature = "00".repeat(64)
): EpochMembershipCertificate {
  const authorKeyId = `key:${replicaIdentifier}:v1`;
  return {
    protocolVersion: PROTOCOL_VERSION,
    collectionId: collectionIdentifier,
    epochNumber: 1,
    epochCertificateId: `cert:${collectionIdentifier}:1`,
    coordinatorReplicaId: replicaIdentifier,
    coordinatorKeyId: authorKeyId,
    memberBindings: {
      [replicaIdentifier]: {
        role: "WRITER_REPLICA",
        authorKeyId,
        authorPublicKeyHex: publicKeyHex,
        signingAlgorithm: "ECDSA_P256",
      },
    },
    baselineStableFrontier: {
      [`1:${replicaIdentifier}`]: 0,
    },
    coordinatorSignature,
  };
}
