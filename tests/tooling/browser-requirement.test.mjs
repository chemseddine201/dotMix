/* global process */
// MIX_REQUIRE_BROWSER=1 turns a skipped real-browser suite into a failure.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function runNode(args, env) {
  const childEnv = { ...process.env, ...env };
  delete childEnv.NODE_TEST_CONTEXT; // a child `node --test` run must not think it is nested in this one
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", env: childEnv });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

describe("critical browser suites cannot pass by being skipped when a browser is required", () => {
  it("skips with a reason when no browser is found and none is required", async () => {
    const { browserSkip } = await import("../helpers/browser-requirement.mjs");
    const previous = process.env.MIX_REQUIRE_BROWSER;
    delete process.env.MIX_REQUIRE_BROWSER;
    try {
      assert.equal(browserSkip(null, "no browser"), "no browser");
      assert.equal(browserSkip("/usr/bin/chromium", "no browser"), false);
    } finally {
      if (previous !== undefined) process.env.MIX_REQUIRE_BROWSER = previous;
    }
  });

  it("throws when no browser is found and MIX_REQUIRE_BROWSER=1", async () => {
    const { browserSkip } = await import("../helpers/browser-requirement.mjs");
    const previous = process.env.MIX_REQUIRE_BROWSER;
    process.env.MIX_REQUIRE_BROWSER = "1";
    try {
      assert.throws(() => browserSkip(null, "no browser"), /MIX_REQUIRE_BROWSER=1 but no Chromium-based browser was found/);
      assert.equal(browserSkip("/usr/bin/chromium", "no browser"), false);
    } finally {
      if (previous === undefined) delete process.env.MIX_REQUIRE_BROWSER;
      else process.env.MIX_REQUIRE_BROWSER = previous;
    }
  });

  it("fails a suite gated like the CDP suites when MIX_REQUIRE_BROWSER=1 and no browser is found", () => {
    // Same gate as tests/hmr/hmr-e2e.test.mjs and the other CDP suites (browserSkipReason from cdp-browser.mjs).
    const suite = "tests/tooling/fixtures/requires-browser.fixture.mjs";
    const skipped = runNode(["--test", suite], { MIX_BROWSER_PATH: "none", MIX_REQUIRE_BROWSER: "" });
    assert.equal(skipped.status, 0, skipped.output);
    assert.match(skipped.output, /no Chromium-based browser installed \(set MIX_BROWSER_PATH to run this suite\)/);
    const required = runNode(["--test", suite], { MIX_BROWSER_PATH: "none", MIX_REQUIRE_BROWSER: "1" });
    assert.notEqual(required.status, 0, required.output);
    assert.match(required.output, /MIX_REQUIRE_BROWSER=1 but no Chromium-based browser was found/);
  });
});
