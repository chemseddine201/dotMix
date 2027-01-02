/* global URL */
// Release publishing must never ship stale dist/ output or trip over the
// private editor workspace: the build cleans generated output first, and the
// publish command builds fresh, then publishes only public packages.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanBuiltOutput } from "../../tools/build/clean-dist.mjs";
import {
  publishableWorkspaces,
  publishArguments
} from "../../tools/release/publish-packages.mjs";

function fixtureRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dotmix-release-"));
  const write = (relativePath, content) => {
    const filePath = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, "utf8");
  };
  write("packages/runtime/package.json", JSON.stringify({ name: "@dotmix/runtime", version: "0.7.3" }));
  write("packages/runtime/dist/index.js", "export {};\n");
  write("packages/runtime/dist/permissions/ability.js", "export class PureAbility {}\n");
  write("packages/runtime/src/index.ts", "export {};\n");
  write("packages/runtime/tsconfig.tsbuildinfo", "{}\n");
  write("packages/permissions/package.json", JSON.stringify({ name: "@dotmix/permissions", version: "0.7.3" }));
  write("editors/vscode-mix/package.json", JSON.stringify({ name: "vscode-mix", private: true }));
  write("editors/vscode-mix/dist/extension.js", "export {};\n");
  return root;
}

describe("cleanBuiltOutput", () => {
  it("removes stale dist output and tsbuildinfo but keeps sources", () => {
    const root = fixtureRoot();
    const removed = cleanBuiltOutput(root);
    assert.ok(removed >= 3);
    assert.equal(fs.existsSync(path.join(root, "packages/runtime/dist")), false);
    assert.equal(fs.existsSync(path.join(root, "editors/vscode-mix/dist")), false);
    assert.equal(fs.existsSync(path.join(root, "packages/runtime/tsconfig.tsbuildinfo")), false);
    assert.equal(fs.existsSync(path.join(root, "packages/runtime/src/index.ts")), true);
    assert.equal(fs.existsSync(path.join(root, "packages/runtime/package.json")), true);
  });
});

describe("published package contents", () => {
  it("ships no source maps and no package sources", () => {
    const packagesDir = new URL("../../packages/", import.meta.url);
    for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifest = JSON.parse(
        fs.readFileSync(new URL(`${entry.name}/package.json`, packagesDir), "utf8")
      );
      assert.ok(
        manifest.files.includes("!dist/**/*.map"),
        `${manifest.name} must exclude source maps from the tarball`
      );
      assert.ok(
        !manifest.files.some((pattern) => pattern === "src" || pattern.startsWith("src/")),
        `${manifest.name} must not ship its sources`
      );
    }
  });
});

describe("publishableWorkspaces", () => {
  it("lists only the public packages under packages/", () => {
    const root = fixtureRoot();
    assert.deepEqual(publishableWorkspaces(root), ["@dotmix/permissions", "@dotmix/runtime"]);
  });

  it("builds a public publish command and forwards extra arguments", () => {
    assert.deepEqual(
      publishArguments(["@dotmix/runtime"], ["--dry-run"]),
      ["publish", "--access", "public", "--workspace=@dotmix/runtime", "--dry-run"]
    );
  });
});
