/* global process */
// Generates stored legacy v1 collection snapshots with the ReplicableArray of a given checkout.
// usage: node gen-legacy-fixture.mjs <path to packages/sync/dist/crdt/array.js>
import { pathToFileURL } from "node:url";
const { ReplicableArray } = await import(pathToFileURL(process.argv[2]).href);

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const cases = [];
for (let seed = 1; seed <= 24; seed++) {
  const random = rng(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const array = new ReplicableArray();
  const clients = ["alice", "bob", "carol"];
  let ts = 1;
  let n = 0;
  const ids = [];
  for (let step = 0; step < 30; step++) {
    const mutationId = { timestamp: ts, clientId: pick(clients), sequence: step + 1 };
    if (random() < 0.5) ts++;
    const visible = array.getSortedEntries();
    const roll = random();
    try {
      if (roll < 0.3 || visible.length === 0) {
        const id = `i${n++}`;
        ids.push(id);
        array.insert(id, { id, title: `t${seed}-${step}`, done: random() < 0.5 }, mutationId, Math.floor(random() * (visible.length + 1)));
      } else if (roll < 0.45) {
        // A remote insert that reused a neighbour's key: the tie case.
        const twin = pick(visible);
        const id = `i${n++}`;
        ids.push(id);
        array.insertWithKey(id, { id, title: `tie${seed}-${step}`, done: false }, twin.indexKey, mutationId);
      } else if (roll < 0.65) {
        array.update(pick(visible).id, { done: random() < 0.5, note: `n${step}` }, mutationId);
      } else if (roll < 0.78) {
        array.delete(pick(visible).id, mutationId);
      } else {
        array.move(pick(visible).id, Math.floor(random() * visible.length), mutationId);
      }
    } catch {
      // The old code throws when moving or inserting between tied keys; skip that step.
    }
  }
  // Every fourth case also compacts its tombstones, as the engine does once peers acknowledge.
  if (seed % 4 === 0) array.compact(ts);
  const entries = JSON.parse(JSON.stringify(array.toJSON()));
  const snapshotState = seed % 4 === 0 ? JSON.parse(JSON.stringify(array.toSnapshotState())) : undefined;
  cases.push({
    seed,
    entries,
    snapshotState,
    expectedItems: array.toArray(),
    expectedOrder: array.getSortedEntries().map((entry) => entry.id),
    expectedValues: Object.fromEntries(ids.map((id) => [id, array.get(id)])),
    ties: (() => {
      const keys = entries.filter((e) => !e.deleted).map((e) => e.indexKey);
      return keys.length - new Set(keys).size;
    })(),
  });
}
process.stdout.write(JSON.stringify({ generatedWith: "ReplicableArray at 6ae9a86 (before the legacy v1 convergence fix), tools: tests/fixtures/legacy-v1/gen-legacy-fixture.mjs", cases }) + "\n");
