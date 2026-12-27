# Sync refactor checks

Baseline recorded before the @dotmix/sync module split (S0), on master 67bfd49 (0.5.0) plus the
Phase 1 commits, with Node 22.24.0 and TypeScript 6.0.3. After every split step these must hold:

| Check | Command | Baseline |
| --- | --- | --- |
| Build | `npm run build` | passes |
| Full tests | `npm test` | every test that does not need css-tree or happy-dom passes |
| Sync tests | `node --test "tests/sync-engine/**/*.test.mjs" tests/crdt-resurrection-safety.test.mjs tests/cross-finding-integration.test.mjs tests/runtime-resilient-disposal.test.mjs` | 146 tests: 140 pass, 0 fail, 6 todo |
| API snapshot | `node tools/sync-refactor/api-snapshot.mjs --check tools/sync-refactor/api-baseline.json` | 69 modules, 587 exports |
| Digests | `node tools/sync-refactor/digest-probe.mjs \| diff - tools/sync-refactor/digest-baseline.txt` | identical |
| Runtime cycles | `node tools/sync-refactor/cycles.mjs` | protocol cycle of 6 modules; storage/boot-recovery and storage/idb-tx; adapter and migration folders import each other |
| Source cycles | `node tools/sync-refactor/cycles.mjs --source` | same module cycles; folder cycle adapter, migration, overlay (two-way pairs: adapter and migration, adapter and overlay) |
| Sync measurements | `npm run measure:sync` | timings vary run to run; recorded in the final report |

`api-baseline.json` covers every module under `packages/sync/dist` (the 22 paths that tests and tools
import deep, `dist/index.js` among them, and every other module, because the package has no exports map).
For each export it stores the sha256 of the function or class source text, or of `util.inspect` for
other values, so an identical snapshot proves that moved code is byte-for-byte the same.

`digest-baseline.txt` holds both `canonicalizeValue` implementations on fixed values (they differ on
sparse arrays and both must stay), both `sha256Hex` implementations, the storage and migration digest
helpers, and the operation, state and snapshot digests of a fixed sequence of 68 local mutations.

In the folder-level report, each file directly under `src/` (index, contracts, the legacy types) counts
as its own layer, so the package entry point does not merge the bottom and top layers into one node.
