/**
 * @dotmix/compiler-semantic/directives/directive-import-stripping — Removes directive and permission imports from emitted component JavaScript (moved verbatim from expr-helpers.ts).
 */

import * as ts from "typescript";
import { DIRECTIVES_IMPORT_PATH, PERMISSIONS_IMPORT_PATH } from "@dotmix/ast";

const DIRECTIVE_RUNTIME_EXPORTS = new Set(["createAuth", "AuthProvider", "useAuth", "createKeepAlive", "createErrorBoundary"]);

export function stripDirectiveImportsFromJs(jsCode: string, stripCanPermission: boolean, emptyFallback = ""): string {
  if (!jsCode.trim()) return jsCode;
  const sourceFile = ts.createSourceFile("strip.js", jsCode, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const removals: Array<{ start: number; end: number; replacement: string }> = [];

  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const specText = stmt.moduleSpecifier.text;
    const isDirectivesModule = specText === DIRECTIVES_IMPORT_PATH;
    const isPermissionsModule = stripCanPermission && specText === PERMISSIONS_IMPORT_PATH;
    if (!isDirectivesModule && !isPermissionsModule) continue;

    const bindings = stmt.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) {
      if (isDirectivesModule) removals.push({ start: stmt.getFullStart(), end: stmt.getEnd(), replacement: "" });
      continue;
    }

    const remaining = bindings.elements.filter((specifier) => {
      const importedName = (specifier.propertyName ?? specifier.name).text;
      return isDirectivesModule
        ? DIRECTIVE_RUNTIME_EXPORTS.has(importedName) || (!stripCanPermission && importedName === "Can")
        : importedName !== "Can";
    });
    if (remaining.length === 0) removals.push({ start: stmt.getFullStart(), end: stmt.getEnd(), replacement: "" });
    else if (remaining.length < bindings.elements.length) {
      const keptSpecifiers = remaining.map((specifier) => specifier.getText(sourceFile)).join(", ");
      removals.push({ start: bindings.getStart(sourceFile), end: bindings.getEnd(), replacement: `{ ${keptSpecifiers} }` });
    }
  }

  if (removals.length === 0) return jsCode;
  let output = jsCode;
  for (let i = removals.length - 1; i >= 0; i--) {
    const edit = removals[i]!;
    output = output.slice(0, edit.start) + edit.replacement + output.slice(edit.end);
  }
  const trimmed = output.trim();
  return trimmed.length === 0 ? emptyFallback : trimmed;
}
