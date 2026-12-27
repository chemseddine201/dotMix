// tools/release/measure-size.mjs: a budget that measured nothing must fail the check (GT-7), and
// the gate is JavaScript-only with the total reported, never enforced (owner decision D1).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkSizesAgainstBudget, findUnmeasuredBudgets } from "../../tools/release/measure-size.mjs";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "measure-size-"));
  const add = (directory, manifest) => {
    fs.mkdirSync(path.join(root, directory), { recursive: true });
    fs.writeFileSync(path.join(root, directory, "package.json"), JSON.stringify(manifest));
  };
  add("built", { name: "@x/built" });
  add("unbuilt", { name: "@x/unbuilt" });
  add("secret", { name: "@x/secret", private: true });
  add("renamed", { name: "@x/new-name" });
  return root;
}

const budget = (directoryName, bytes = 100) => ({ directoryName, budgetGzipBytes: bytes, budgetJavaScriptGzipBytes: bytes });
const record = (packageName, overrides = {}) => ({ packageName, totalGzipBytes: 50, javaScriptGzipBytes: 20, javaScriptFileCount: 1, ...overrides });

describe("measure-size budget coverage", () => {
  it("reports a missing dist/, a removed or renamed package, a private package and a dist/ without JavaScript", () => {
    const root = fixture();
    const problems = findUnmeasuredBudgets(
      [record("@x/built"), record("@x/empty", { javaScriptFileCount: 0 })],
      {
        "@x/built": budget("built"),
        "@x/unbuilt": budget("unbuilt"),
        "@x/gone": budget("gone"),
        "@x/old-name": budget("renamed"),
        "@x/secret": budget("secret")
      },
      root
    );
    assert.deepEqual(problems, [
      { packageName: "@x/unbuilt", reason: "Budgeted package has no dist/ (not built?)" },
      { packageName: "@x/gone", reason: "Stale budget: no package at packages/gone" },
      { packageName: "@x/old-name", reason: "Stale budget: packages/renamed is now @x/new-name" },
      { packageName: "@x/secret", reason: "Budget for a private package (never measured)" },
      { packageName: "@x/empty", reason: "dist/ contains no JavaScript (broken build?)" }
    ]);
  });

  it("checkSizesAgainstBudget fails when a budgeted package was not built, and passes when everything is measured within budget", () => {
    const root = fixture();
    const budgetFile = path.join(root, "budgets.json");
    fs.writeFileSync(budgetFile, JSON.stringify({ "@x/built": budget("built"), "@x/unbuilt": budget("unbuilt") }));
    const failing = checkSizesAgainstBudget([record("@x/built")], budgetFile, root);
    assert.equal(failing.passed, false);
    assert.deepEqual(failing.violations, [{ packageName: "@x/unbuilt", reason: "Budgeted package has no dist/ (not built?)" }]);
    const passing = checkSizesAgainstBudget([record("@x/built"), record("@x/unbuilt")], budgetFile, root);
    assert.deepEqual(passing, { passed: true, violations: [], totalOverages: [] });
  });

  it("still reports JavaScript byte overruns and unregistered packages", () => {
    const root = fixture();
    const budgetFile = path.join(root, "budgets.json");
    fs.writeFileSync(budgetFile, JSON.stringify({ "@x/built": budget("built", 10) }));
    const outcome = checkSizesAgainstBudget([record("@x/built"), record("@x/extra")], budgetFile, root);
    assert.deepEqual(outcome.violations.map((violation) => violation.reason), [
      "Exceeded JavaScript gzip budget",
      "Unregistered package in size budgets"
    ]);
  });

  it("D1: a total over the recorded total passes when JavaScript is within budget, and is reported", () => {
    const root = fixture();
    const budgetFile = path.join(root, "budgets.json");
    // Recorded total 40, JavaScript budget 100: record() measures total 50, JavaScript 20.
    fs.writeFileSync(budgetFile, JSON.stringify({
      "@x/built": { directoryName: "built", budgetGzipBytes: 40, budgetJavaScriptGzipBytes: 100 }
    }));
    const outcome = checkSizesAgainstBudget([record("@x/built")], budgetFile, root);
    assert.equal(outcome.passed, true);
    assert.deepEqual(outcome.violations, []);
    assert.deepEqual(outcome.totalOverages, [
      { packageName: "@x/built", measuredGzipBytes: 50, budgetGzipBytes: 40, excessBytes: 10 }
    ]);
  });

  it("D1: a package without a JavaScript budget fails instead of passing unmeasured", () => {
    const root = fixture();
    const budgetFile = path.join(root, "budgets.json");
    fs.writeFileSync(budgetFile, JSON.stringify({
      "@x/built": { directoryName: "built", budgetGzipBytes: 100 }
    }));
    const outcome = checkSizesAgainstBudget([record("@x/built")], budgetFile, root);
    assert.equal(outcome.passed, false);
    assert.deepEqual(outcome.violations, [
      { packageName: "@x/built", reason: "Missing JavaScript gzip budget" }
    ]);
  });
});
