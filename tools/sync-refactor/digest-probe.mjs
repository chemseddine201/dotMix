/* global console */
// Deterministic digest probe for @dotmix/sync: prints digests that must not change during a refactor.
// It covers both canonicalizeValue implementations (protocol/apply and protocol/canonical, which differ
// on sparse arrays), both sha256Hex implementations, the storage and migration digest helpers, and the
// state, operation and snapshot digests of a fixed sequence of local mutations.
//
//   node tools/sync-refactor/digest-probe.mjs > before.txt   (then again after, and compare)
import crypto from "node:crypto";
import * as apply from "../../packages/sync/dist/protocol/apply.js";
import * as canonical from "../../packages/sync/dist/protocol/canonical.js";
import * as sha256 from "../../packages/sync/dist/protocol/sha256.js";
import * as preverify from "../../packages/sync/dist/protocol/preverify.js";
import * as snapshots from "../../packages/sync/dist/protocol/snapshots.js";
import * as idbTx from "../../packages/sync/dist/storage/idb-tx.js";
import * as bootRecovery from "../../packages/sync/dist/storage/boot-recovery.js";
import * as plan from "../../packages/sync/dist/migration/plan.js";
import { ReplicationEngine, createDefaultFoundingCertificate } from "../../packages/sync/dist/index.js";

const lines = [];
const record = (label, value) => lines.push(`${label} ${value}`);

const sparse = new Array(3);
sparse[0] = 1;
sparse[2] = 3;
const fixtures = {
  scalar: 42,
  text: "héllo \u2028 world",
  nested: { b: [1, 2, { z: null, a: true }], a: { y: 1.5, x: -0 } },
  sparse,
  dates: { when: "2026-01-01T00:00:00.000Z" },
  empty: { list: [], map: {} }
};
for (const [name, value] of Object.entries(fixtures)) {
  record(`apply.canonicalizeValue(${name})`, apply.canonicalizeValue(value));
  record(`canonical.canonicalizeValue(${name})`, canonical.canonicalizeValue(value));
}
for (const text of ["", "abc", "Ω≈ç√", "x".repeat(1000)]) {
  record(`apply.sha256Hex(${text.length})`, apply.sha256Hex(text));
  record(`sha256.sha256Hex(${text.length})`, sha256.sha256Hex(text));
  record(`idbTx.computeDigestSync(${text.length})`, idbTx.computeDigestSync(text));
  record(`plan.computeDigestHex(${text.length})`, plan.computeDigestHex(text));
}

const collectionKey = "digest_probe";
const replicaId = "probe-replica";
const certificate = createDefaultFoundingCertificate(collectionKey, replicaId);
record("founding certificate", apply.canonicalizeValue(certificate));
const engine = new ReplicationEngine(collectionKey, replicaId, 1, certificate, `key:${replicaId}:v1`);
const operations = [];
for (let index = 0; index < 40; index += 1) {
  const result = await engine.allocateLocalMutation({
    kind: "insert",
    externalId: `entry-${index}`,
    initialFields: { title: `Task ${index}`, done: index % 3 === 0, rank: index * 7 }
  });
  if (result.ok && result.op) operations.push(result.op);
}
for (let index = 0; index < 40; index += 2) {
  const result = await engine.allocateLocalMutation({
    kind: "update",
    externalId: `entry-${index}`,
    targetIncarnation: operations[index].opDot,
    partialFields: { done: true, note: `updated ${index}` }
  });
  if (result.ok && result.op) operations.push(result.op);
}
for (let index = 1; index < 40; index += 5) {
  const result = await engine.allocateLocalMutation({
    kind: "delete",
    externalId: `entry-${index}`,
    targetIncarnation: operations[index].opDot
  });
  if (result.ok && result.op) operations.push(result.op);
}
record("operation count", operations.length);
const operationDigests = operations.map((operation) => preverify.computeOperationDigest(operation));
record("operation digests", crypto.createHash("sha256").update(operationDigests.join("\n")).digest("hex"));
const stateText = [...engine.entriesState.entries()]
  .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  .map(([key, value]) => `${key}=${apply.canonicalizeValue(value)}`)
  .join("\n");
record("entries state", crypto.createHash("sha256").update(stateText).digest("hex"));
for (const [sequence, snapshot] of engine.snapshotsV2) {
  record(`snapshot ${sequence} canonical digest`, snapshots.computeCanonicalSnapshotDigest(snapshot));
  record(`snapshot ${sequence} boot digest`, bootRecovery.computeSnapshotDigestSync(snapshot));
}
console.log(lines.join("\n"));
