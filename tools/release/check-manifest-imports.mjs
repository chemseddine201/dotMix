/* global process, console */
// Compares every workspace package's imports with its package.json (AR-1, AR-2).
//
//   node tools/release/check-manifest-imports.mjs [--root <dir>] [--json]
//
// Imports are read with the TypeScript parser from packages/*/src/**/*.ts and editors/*/src/**/*.ts:
// static `import`/`export ... from` (type-only included, because emitted declarations keep them),
// `import x = require()`, `require()` and `import()` with a literal specifier. Imports inside
// strings or comments (for example generated code) are not imports. node: and bare Node built-in
// specifiers and relative paths are ignored.
//
// It fails when a package imports a package that is not in its dependencies, peerDependencies or
// optionalDependencies (undeclared), or declares one it never imports (unused), unless the unused
// entry is listed in ALLOWED_UNUSED below with the reason it is kept.
import fs from "node:fs";
import path from "node:path";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const ALLOWED_UNUSED = Object.freeze({
  "@dotmix/image": {
    sharp: "optional peer loaded with a computed dynamic import (build.ts loadSharp), so the parser cannot see it"
  },
  "@dotmix/sanitizer-dompurify": {
    dompurify: "optional peer: the DOMPurify instance is passed in or read from globalThis.DOMPurify, never imported"
  },
  "@dotmix/compiler-css": {
    sass: "optional peer that no code loads (built-in preprocessor); kept pending an owner decision",
    less: "optional peer that no code loads (built-in preprocessor); kept pending an owner decision",
    postcss: "optional peer that no code loads (built-in preprocessor); kept pending an owner decision"
  }
});

// Undeclared imports allowed only because every one of them is `import type` (erased from the
// emitted JavaScript and declarations). The check fails if any such import stops being type-only.
export const ALLOWED_UNDECLARED_TYPE_ONLY = Object.freeze({
  "@dotmix/runtime": {
    "@dotmix/diagnostics": "the runtime has zero dependencies; errors.ts mirrors the codes and imports only the DiagnosticCode type"
  }
});

const BUILTINS = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

function packageNameOf(specifier) {
  if (specifier.startsWith(".") || specifier.startsWith("/") || BUILTINS.has(specifier) || specifier.startsWith("node:")) return null;
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

function listSourceFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  const out = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (/\.(ts|tsx|mts|cts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

export function collectImports(fileName, text) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const specifiers = [];
  const add = (specifier, typeOnly) => specifiers.push({ specifier, typeOnly });
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const typeOnly = Boolean(clause && (clause.isTypeOnly ||
        (!clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((element) => element.isTypeOnly))));
      add(node.moduleSpecifier.text, typeOnly);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      add(node.moduleSpecifier.text, node.isTypeOnly);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteral(node.moduleReference.expression)) {
      add(node.moduleReference.expression.text, node.isTypeOnly);
    } else if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0])) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (isDynamicImport || isRequire) add(node.arguments[0].text, false);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      add(node.argument.literal.text, true);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specifiers;
}

export function checkWorkspace(root) {
  const problems = [];
  const report = [];
  for (const group of ["packages", "editors"]) {
    const groupDir = path.join(root, group);
    if (!fs.existsSync(groupDir)) continue;
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      const packageDir = path.join(groupDir, entry.name);
      const manifestPath = path.join(packageDir, "package.json");
      if (!entry.isDirectory() || !fs.existsSync(manifestPath)) continue;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      const declared = new Set([
        ...Object.keys(manifest.dependencies ?? {}),
        ...Object.keys(manifest.peerDependencies ?? {}),
        ...Object.keys(manifest.optionalDependencies ?? {})
      ]);
      const used = new Map();
      for (const file of listSourceFiles(path.join(packageDir, "src"))) {
        for (const { specifier, typeOnly } of collectImports(file, fs.readFileSync(file, "utf8"))) {
          const name = packageNameOf(specifier);
          if (!name || name === manifest.name) continue;
          const record = used.get(name) ?? { firstFile: path.relative(root, file), valueFile: null };
          if (!typeOnly && !record.valueFile) record.valueFile = path.relative(root, file);
          used.set(name, record);
        }
      }
      const allowed = ALLOWED_UNUSED[manifest.name] ?? {};
      const typeOnlyAllowed = ALLOWED_UNDECLARED_TYPE_ONLY[manifest.name] ?? {};
      for (const [name, { firstFile, valueFile }] of used) {
        if (name === "vscode" && manifest.engines?.vscode) continue; // provided by the editor host
        if (name.startsWith("@types/")) continue;
        if (declared.has(name)) continue;
        if (typeOnlyAllowed[name] && !valueFile) continue;
        problems.push(valueFile && typeOnlyAllowed[name]
          ? `${manifest.name}: ${name} is allowed only as a type-only import, but ${valueFile} imports a value from it`
          : `${manifest.name}: imports ${name} (first in ${firstFile}) but does not declare it`);
      }
      for (const name of Object.keys(typeOnlyAllowed)) {
        if (!used.has(name) || declared.has(name)) problems.push(`${manifest.name}: ALLOWED_UNDECLARED_TYPE_ONLY lists ${name}, which is not an undeclared import (stale entry)`);
      }
      for (const name of declared) {
        if (used.has(name)) continue;
        if (allowed[name]) continue;
        problems.push(`${manifest.name}: declares ${name} but never imports it`);
      }
      for (const name of Object.keys(allowed)) {
        if (!declared.has(name)) problems.push(`${manifest.name}: ALLOWED_UNUSED lists ${name}, which is not declared (stale entry)`);
        else if (used.has(name)) problems.push(`${manifest.name}: ALLOWED_UNUSED lists ${name}, which is imported (stale entry)`);
      }
      report.push({ package: manifest.name, declared: [...declared].sort(), imported: [...used.keys()].sort() });
    }
  }
  return { problems, report };
}

// fileURLToPath, as the other release tools do: a URL pathname is "/C:/..." on Windows and never
// equals the resolved script path there, so the check would exit 0 without running.
const isMain = Boolean(process.argv[1]) && fs.realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const rootIndex = args.indexOf("--root");
  const root = rootIndex >= 0 ? path.resolve(args[rootIndex + 1]) : process.cwd();
  const { problems, report } = checkWorkspace(root);
  if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
  if (problems.length > 0) {
    console.error(`Manifest import check failed (${problems.length}):\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`Manifest import check passed: ${report.length} packages, imports match declarations.`);
}
