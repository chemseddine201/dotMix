/* global process */
// Regression test: a rejected promise from an async listener must stay inside the transport, as every call
// site says ("Suppress unhandled listener error"). Before the fix it escaped as an unhandled rejection,
// which under Node's default --unhandled-rejections=throw ends the process. Each case runs in a child
// process so the unhandled rejection can be observed. Other listeners must still run synchronously.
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
  const cases = [
    ["websocket", "envelope listener"],
    ["websocket-legacy", "legacy packet handler"],
    ["http", "envelope listener"],
    ["broadcast", "envelope listener"],
    ["broadcast-legacy", "legacy packet handler"],
  ];
  for (const [kind, what] of cases) {
    it(`${kind}: a rejecting async ${what} produces no unhandled rejection and the next listener still runs synchronously`, () => {
      const result = runWith(kind);
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, /escaped=0 callsRightAfterDelivery=1/);
    });
  }
});
