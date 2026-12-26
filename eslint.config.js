import js from "@eslint/js";
import tseslint from "typescript-eslint";

// Layers of the replicated @dotmix/sync engine (packages/sync/src), bottom to top. A module may import
// modules of its own layer and of the layers below it, never above. Each pattern matches the import
// path as written, so it works at any folder depth. The legacy v1 path (engine/, crdt/clock, lww and
// array, storage/memory, indexeddb and opfs), primitives/, diagnostics/, src/index.ts and the files that
// only re-export a moved module so its old path keeps working are outside the layers; no layer may
// import the legacy v1 path or primitives/.
const SYNC_SOURCE = "packages/sync/src";
const SYNC_IMPORT = {
  protocolState: "(^|/)state/",
  protocolEngine:
    "^\\.{1,2}/(engine|ingest|allocate|lifecycle|replay|acks|antientropy|preverify|signing|leases|certificates|founding-certificate|migration)\\.js$",
  protocolAboveCore:
    "(^|/)protocol/(state/|(engine|ingest|allocate|lifecycle|replay|acks|antientropy|preverify|signing|leases|certificates|founding-certificate|migration)\\.js$)",
  protocol: "(^|/)protocol/",
  storage: "(^|/)storage/",
  transport: "(^|/)transport/",
  migration: "(^|/)migration/",
  overlay: "(^|/)overlay/",
  bootstrap: "(^|/)bootstrap/",
  adapter: "(^|/)adapter/",
  legacy: "(^|/)(engine/|primitives/|crdt/(clock|lww|array)\\.js$|storage/(memory|indexeddb|opfs)\\.js$)"
};

function syncLayer(layerName, files, forbiddenImports, ignores = []) {
  return {
    files: files.map((file) => `${SYNC_SOURCE}/${file}`),
    ignores: ignores.map((file) => `${SYNC_SOURCE}/${file}`),
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: forbiddenImports.map((importName) => ({
            regex: SYNC_IMPORT[importName],
            message: `Sync layering: the ${layerName} layer must not import from a higher layer or the legacy v1 path (${importName}).`
          }))
        }
      ]
    }
  };
}

const PROTOCOL_CORE_FILES = ["types", "limits", "canonical", "sha256", "primitives", "wire-decode", "version"].map(
  (name) => `protocol/${name}.ts`
);
// Old import paths kept after S1-S7; each file only re-exports the module that moved.
const SYNC_PATH_COMPATIBILITY_FILES = [
  "adapter/contract.ts",
  "adapter/signing-key-store.ts",
  "adapter/storage-init.ts",
  "protocol/apply.ts",
  "protocol/dependency.ts",
  "protocol/equivocation.ts",
  "protocol/frontiers.ts",
  "protocol/migration.ts",
  "protocol/quarantine.ts",
  "protocol/snapshots.ts",
  "storage/boot-recovery.ts"
];
const SYNC_LAYERS = [
  syncLayer("protocol core", PROTOCOL_CORE_FILES, [
    "protocolState", "protocolEngine", "storage", "transport", "migration", "overlay", "bootstrap", "adapter", "legacy"
  ]),
  // contracts.ts is type-only; it names engine and legacy public types, so only the folders are restricted.
  syncLayer("contracts", ["contracts.ts"], ["storage", "transport", "migration", "overlay", "bootstrap", "adapter", "legacy"]),
  syncLayer("protocol state", ["protocol/state/**/*.ts"], [
    "protocolEngine", "storage", "transport", "migration", "overlay", "bootstrap", "adapter", "legacy"
  ]),
  syncLayer(
    "protocol engine",
    ["protocol/*.ts"],
    ["storage", "transport", "migration", "overlay", "bootstrap", "adapter", "legacy"],
    [...PROTOCOL_CORE_FILES, ...SYNC_PATH_COMPATIBILITY_FILES]
  ),
  syncLayer(
    "storage",
    ["storage/idb-schema.ts", "storage/memory-backend.ts", "storage/index.ts"],
    ["protocolAboveCore", "transport", "migration", "overlay", "bootstrap", "adapter", "legacy"]
  ),
  // storage/idb-tx.ts keeps re-exporting the boot-recovery functions from bootstrap/, so dist/storage/idb-tx.js keeps its names.
  syncLayer("storage", ["storage/idb-tx.ts"], ["protocolAboveCore", "transport", "migration", "overlay", "adapter", "legacy"]),
  syncLayer("transport", ["transport/**/*.ts"], ["storage", "migration", "overlay", "bootstrap", "adapter", "legacy"]),
  syncLayer(
    "migration",
    ["migration/**/*.ts"],
    ["transport", "overlay", "bootstrap", "adapter", "legacy"],
    ["migration/finalize.ts"]
  ),
  // migration/finalize.ts reopens the store through recoverFromStoreOnBoot (bootstrap/boot-recovery.ts).
  syncLayer("migration", ["migration/finalize.ts"], ["transport", "overlay", "adapter", "legacy"]),
  syncLayer("overlay", ["overlay/**/*.ts"], [
    "protocol", "storage", "transport", "migration", "bootstrap", "adapter", "legacy"
  ]),
  syncLayer("bootstrap", ["bootstrap/**/*.ts"], ["adapter", "legacy"], ["bootstrap/storage-init.ts"]),
  // bootstrap/storage-init.ts wires adapter/projection.ts and adapter/remote-handler.ts into the engine at boot.
  syncLayer("bootstrap", ["bootstrap/storage-init.ts"], ["legacy"])
];

export default [
  {
    ignores: [
      "**/dist/**",
      "**/dist-web/**",
      "**/node_modules/**",
      "coverage/**",
      ".history/**",
      "branchmark/**",
      "research/**",
      "reports/**",
      "examples/portfolio/**",
      "scratch/**",
      "tools/sync-reference/**"
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["packages/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "TSEnumDeclaration",
          message: "TypeScript enums and const enums are forbidden per Architecture Guardrails and erasableSyntaxOnly. Use as const objects with union types instead."
        }
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_"
        }
      ]
    }
  },
  {
    // Keep source modules small: one responsibility per file.
    files: ["packages/*/src/**/*.ts", "editors/*/src/**/*.ts"],
    rules: {
      "max-lines": ["error", { max: 500 }]
    }
  },
  {
    // Compiler and AST packages must never import @dotmix/runtime
    files: [
      "packages/diagnostics/**/*.ts",
      "packages/ast/**/*.ts",
      "packages/compiler-frontend/**/*.ts",
      "packages/compiler-semantic/**/*.ts",
      "packages/compiler-css/**/*.ts",
      "packages/compiler-codegen/**/*.ts"
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@dotmix/runtime", "@dotmix/runtime/*"],
              message: "Architecture Invariant Violation: Compiler packages are strictly forbidden from depending on or importing @dotmix/runtime."
            }
          ]
        }
      ]
    }
  },
  ...SYNC_LAYERS,
  {
    // Core runtime must be platform-neutral with zero DOM globals
    files: ["packages/runtime/src/core/**/*.ts"],
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "window", message: "DOM globals forbidden in pure core reactivity." },
        { name: "document", message: "DOM globals forbidden in pure core reactivity." },
        { name: "Node", message: "DOM globals forbidden in pure core reactivity." },
        { name: "HTMLElement", message: "DOM globals forbidden in pure core reactivity." },
        { name: "AbortSignal", message: "DOM globals forbidden in pure core reactivity. Use pure CancellationToken." },
        { name: "AbortController", message: "DOM globals forbidden in pure core reactivity. Use pure CancellationToken." }
      ]
    }
  },
  {
    files: ["tests/**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module"
    },
    rules: {
      "no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }]
    }
  }
];

