/* global process, console */
// API snapshot of the compiled @dotmix/sync package, used to prove that a refactor moved code verbatim.
// For every module under packages/sync/dist it records each export name and a fingerprint:
// the sha256 of the source text for functions and classes, and of util.inspect() for other values.
//
//   node tools/sync-refactor/api-snapshot.mjs --write tools/sync-refactor/api-baseline.json
//   node tools/sync-refactor/api-snapshot.mjs --check tools/sync-refactor/api-baseline.json
//
// --check fails when a module recorded in the baseline is missing, or when any of its exports
// is missing, added, or has a different fingerprint. Modules that are new since the baseline are listed.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import util from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const distributionRoot = path.join(repositoryRoot, "packages/sync/dist");

function listModules(directory) {
  const modules = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      modules.push(...listModules(fullPath));
    } else if (entry.name.endsWith(".js")) {
      modules.push(path.relative(distributionRoot, fullPath).split(path.sep).join("/"));
    }
  }
  return modules.sort();
}

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function fingerprint(value) {
  if (typeof value === "function") {
    return { kind: "function", source: sha256(Function.prototype.toString.call(value)) };
  }
  return { kind: typeof value, value: sha256(util.inspect(value, { depth: 6, sorted: true, maxArrayLength: Infinity, maxStringLength: Infinity })) };
}

async function takeSnapshot() {
  const snapshot = {};
  for (const modulePath of listModules(distributionRoot)) {
    const namespace = await import(pathToFileURL(path.join(distributionRoot, modulePath)).href);
    const exportsRecord = {};
    for (const exportName of Object.keys(namespace).sort()) {
      exportsRecord[exportName] = fingerprint(namespace[exportName]);
    }
    snapshot[modulePath] = exportsRecord;
  }
  return snapshot;
}

const [mode, snapshotFile] = process.argv.slice(2);
if ((mode !== "--write" && mode !== "--check") || !snapshotFile) {
  console.error("Usage: api-snapshot.mjs --write|--check <snapshot.json>");
  process.exit(2);
}

const current = await takeSnapshot();
if (mode === "--write") {
  fs.writeFileSync(snapshotFile, JSON.stringify(current, null, 2) + "\n");
  const exportCount = Object.values(current).reduce((sum, record) => sum + Object.keys(record).length, 0);
  console.log(`Wrote ${Object.keys(current).length} modules, ${exportCount} exports to ${snapshotFile}`);
  process.exit(0);
}

const baseline = JSON.parse(fs.readFileSync(snapshotFile, "utf8"));
const problems = [];
for (const [modulePath, baselineExports] of Object.entries(baseline)) {
  const currentExports = current[modulePath];
  if (!currentExports) {
    problems.push(`missing module dist/${modulePath}`);
    continue;
  }
  for (const [exportName, expected] of Object.entries(baselineExports)) {
    const actual = currentExports[exportName];
    if (!actual) {
      problems.push(`dist/${modulePath}: export ${exportName} is missing`);
    } else if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      problems.push(`dist/${modulePath}: export ${exportName} changed (${JSON.stringify(expected)} -> ${JSON.stringify(actual)})`);
    }
  }
  for (const exportName of Object.keys(currentExports)) {
    if (!(exportName in baselineExports)) {
      problems.push(`dist/${modulePath}: export ${exportName} was added`);
    }
  }
}
const newModules = Object.keys(current).filter((modulePath) => !(modulePath in baseline));
for (const modulePath of newModules) {
  console.log(`new module dist/${modulePath} (${Object.keys(current[modulePath]).length} exports)`);
}
if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(`API snapshot differs from ${snapshotFile}: ${problems.length} problem(s).`);
  process.exit(1);
}
console.log(`API snapshot identical to ${snapshotFile}: ${Object.keys(baseline).length} baseline modules checked, ${newModules.length} new module(s).`);
