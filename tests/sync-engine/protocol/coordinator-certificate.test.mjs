// A certificate issued by a dedicated coordinator (role COORDINATOR, as tools/sync-coordinator
// issues it) must validate; before this fix the validator required the coordinator to be a
// WRITER_REPLICA and refused every such certificate with SYNC_COORDINATOR_BINDING_INVALID.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateEpochMembershipCertificate } from "../../../packages/sync/dist/protocol/preverify.js";
import { SyncReferenceCoordinator } from "../../../tools/sync-coordinator/coordinator.js";

async function coordinatorCertificate(collectionId) {
  const coordinator = new SyncReferenceCoordinator({ collectionId });
  await coordinator.initialize();
  await coordinator.registerClient("key-alpha", "04".padEnd(130, "1"), "WRITER_REPLICA", "alpha");
  return coordinator.getCertificate();
}

describe("certificates from a dedicated coordinator", () => {
  it("validates a certificate whose coordinator binding has role COORDINATOR", async () => {
    const cert = await coordinatorCertificate("cert-role");
    assert.equal(cert.memberBindings[cert.coordinatorReplicaId].role, "COORDINATOR");
    const outcome = await validateEpochMembershipCertificate(cert, "cert-role");
    assert.deepEqual(outcome, { ok: true });
  });

  it("still refuses a coordinator binding with any other role, and a tampered certificate", async () => {
    const cert = await coordinatorCertificate("cert-role-refused");
    for (const role of ["READ_ONLY_REPLICA", "MIGRATION_AUTHORITY"]) {
      const forged = {
        ...cert,
        memberBindings: { ...cert.memberBindings, [cert.coordinatorReplicaId]: { ...cert.memberBindings[cert.coordinatorReplicaId], role } },
      };
      const outcome = await validateEpochMembershipCertificate(forged, "cert-role-refused");
      assert.equal(outcome.code, "SYNC_COORDINATOR_BINDING_INVALID", role);
    }
    const tampered = {
      ...cert,
      memberBindings: { ...cert.memberBindings, mallory: { ...cert.memberBindings.alpha, authorKeyId: "key-mallory" } },
    };
    const outcome = await validateEpochMembershipCertificate(tampered, "cert-role-refused");
    assert.equal(outcome.code, "SYNC_CERTIFICATE_SIGNATURE_INVALID");
  });
});
