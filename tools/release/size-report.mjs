/* global process, console, Buffer */
// Size report (report only, never fails, never writes budgets): what a user downloads and what they ship.
//
//   node tools/release/size-report.mjs                 table for every public package with a dist
//   node tools/release/size-report.mjs --json          the same as JSON
//   node tools/release/size-report.mjs --root <dir>    measure another built checkout (e.g. a worktree of master)
//   node tools/release/size-report.mjs --compare <before.json> <after.json>    per-package deltas
//
// Published size: `npm pack --dry-run --json` (tarball bytes, unpacked bytes, files by kind).
// User cost per entry point (main, every "exports" target, and for @dotmix/sync every public deep path
// in tools/sync-refactor/api-baseline.json): the modules reachable through static import/export from
// that file, own package only and with @dotmix/* workspace dependencies, as raw bytes, gzip -9 of the
// concatenation, and the same with comments removed by the TypeScript printer. That last figure is NOT
// minified output: the repository has no minifier and the task allows no new dependency.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDirectory, "..", "..");
const gzip = (text) => zlib.gzipSync(Buffer.from(text), { level: 9 }).length;

/** Static and dynamic module specifiers of a JavaScript file. */
export function moduleSpecifiers(text, fileName = "module.js") {
  const sourceFile = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const staticSpecifiers = [];
  const dynamicSpecifiers = [];
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      staticSpecifiers.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      dynamicSpecifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { staticSpecifiers, dynamicSpecifiers };
}

function stripComments(text, fileName) {
  const sourceFile = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  return ts.createPrinter({ removeComments: true }).printFile(sourceFile);
}

function readManifest(directory) {
  return JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
}

/** Map of workspace package name -> directory. */
export function workspacePackages(root) {
  const packages = new Map();
  const packagesRoot = path.join(root, "packages");
  for (const name of fs.readdirSync(packagesRoot).sort()) {
    const directory = path.join(packagesRoot, name);
    if (fs.existsSync(path.join(directory, "package.json"))) packages.set(readManifest(directory).name, directory);
  }
  return packages;
}

function exportTargets(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (value && typeof value === "object") {
    for (const [condition, nested] of Object.entries(value)) if (condition !== "types") exportTargets(nested, out);
  }
  return out;
}

/** Entry files (absolute) of a package: main, every exports target, and listed deep paths. */
export function entryPoints(root, directory) {
  const manifest = readManifest(directory);
  const entries = new Set();
  if (manifest.main) entries.add(path.join(directory, manifest.main));
  for (const target of exportTargets(manifest.exports)) if (target.endsWith(".js") && !target.includes("*")) entries.add(path.join(directory, target));
  if (manifest.name === "@dotmix/sync") {
    // The deep-path list always comes from this checkout, so a --root measurement of an older tree is
    // compared over the same public paths.
    const baseline = path.join(defaultRoot, "tools/sync-refactor/api-baseline.json");
    if (fs.existsSync(baseline)) for (const deepPath of Object.keys(JSON.parse(fs.readFileSync(baseline, "utf8")))) entries.add(path.join(directory, "dist", deepPath));
  }
  return [...entries].filter((file) => fs.existsSync(file)).sort();
}

function resolveSpecifier(specifier, fromFile, packages) {
  if (specifier.startsWith(".")) return { file: path.resolve(path.dirname(fromFile), specifier) };
  const match = /^(@[^/]+\/[^/]+|[^@/][^/]*)(\/.*)?$/.exec(specifier);
  const packageName = match?.[1];
  if (!packages.has(packageName)) return { external: specifier };
  const directory = packages.get(packageName);
  if (match[2]) return { file: path.join(directory, match[2]), workspace: packageName };
  const manifest = readManifest(directory);
  const target = exportTargets(manifest.exports?.["."] ?? manifest.exports)[0] ?? manifest.main ?? "index.js";
  return { file: path.join(directory, target), workspace: packageName };
}

/** Static closure of an entry file. `followWorkspace` also walks into other @dotmix packages. */
export function closure(entry, packages, followWorkspace) {
  const seen = new Set();
  const externals = new Set();
  let dynamicImports = 0;
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop();
    if (seen.has(file) || !fs.existsSync(file)) continue;
    seen.add(file);
    const { staticSpecifiers, dynamicSpecifiers } = moduleSpecifiers(fs.readFileSync(file, "utf8"), file);
    dynamicImports += dynamicSpecifiers.length;
    for (const specifier of staticSpecifiers) {
      const resolved = resolveSpecifier(specifier, file, packages);
      if (resolved.external) externals.add(resolved.external);
      else if (!resolved.workspace || followWorkspace) stack.push(resolved.file);
      else externals.add(specifier);
    }
  }
  return { files: [...seen].sort(), externals: [...externals].sort(), dynamicImports };
}

function cost(files) {
  const text = files.map((file) => fs.readFileSync(file, "utf8")).join("\n");
  const stripped = files.map((file) => stripComments(fs.readFileSync(file, "utf8"), file)).join("\n");
  return { modules: files.length, rawBytes: Buffer.byteLength(text), gzipBytes: gzip(text), noCommentsBytes: Buffer.byteLength(stripped), noCommentsGzipBytes: gzip(stripped) };
}

function published(directory) {
  const result = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: directory, encoding: "utf8", shell: process.platform === "win32" });
  if (result.status !== 0) return { error: (result.stderr || "npm pack failed").trim().split("\n").pop() };
  const [pack] = JSON.parse(result.stdout);
  const byKind = {};
  for (const file of pack.files) {
    const kind = file.path.endsWith(".d.ts") ? "d.ts" : file.path.endsWith(".js.map") || file.path.endsWith(".d.ts.map") ? "map" : file.path.endsWith(".js") ? "js" : "other";
    byKind[kind] = byKind[kind] ?? { files: 0, bytes: 0 };
    byKind[kind].files += 1;
    byKind[kind].bytes += file.size;
  }
  return { tarballBytes: pack.size, unpackedBytes: pack.unpackedSize, files: pack.files.length, byKind };
}

export function sizeReport(root = defaultRoot) {
  const packages = workspacePackages(root);
  const report = {};
  for (const [name, directory] of packages) {
    const manifest = readManifest(directory);
    if (manifest.private || !fs.existsSync(path.join(directory, "dist"))) continue;
    const entries = {};
    for (const entry of entryPoints(root, directory)) {
      const own = closure(entry, packages, false);
      const withWorkspace = closure(entry, packages, true);
      entries[path.relative(directory, entry).split(path.sep).join("/")] = {
        own: cost(own.files),
        withWorkspace: cost(withWorkspace.files),
        externals: withWorkspace.externals,
        dynamicImports: own.dynamicImports
      };
    }
    report[name] = { published: published(directory), entries };
  }
  return report;
}

function printReport(report) {
  for (const [name, { published: pub, entries }] of Object.entries(report)) {
    const kinds = pub.error ? pub.error : Object.entries(pub.byKind).map(([kind, v]) => `${kind} ${v.files}/${v.bytes} B`).join(", ");
    console.log(`\n${name}  published: ${pub.error ? "unavailable" : `tarball ${pub.tarballBytes} B, unpacked ${pub.unpackedBytes} B, ${pub.files} files`} (${kinds})`);
    for (const [entry, e] of Object.entries(entries)) {
      console.log(
        `  ${entry.padEnd(44)} own ${String(e.own.modules).padStart(3)} mod ${String(e.own.gzipBytes).padStart(7)} gz ${String(e.own.noCommentsGzipBytes).padStart(7)} gz-nc` +
          ` | +workspace ${String(e.withWorkspace.modules).padStart(3)} mod ${String(e.withWorkspace.gzipBytes).padStart(7)} gz ${String(e.withWorkspace.noCommentsGzipBytes).padStart(7)} gz-nc` +
          (e.externals.length ? ` | external: ${e.externals.join(", ")}` : "")
      );
    }
  }
}

function compare(beforeFile, afterFile) {
  const before = JSON.parse(fs.readFileSync(beforeFile, "utf8"));
  const after = JSON.parse(fs.readFileSync(afterFile, "utf8"));
  const delta = (a, b) => (a === undefined || b === undefined ? "n/a" : `${b - a >= 0 ? "+" : ""}${b - a}`);
  for (const name of Object.keys(after)) {
    const b = before[name];
    const a = after[name];
    console.log(`\n${name}: tarball ${delta(b?.published.tarballBytes, a.published.tarballBytes)} B, unpacked ${delta(b?.published.unpackedBytes, a.published.unpackedBytes)} B`);
    for (const kind of new Set([...Object.keys(b?.published.byKind ?? {}), ...Object.keys(a.published.byKind ?? {})])) {
      console.log(`  ${kind.padEnd(6)} files ${delta(b?.published.byKind?.[kind]?.files ?? 0, a.published.byKind?.[kind]?.files ?? 0)}, bytes ${delta(b?.published.byKind?.[kind]?.bytes ?? 0, a.published.byKind?.[kind]?.bytes ?? 0)}`);
    }
    for (const [entry, e] of Object.entries(a.entries)) {
      const old = b?.entries[entry];
      console.log(
        `  ${entry.padEnd(44)} own gz ${delta(old?.own.gzipBytes, e.own.gzipBytes)} (nc ${delta(old?.own.noCommentsGzipBytes, e.own.noCommentsGzipBytes)}), modules ${delta(old?.own.modules, e.own.modules)}` +
          ` | +workspace gz ${delta(old?.withWorkspace.gzipBytes, e.withWorkspace.gzipBytes)} (nc ${delta(old?.withWorkspace.noCommentsGzipBytes, e.withWorkspace.noCommentsGzipBytes)})`
      );
    }
  }
}

const isDirectExecution = process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  const args = process.argv.slice(2);
  const rootIndex = args.indexOf("--root");
  const root = rootIndex >= 0 ? path.resolve(args[rootIndex + 1]) : defaultRoot;
  if (args[0] === "--compare") compare(args[1], args[2]);
  else if (args.includes("--json")) console.log(JSON.stringify(sizeReport(root), null, 2));
  else printReport(sizeReport(root));
}
