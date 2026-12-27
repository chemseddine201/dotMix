// Structural rules for tools/coverage/check.mjs. Each function returns a list of failure messages;
// none of them ever relaxes a check, they only add reasons to fail.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import ts from "typescript";

export const METRICS = ["lines", "branches", "functions"];

/** Every packages/<name> that has a src directory must be classified in thresholds.json, and nothing else may be. */
export function classificationFailures(repositoryRoot, thresholds) {
  const failures = [];
  const packagesRoot = path.join(repositoryRoot, "packages");
  const withSources = fs
    .readdirSync(packagesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(packagesRoot, entry.name, "src")))
    .map((entry) => entry.name)
    .sort();
  const classified = thresholds.packages ?? {};
  for (const name of withSources) {
    if (!Object.hasOwn(classified, name)) failures.push(`unclassified package: packages/${name} has sources but no entry in thresholds.json`);
  }
  for (const [name, settings] of Object.entries(classified)) {
    if (!withSources.includes(name)) failures.push(`thresholds.json classifies packages/${name}, which has no src directory`);
    if (settings.mode === "report" && !String(settings.reason ?? "").trim()) failures.push(`${name}: a report-only package needs a reason`);
    if (settings.mode === "gate") {
      for (const metric of METRICS) {
        const value = settings[metric];
        if (typeof value === "number" && !(value >= 0 && value <= 100)) failures.push(`${name}: ${metric} threshold ${value} is not between 0 and 100`);
      }
    }
  }
  return failures;
}

/**
 * An exclusion is verified when the file has no code of its own: only re-export declarations
 * (`export * from`, `export { x } from`, `export type { x } from`) and comments.
 */
export function exclusionFailures(repositoryRoot, exclusions) {
  const failures = [];
  for (const file of exclusions.keys()) {
    const absolute = path.join(repositoryRoot, file);
    if (!fs.existsSync(absolute)) continue; // reported by check.mjs as a stale exclusion
    const sourceFile = ts.createSourceFile(file, fs.readFileSync(absolute, "utf8"), ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
    const offending = sourceFile.statements.find((statement) => !(ts.isExportDeclaration(statement) && statement.moduleSpecifier));
    if (sourceFile.statements.length === 0) {
      failures.push(`unverified exclusion: ${file} has no re-export, so it is not a re-export-only module`);
    } else if (offending) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(offending.getStart(sourceFile));
      failures.push(`unverified exclusion: ${file}:${line + 1} has code of its own, only re-exports may be excluded`);
    }
  }
  return failures;
}

/** Reads the thresholds that the ratchet compares against: a file, or coverage/thresholds.json at the merge base with a git ref. */
export function readRatchetReference(repositoryRoot, { file, ref }) {
  if (file) {
    if (!fs.existsSync(file)) return { failure: `ratchet reference file not found: ${file}` };
    return { thresholds: JSON.parse(fs.readFileSync(file, "utf8")), source: file };
  }
  const git = (...args) => execFileSync("git", args, { cwd: repositoryRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  let base;
  try {
    base = git("merge-base", "HEAD", ref);
  } catch {
    return {
      failure: `cannot read the ratchet reference ${ref}: fetch it (actions/checkout with fetch-depth: 0) or set COVERAGE_RATCHET_REF to a ref that exists`
    };
  }
  try {
    return { thresholds: JSON.parse(git("show", `${base}:coverage/thresholds.json`)), source: `${ref} (merge base ${base.slice(0, 7)})` };
  } catch {
    return { thresholds: null, source: `${ref} (merge base ${base.slice(0, 7)})` };
  }
}

/** Thresholds only move up: compares the current thresholds with the reference ones. */
export function ratchetFailures(current, reference) {
  const failures = [];
  if (!reference) return failures;
  const currentPackages = current.packages ?? {};
  for (const [name, before] of Object.entries(reference.packages ?? {})) {
    const now = currentPackages[name];
    if (!now) {
      failures.push(`ratchet: packages/${name} was classified at the reference and is no longer`);
      continue;
    }
    if (before.mode === "gate" && now.mode !== "gate") {
      failures.push(`ratchet: packages/${name} was a gate at the reference and is now ${now.mode}`);
      continue;
    }
    if (before.mode !== "gate") continue;
    for (const metric of METRICS) {
      if (typeof before[metric] !== "number") continue;
      if (typeof now[metric] !== "number") failures.push(`ratchet: ${name} ${metric} threshold was removed (was ${before[metric]}%)`);
      else if (now[metric] < before[metric]) failures.push(`ratchet: ${name} ${metric} threshold lowered from ${before[metric]}% to ${now[metric]}%`);
    }
  }
  return failures;
}
