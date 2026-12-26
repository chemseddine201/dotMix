/* global process */
// Known defect (open): a rejected promise from an async envelope listener escapes every transport as an
// unhandled rejection, although each call site says listener errors are suppressed. Under Node's default
// --unhandled-rejections=throw that ends the process. Kept as todo until the owner decides on the fix,
// because fixing it changes three class sources recorded in tools/sync-refactor/api-baseline.json.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/async-listener-rejection.fixture.mjs");

function runWith(kind) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["--unhandled-rejections=warn", fixture, kind], { encoding: "utf8", env });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe("async listener rejections stay inside the transport", () => {
  for (const kind of ["websocket", "http", "broadcast"]) {
    it(`${kind}: a rejecting async envelope listener does not produce an unhandled rejection`, { todo: "open defect: void listener() inside try/catch does not catch async rejections" }, () => {
      const result = runWith(kind);
      assert.equal(result.status, 0, result.output);
    });
  }
});
