// SY-4: validateEpochMembershipCertificate used to retry a failed signature check against the
// certificate rewritten to epoch 1 ("cert-epoch-1", zero baseline floors). A signature over the
// epoch-1 form was then accepted for a certificate claiming any epoch, id and baseline floors.
// The certificate's own fields are now the only signed payload.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  PROTOCOL_VERSION,
  computeCertificateSigningPayload,
  generateSigningKeyPair,
  signPayloadAsync,
  validateEpochMembershipCertificate,
} from "../../../packages/sync/dist/protocol/index.js";

async function signedEpochOneCertificate() {
  const keys = await generateSigningKeyPair("Ed25519", true);
  const draft = {
    protocolVersion: PROTOCOL_VERSION,
    collectionId: "todos",
    epochNumber: 1,
    epochCertificateId: "cert-epoch-1",
    coordinatorReplicaId: "A",
    coordinatorKeyId: "key:A:v1",
    memberBindings: { A: { role: "WRITER_REPLICA", authorKeyId: "key:A:v1", authorPublicKeyHex: keys.publicKeyHex, signingAlgorithm: "Ed25519" } },
    baselineStableFrontier: { "1:A": 0 },
    coordinatorSignature: "",
  };
  const coordinatorSignature = await signPayloadAsync(computeCertificateSigningPayload(draft), keys.privateKeyHex, "Ed25519");
  return { ...draft, coordinatorSignature };
}

describe("certificate signatures cover the certificate itself", () => {
  it("accepts the certificate that was signed", async () => {
    assert.deepEqual(await validateEpochMembershipCertificate(await signedEpochOneCertificate(), "todos"), { ok: true });
  });

  it("refuses an epoch-1 signature reused for another epoch, id or baseline", async () => {
    const original = await signedEpochOneCertificate();
    const reused = [
      { ...original, epochNumber: 7, epochCertificateId: "cert-epoch-7", baselineStableFrontier: { "7:A": 500 } },
      { ...original, epochCertificateId: "cert-forged" },
      { ...original, baselineStableFrontier: { "1:A": 99 } },
    ];
    for (const certificate of reused) {
      const outcome = await validateEpochMembershipCertificate(certificate, "todos");
      assert.equal(outcome.code, "SYNC_CERTIFICATE_SIGNATURE_INVALID", JSON.stringify({ epoch: certificate.epochNumber, id: certificate.epochCertificateId }));
    }
  });
});
