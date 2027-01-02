import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkDocsConsistency } from "../../tools/release/check-docs-consistency.mjs";

function fixture(readmeVersion = "1.2.3") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "docs-consistency-"));
  fs.mkdirSync(path.join(root, "packages", "runtime"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "1.2.3" }));
  fs.writeFileSync(
    path.join(root, "packages", "runtime", "package.json"),
    JSON.stringify({ name: "@dotmix/runtime", version: "1.2.3" })
  );
  const readme = [
    `release ${readmeVersion}`,
    `npx -p @dotmix/cli@${readmeVersion} mix create my-app --template minimal --ts --css`,
    'import { signal } from "@dotmix/runtime/core";',
    "const count = signal<number>(0);",
    "Count: {count()}"
  ].join("\n");
  fs.writeFileSync(path.join(root, "README.md"), readme);
  fs.writeFileSync(path.join(root, "README.ar.md"), readme);
  return root;
}

describe("docs consistency gate", () => {
  it("passes when README pins and example match the release", () => {
    assert.deepEqual(checkDocsConsistency(fixture()), []);
  });

  it("fails on a stale scaffold pin", () => {
    const problems = checkDocsConsistency(fixture("1.2.2"));
    assert.ok(problems.some((problem) => problem.includes("@dotmix/cli@1.2.2")));
  });
});
