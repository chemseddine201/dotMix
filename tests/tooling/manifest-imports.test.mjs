// tools/release/check-manifest-imports.mjs: imports must match package.json declarations (AR-1, AR-2).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkWorkspace, collectImports } from "../../tools/release/check-manifest-imports.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../..");

function workspace(packages) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "manifest-imports-"));
  for (const [dir, { manifest, files }] of Object.entries(packages)) {
    fs.mkdirSync(path.join(root, "packages", dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "packages", dir, "package.json"), JSON.stringify(manifest));
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(root, "packages", dir, "src", file), text);
  }
  return root;
}

describe("manifest import check", () => {
  it("passes on this repository", () => {
    assert.deepEqual(checkWorkspace(repoRoot).problems, []);
  });

  it("reads static, re-export, type-only, dynamic and require imports, but not strings or comments", () => {
    const found = collectImports("x.ts", [
      'import { a } from "pkg-a";',
      'import type { B } from "pkg-b";',
      'import { type C } from "pkg-c/deep/path";',
      'export * from "@scope/d";',
      'const e = await import("pkg-e");',
      'const f = require("pkg-f");',
      'type G = import("pkg-g").G;',
      'const generated = `import { h } from "pkg-h";`;',
      '// import { i } from "pkg-i";',
      'import fs from "node:fs";',
      'import "./local.js";'
    ].join("\n"));
    assert.deepEqual(found, [
      { specifier: "pkg-a", typeOnly: false },
      { specifier: "pkg-b", typeOnly: true },
      { specifier: "pkg-c/deep/path", typeOnly: true },
      { specifier: "@scope/d", typeOnly: false },
      { specifier: "pkg-e", typeOnly: false },
      { specifier: "pkg-f", typeOnly: false },
      { specifier: "pkg-g", typeOnly: true },
      { specifier: "node:fs", typeOnly: false },
      { specifier: "./local.js", typeOnly: false }
    ]);
  });

  it("fails on an undeclared import and on a declared dependency that is never imported", () => {
    const root = workspace({
      a: {
        manifest: { name: "@x/a", dependencies: { "@x/used": "1.0.0", "@x/unused": "1.0.0" } },
        files: { "index.ts": 'import { u } from "@x/used/sub";\nimport { m } from "@x/missing";\nimport path from "path";\n' }
      }
    });
    assert.deepEqual(checkWorkspace(root).problems, [
      "@x/a: imports @x/missing (first in packages/a/src/index.ts) but does not declare it",
      "@x/a: declares @x/unused but never imports it"
    ]);
  });

  it("the runtime's type-only exception fails as soon as the import carries a value", () => {
    const typeOnly = workspace({
      runtime: { manifest: { name: "@dotmix/runtime" }, files: { "errors.ts": 'import type { DiagnosticCode } from "@dotmix/diagnostics";\n' } }
    });
    assert.deepEqual(checkWorkspace(typeOnly).problems, []);
    const valueImport = workspace({
      runtime: { manifest: { name: "@dotmix/runtime" }, files: { "errors.ts": 'import { DiagnosticCodes } from "@dotmix/diagnostics";\n' } }
    });
    assert.deepEqual(checkWorkspace(valueImport).problems, [
      "@dotmix/runtime: @dotmix/diagnostics is allowed only as a type-only import, but packages/runtime/src/errors.ts imports a value from it"
    ]);
  });

  it("an allow-list entry that no longer applies is reported as stale", () => {
    const root = workspace({
      image: { manifest: { name: "@dotmix/image", peerDependencies: { sharp: "^0.33.0" } }, files: { "build.ts": 'import sharp from "sharp";\n' } }
    });
    assert.deepEqual(checkWorkspace(root).problems, ["@dotmix/image: ALLOWED_UNUSED lists sharp, which is imported (stale entry)"]);
  });
});
