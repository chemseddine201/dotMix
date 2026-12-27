/**
 * @dotmix/sync — Coordinator trust anchor for activation (SY-3)
 *
 * A certificate's signature is checked against the coordinator key written inside the same
 * certificate, so a valid signature alone only proves the certificate is self-consistent: anyone
 * can mint one that names themselves coordinator and lists any writers. Before a replica installs
 * a certificate that replaces its membership (seed, resumed activation, or a joined snapshot's
 * certificate), the coordinator must therefore be one the replica already trusts:
 *
 *   - the coordinator pinned out of band (`trustedCoordinator`: replica id, key id and public key),
 *     given with the activation call or pinned earlier in the replica's meta; or
 *   - the replica itself, when the certificate's coordinator is the local replica with its own
 *     public key (a self-coordinated founder: only the local private key can produce that signature).
 *
 * The certificate must also bind the local replica's own public key, so a replica never installs
 * a membership it is not part of. Zero external dependencies.
 */

import type { EpochMembershipCertificate, ReplicaId } from "./types.js";

export interface CoordinatorTrustAnchor {
  readonly coordinatorReplicaId: ReplicaId;
  readonly coordinatorKeyId: string;
  readonly authorPublicKeyHex: string;
}

export interface CoordinatorTrustTarget {
  meta: {
    replicaId: ReplicaId;
    epochMemberBindings: EpochMembershipCertificate["memberBindings"];
    trustedCoordinator?: CoordinatorTrustAnchor | undefined;
  };
}

export type CoordinatorTrustResult = { ok: true } | { ok: false; code: string; detail: string };

export function checkCoordinatorTrust(
  engine: CoordinatorTrustTarget,
  cert: EpochMembershipCertificate,
  anchor?: CoordinatorTrustAnchor | undefined,
  options: { requireLocalBinding: boolean } = { requireLocalBinding: true }
): CoordinatorTrustResult {
  const ownBinding = engine.meta.epochMemberBindings[engine.meta.replicaId];
  const coordinatorBinding = cert.memberBindings?.[cert.coordinatorReplicaId];
  const pinned = anchor ?? engine.meta.trustedCoordinator;

  const selfCoordinated =
    cert.coordinatorReplicaId === engine.meta.replicaId &&
    Boolean(ownBinding) &&
    coordinatorBinding?.authorPublicKeyHex === ownBinding?.authorPublicKeyHex;

  if (!selfCoordinated) {
    if (!pinned) {
      return {
        ok: false,
        code: "SYNC_COORDINATOR_TRUST_ANCHOR_REQUIRED",
        detail: `Certificate coordinator ${cert.coordinatorReplicaId} is not pinned; pass trustedCoordinator (replica id, key id, public key) obtained out of band`,
      };
    }
    if (
      cert.coordinatorReplicaId !== pinned.coordinatorReplicaId ||
      cert.coordinatorKeyId !== pinned.coordinatorKeyId ||
      coordinatorBinding?.authorPublicKeyHex !== pinned.authorPublicKeyHex
    ) {
      return {
        ok: false,
        code: "SYNC_COORDINATOR_UNTRUSTED",
        detail: `Certificate coordinator ${cert.coordinatorReplicaId} (${cert.coordinatorKeyId}) does not match the pinned coordinator ${pinned.coordinatorReplicaId} (${pinned.coordinatorKeyId})`,
      };
    }
  }

  if (options.requireLocalBinding) {
    const localBinding = cert.memberBindings?.[engine.meta.replicaId];
    if (!ownBinding || !localBinding || localBinding.authorPublicKeyHex !== ownBinding.authorPublicKeyHex) {
      return {
        ok: false,
        code: "SYNC_CERTIFICATE_LOCAL_BINDING_MISSING",
        detail: `Certificate does not bind replica ${engine.meta.replicaId} to its own public key`,
      };
    }
  }
  return { ok: true };
}
