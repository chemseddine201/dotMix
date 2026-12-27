/* global process, structuredClone */
// Negative tests for tools/coverage/check.mjs: each rule is proved by a fixture that breaks it and must fail.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const checkScript = path.join(root, "tools/coverage/check.mjs");
const realThresholds = JSON.parse(fs.readFileSync(path.join(root, "coverage/thresholds.json"), "utf8"));

function sourceFiles() {
  const files = [];
  for (const name of fs.readdirSync(path.join(root, "packages"))) {
    const src = path.join(root, "packages", name, "src");
    if (!fs.existsSync(src)) continue;
    for (const entry of fs.readdirSync(src, { recursive: true })) {
      if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) files.push(`packages/${name}/src/${entry.split(path.sep).join("/")}`);
    }
  }
  return files.sort();
}

/** One fully covered record per source file; `edit` may change the list of records before it is written. */
function lcovText(edit = (records) => records) {
  const records = sourceFiles().map((file) => ({ file, lines: [10, 10], branches: [2, 2], functions: [1, 1] }));
  return edit(records)
    .map((r) => [`SF:${r.file}`, `FNF:${r.functions[1]}`, `FNH:${r.functions[0]}`, `BRF:${r.branches[1]}`, `BRH:${r.branches[0]}`, `LF:${r.lines[1]}`, `LH:${r.lines[0]}`, "end_of_record"].join("\n"))
    .join("\n") + "\n";
}

function strictThresholds() {
  const thresholds = structuredClone(realThresholds);
  thresholds.packages.sync = { mode: "gate", lines: 100, branches: 100, functions: 100, baseline: "fixture" };
  return thresholds;
}

let directory;
function run({ lcov = lcovText(), thresholds = strictThresholds(), reference = strictThresholds(), extra = [] } = {}) {
  const lcovFile = path.join(directory, `lcov-${Math.random().toString(36).slice(2)}.info`);
  const thresholdsFile = path.join(directory, `t-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(lcovFile, lcov);
  fs.writeFileSync(thresholdsFile, JSON.stringify(thresholds));
  const args = [checkScript, "--lcov", lcovFile, "--thresholds", thresholdsFile];
  if (reference) {
    const referenceFile = path.join(directory, `r-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(referenceFile, JSON.stringify(reference));
    args.push("--ratchet-thresholds", referenceFile);
  }
  const result = spawnSync(process.execPath, [...args, ...extra], { cwd: root, encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

describe("coverage check rules fail on every violation", () => {
  before(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), "coverage-check-")); });
  after(() => fs.rmSync(directory, { recursive: true, force: true }));

  it("passes a fully covered, fully classified fixture (positive control)", () => {
    const result = run();
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /Coverage check passed/);
  });

  it("fails on a duplicate SF record instead of letting it overwrite the first", () => {
    const result = run({ lcov: lcovText((records) => [...records, { ...records.find((r) => r.file.startsWith("packages/sync/")), lines: [10, 10] }]) });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /duplicate lcov record for packages\/sync\//);
  });

  it("counts a source file that no test loaded as 0%", () => {
    const dropped = "packages/sync/src/transport/websocket-transport.ts";
    const result = run({ lcov: lcovText((records) => records.filter((r) => r.file !== dropped)) });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /not loaded by any test \(counted as 0%\): [^\n]*websocket-transport\.ts/);
    assert.match(result.output, /sync: lines \d+\.\d+% is below the threshold 100%/);
  });

  it("fails when a package with sources is not classified", () => {
    const thresholds = strictThresholds();
    delete thresholds.packages.runtime;
    const result = run({ thresholds, reference: thresholds });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /unclassified package: packages\/runtime/);
  });

  it("fails when a classified package does not exist and when a report package has no reason", () => {
    const thresholds = strictThresholds();
    thresholds.packages["no-such-package"] = { mode: "report", reason: "x" };
    thresholds.packages.router = { mode: "report" };
    const result = run({ thresholds, reference: null, extra: ["--ratchet-thresholds", path.join(root, "coverage/thresholds.json")] });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /classifies packages\/no-such-package, which has no src directory/);
    assert.match(result.output, /router: a report-only package needs a reason/);
  });

  it("fails on an exclusion of a file that has code of its own", () => {
    const thresholds = strictThresholds();
    thresholds.exclusions.push({ file: "packages/sync/src/crdt/lww.ts", reason: "claimed re-export" });
    const result = run({ thresholds, reference: thresholds });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /unverified exclusion: packages\/sync\/src\/crdt\/lww\.ts:\d+ has code of its own/);
  });

  it("fails on an exclusion of a file that does not exist", () => {
    const thresholds = strictThresholds();
    thresholds.exclusions.push({ file: "packages/sync/src/missing.ts", reason: "stale" });
    const result = run({ thresholds, reference: thresholds });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /exclusion of a file that does not exist: packages\/sync\/src\/missing\.ts/);
  });

  it("fails when a gate threshold is lowered below the reference", () => {
    const thresholds = strictThresholds();
    thresholds.packages.sync.functions = 99;
    const result = run({ thresholds });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /ratchet: sync functions threshold lowered from 100% to 99%/);
  });

  it("fails when a gate becomes a report, or a threshold or a package is removed", () => {
    const toReport = strictThresholds();
    toReport.packages.sync = { mode: "report", reason: "silenced" };
    let result = run({ thresholds: toReport });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /ratchet: packages\/sync was a gate at the reference and is now report/);

    const noBranches = strictThresholds();
    delete noBranches.packages.sync.branches;
    result = run({ thresholds: noBranches });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /ratchet: sync branches threshold was removed/);

    const reference = strictThresholds();
    reference.packages["no-longer-here"] = { mode: "report", reason: "x" };
    result = run({ reference });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /ratchet: packages\/no-longer-here was classified at the reference and is no longer/);
  });

  it("fails when the git ratchet reference cannot be read", () => {
    const result = run({ reference: null, extra: ["--ratchet-ref", "refs/heads/no-such-ref-for-coverage-ratchet"] });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /cannot read the ratchet reference refs\/heads\/no-such-ref-for-coverage-ratchet/);
  });
});
