/* global process, console */
// Per-package coverage gates over Node's lcov report (run `npm run test:coverage` first).
//
//   node tools/coverage/check.mjs                 check coverage/lcov.info against coverage/thresholds.json
//   node tools/coverage/check.mjs --suggest       also print each package's measured value rounded down
//   node tools/coverage/check.mjs --lcov <file> --thresholds <file>
//   node tools/coverage/check.mjs --ratchet-ref <git ref>         compare thresholds with the merge base (default
//                                                               COVERAGE_RATCHET_REF, else origin/master)
//   node tools/coverage/check.mjs --ratchet-thresholds <file>     compare thresholds with a file instead
//
// Rules:
// - Every .ts file under packages/<package>/src counts. A file that no test loaded is missing from the
//   report and counts as 0%: all of its lines, and a static count of its functions and branch outcomes.
// - A coverage-ignore comment (node:coverage, c8, v8 or istanbul ignore) in any packages/*/src file fails.
// - Exclusions live only in thresholds.json, each with a reason; an exclusion of a file that does not
//   exist fails, so the list cannot go stale.
// - A "gate" package fails when lines, branches or functions fall below its threshold. Thresholds only
//   move up: when a measured value is a whole point or more above its threshold, the new value is printed.
// - A "report" package is printed and never fails.
// - Every packages/<name> with a src directory must be classified (gate or report with a reason).
// - An exclusion must be verifiably re-export-only (no code of its own); anything else fails.
// - The lcov report may hold one record per source file: a second SF for the same file fails, because it
//   would silently overwrite the first.
// - Ratchet: a gate threshold lower than at the reference, a gate turned into a report, or a classified
//   package or threshold removed since the reference fails. An unreadable reference fails.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { fileURLToPath } from "node:url";
import { classificationFailures, exclusionFailures, ratchetFailures, readRatchetReference } from "./rules.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const argumentList = process.argv.slice(2);
const optionValue = (name, fallback) => {
  const index = argumentList.indexOf(name);
  return index >= 0 && argumentList[index + 1] ? argumentList[index + 1] : fallback;
};
const lcovPath = path.resolve(repositoryRoot, optionValue("--lcov", "coverage/lcov.info"));
const thresholdsPath = path.resolve(repositoryRoot, optionValue("--thresholds", "coverage/thresholds.json"));
const suggest = argumentList.includes("--suggest");
const METRICS = ["lines", "branches", "functions"];
const ratchetFile = optionValue("--ratchet-thresholds", null);
const ratchetRef = optionValue("--ratchet-ref", process.env.COVERAGE_RATCHET_REF || "origin/master");
const COVERAGE_IGNORE = /(node:coverage\s+(ignore|disable))|((c8|v8|istanbul)\s+ignore)/;

const failures = [];
const toPosix = (filePath) => filePath.split(path.sep).join("/");

function readLcov(filePath) {
  if (!fs.existsSync(filePath)) {
    console.error(`Coverage report not found: ${filePath}. Run npm run test:coverage first.`);
    process.exit(2);
  }
  const records = new Map();
  let current = null;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const separator = line.indexOf(":");
    const key = separator >= 0 ? line.slice(0, separator) : line;
    const value = separator >= 0 ? line.slice(separator + 1) : "";
    if (key === "SF") {
      const sourcePath = toPosix(path.isAbsolute(value) ? path.relative(repositoryRoot, value) : value);
      current = { lines: [0, 0], branches: [0, 0], functions: [0, 0] };
      if (records.has(sourcePath)) failures.push(`duplicate lcov record for ${sourcePath}: a second SF would overwrite the first`);
      records.set(sourcePath, current);
    } else if (current) {
      if (key === "LH") current.lines[0] = Number(value);
      if (key === "LF") current.lines[1] = Number(value);
      if (key === "BRH") current.branches[0] = Number(value);
      if (key === "BRF") current.branches[1] = Number(value);
      if (key === "FNH") current.functions[0] = Number(value);
      if (key === "FNF") current.functions[1] = Number(value);
      if (key === "end_of_record") current = null;
    }
  }
  return records;
}

function listSourceFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs
    .readdirSync(directory, { recursive: true })
    .map((entry) => toPosix(path.join(directory, entry)))
    .filter((entry) => entry.endsWith(".ts") && !entry.endsWith(".d.ts"))
    .map((entry) => toPosix(path.relative(repositoryRoot, entry)))
    .sort();
}

// Static totals for a file that no test loaded: every physical line, every function-like node,
// and two outcomes per two-way branch point (one per switch case and catch clause).
function staticTotals(relativePath) {
  const text = fs.readFileSync(path.join(repositoryRoot, relativePath), "utf8");
  const sourceFile = ts.createSourceFile(relativePath, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  let functions = 0;
  let branches = 0;
  const visit = (node) => {
    if (
      ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)
    ) {
      if (node.body) functions += 1;
    }
    if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) branches += 2;
    if (ts.isCaseClause(node) || ts.isDefaultClause(node) || ts.isCatchClause(node)) branches += 1;
    if (
      ts.isBinaryExpression(node) &&
      [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)
    ) {
      branches += 2;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { lines: [0, text.split(/\r?\n/).length - (text.endsWith("\n") ? 1 : 0)], branches: [0, branches], functions: [0, functions] };
}

const percent = ([hit, found]) => (found === 0 ? 100 : (100 * hit) / found);
const format = (value) => value.toFixed(2).padStart(6);

const thresholds = JSON.parse(fs.readFileSync(thresholdsPath, "utf8"));
const exclusions = new Map();
for (const exclusion of thresholds.exclusions ?? []) {
  if (!exclusion.file || !exclusion.reason || !String(exclusion.reason).trim()) {
    failures.push(`exclusion without a file and a reason: ${JSON.stringify(exclusion)}`);
    continue;
  }
  if (!fs.existsSync(path.join(repositoryRoot, exclusion.file))) {
    failures.push(`exclusion of a file that does not exist: ${exclusion.file}`);
  }
  exclusions.set(exclusion.file, exclusion.reason);
}

for (const sourceFile of listSourceFiles(path.join(repositoryRoot, "packages")).filter((file) => /^packages\/[^/]+\/src\//.test(file))) {
  const lines = fs.readFileSync(path.join(repositoryRoot, sourceFile), "utf8").split(/\r?\n/);
  lines.forEach((line, index) => {
    if (COVERAGE_IGNORE.test(line)) failures.push(`coverage-ignore comment at ${sourceFile}:${index + 1}`);
  });
}

failures.push(...classificationFailures(repositoryRoot, thresholds));
failures.push(...exclusionFailures(repositoryRoot, exclusions));
const reference = readRatchetReference(repositoryRoot, { file: ratchetFile && path.resolve(repositoryRoot, ratchetFile), ref: ratchetRef });
if (reference.failure) failures.push(reference.failure);
else if (!reference.thresholds) console.log(`Ratchet: no coverage/thresholds.json at ${reference.source}; nothing to compare against.`);
else {
  console.log(`Ratchet: thresholds compared with ${reference.source}.`);
  failures.push(...ratchetFailures(thresholds, reference.thresholds));
}

const records = readLcov(lcovPath);
console.log("Package                 Mode    Files  Missing   Lines  Branches  Functions");
for (const [packageName, settings] of Object.entries(thresholds.packages)) {
  const files = listSourceFiles(path.join(repositoryRoot, "packages", packageName, "src")).filter((file) => !exclusions.has(file));
  const totals = { lines: [0, 0], branches: [0, 0], functions: [0, 0] };
  const missing = [];
  for (const file of files) {
    let record = records.get(file);
    if (!record) {
      missing.push(file);
      record = staticTotals(file);
    }
    for (const metric of METRICS) {
      totals[metric][0] += record[metric][0];
      totals[metric][1] += record[metric][1];
    }
  }
  const measured = Object.fromEntries(METRICS.map((metric) => [metric, percent(totals[metric])]));
  console.log(
    `${packageName.padEnd(23)} ${settings.mode.padEnd(6)} ${String(files.length).padStart(6)} ${String(missing.length).padStart(8)}  ${format(measured.lines)}    ${format(measured.branches)}     ${format(measured.functions)}`
  );
  if (missing.length > 0) console.log(`    not loaded by any test (counted as 0%): ${missing.join(", ")}`);
  if (suggest) {
    console.log(`    measured, rounded down: lines ${Math.floor(measured.lines)}, branches ${Math.floor(measured.branches)}, functions ${Math.floor(measured.functions)}`);
  }
  if (settings.mode === "gate") {
    for (const metric of METRICS) {
      const threshold = settings[metric];
      if (typeof threshold !== "number") {
        failures.push(`${packageName}: gate has no ${metric} threshold`);
      } else if (measured[metric] < threshold) {
        failures.push(`${packageName}: ${metric} ${measured[metric].toFixed(2)}% is below the threshold ${threshold}%`);
      } else if (Math.floor(measured[metric]) >= threshold + 1) {
        console.log(`    ${metric} is ${measured[metric].toFixed(2)}%: raise the threshold in coverage/thresholds.json to ${Math.floor(measured[metric])}`);
      }
    }
  } else if (settings.mode !== "report") {
    failures.push(`${packageName}: unknown mode ${settings.mode}`);
  }
}

if (failures.length > 0) {
  console.error("\nCoverage check failed:");
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log("\nCoverage check passed.");
