/* global console, process */
// Runtime import-cycle report for the compiled @dotmix/sync package.
// It reads the import and export-from declarations of every module under packages/sync/dist
// (type-only imports are already erased there) and prints each strongly connected component
// with more than one module, and the folder-level cycles between top-level folders.
// With --source it reads packages/sync/src instead and counts every import, type-only ones included.
//
//   node tools/sync-refactor/cycles.mjs
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const readSource = process.argv.includes("--source");
const distributionRoot = path.join(repositoryRoot, readSource ? "packages/sync/src" : "packages/sync/dist");
const moduleExtension = readSource ? ".ts" : ".js";

function listModules(directory) {
  const modules = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) modules.push(...listModules(fullPath));
    else if (entry.name.endsWith(moduleExtension) && !entry.name.endsWith(".d.ts")) modules.push(path.relative(distributionRoot, fullPath).split(path.sep).join("/"));
  }
  return modules.sort();
}

// A re-export-only module (a barrel, or a stub that keeps an old import path working after its code
// moved) consists only of `export * from` statements. Its edges are also left out in a second view.
const compatibilityModules = new Set();

function importsOf(modulePath) {
  const text = fs.readFileSync(path.join(distributionRoot, modulePath), "utf8");
  const scriptKind = readSource ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sourceFile = ts.createSourceFile(modulePath, text, ts.ScriptTarget.Latest, false, scriptKind);
  const targets = new Set();
  const onlyReExports =
    sourceFile.statements.length > 0 &&
    sourceFile.statements.every(
      (statement) =>
        (ts.isExportDeclaration(statement) && !statement.exportClause && statement.moduleSpecifier) ||
        (ts.isExportDeclaration(statement) && statement.exportClause && statement.exportClause.elements.length === 0 && !statement.moduleSpecifier)
    );
  if (onlyReExports) compatibilityModules.add(modulePath);
  for (const statement of sourceFile.statements) {
    const specifier =
      (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier
        ? statement.moduleSpecifier.text
        : undefined;
    if (specifier && specifier.startsWith(".")) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(modulePath), specifier));
      targets.add(readSource ? target.replace(/\.js$/, ".ts") : target);
    }
  }
  return [...targets].sort();
}

function stronglyConnectedComponents(graph) {
  let index = 0;
  const indexes = new Map();
  const lowLinks = new Map();
  const stack = [];
  const onStack = new Set();
  const components = [];
  function visit(node) {
    indexes.set(node, index);
    lowLinks.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!graph.has(next)) continue;
      if (!indexes.has(next)) {
        visit(next);
        lowLinks.set(node, Math.min(lowLinks.get(node), lowLinks.get(next)));
      } else if (onStack.has(next)) {
        lowLinks.set(node, Math.min(lowLinks.get(node), indexes.get(next)));
      }
    }
    if (lowLinks.get(node) === indexes.get(node)) {
      const component = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      components.push(component.sort());
    }
  }
  for (const node of graph.keys()) if (!indexes.has(node)) visit(node);
  return components;
}

const graph = new Map(listModules(distributionRoot).map((modulePath) => [modulePath, importsOf(modulePath)]));
const moduleCycles = stronglyConnectedComponents(graph).filter((component) => component.length > 1);
const label = readSource ? "source (type imports included)" : "runtime";
console.log(`Report over packages/sync/${readSource ? "src" : "dist"}`);
console.log(`Module-level ${label} cycles: ${moduleCycles.length}`);
for (const component of moduleCycles) console.log(`  [${component.length}] ${component.join(", ")}`);

// Files directly under src/ (index, contracts, the legacy types) are layers of their own, not one folder.
const folderOf = (modulePath) => (modulePath.includes("/") ? modulePath.split("/")[0] : modulePath.replace(/\.(js|ts)$/, ""));

function reportFolders(title, skipModule) {
  const folderGraph = new Map();
  for (const [modulePath, targets] of graph) {
    const from = folderOf(modulePath);
    if (!folderGraph.has(from)) folderGraph.set(from, new Set());
    if (skipModule(modulePath)) continue;
    for (const target of targets) if (folderOf(target) !== from) folderGraph.get(from).add(folderOf(target));
  }
  const folderCycles = stronglyConnectedComponents(new Map([...folderGraph].map(([key, value]) => [key, [...value]]))).filter(
    (component) => component.length > 1
  );
  console.log(`${title}: ${folderCycles.length}`);
  for (const component of folderCycles) console.log(`  [${component.length}] ${component.join(", ")}`);
  const pairs = [];
  for (const [from, targets] of folderGraph) for (const to of targets) if (from < to && folderGraph.get(to)?.has(from)) pairs.push(`${from} <-> ${to}`);
  console.log(`  two-way folder pairs: ${pairs.length}`);
  for (const pair of pairs.sort()) console.log(`    ${pair}`);
}

reportFolders(`Folder-level ${label} cycles`, () => false);
const compatibilityList = [...compatibilityModules].sort();
console.log(`Re-export-only modules (barrels and path-compatibility stubs): ${compatibilityList.length}`);
for (const modulePath of compatibilityList) console.log(`  ${modulePath} -> ${graph.get(modulePath).join(", ")}`);
reportFolders(`Folder-level ${label} cycles without re-export-only modules`, (modulePath) => compatibilityModules.has(modulePath));
