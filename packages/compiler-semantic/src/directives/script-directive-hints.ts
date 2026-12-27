/**
 * @dotmix/compiler-semantic/directives/script-directive-hints — Signal setters and form fields that directive validation reads from a component script (moved verbatim from expr-helpers.ts).
 */

import * as ts from "typescript";
import type { ComponentNode } from "@dotmix/ast";

export interface DirectiveScriptHints {
  readonly signalSetters: ReadonlySet<string>;
  readonly formFieldsByVar: ReadonlyMap<string, ReadonlySet<string>>;
}

export function collectScriptDirectiveHints(ast: ComponentNode): DirectiveScriptHints {
  const signalSetters = new Set<string>();
  const formFieldsByVar = new Map<string, ReadonlySet<string>>();
  if (!ast.script?.content) {
    return { signalSetters, formFieldsByVar };
  }
  const sf = ts.createSourceFile(ast.span.file ?? "script.ts", ast.script.content, ts.ScriptTarget.Latest, true);
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!decl.initializer || !ts.isCallExpression(decl.initializer)) continue;
      const calleeText = ts.isIdentifier(decl.initializer.expression) ? decl.initializer.expression.text : "";
      if ((calleeText === "signal" || calleeText === "createSignal") && ts.isArrayBindingPattern(decl.name)) {
        const setterElem = decl.name.elements[1];
        if (setterElem && ts.isBindingElement(setterElem) && ts.isIdentifier(setterElem.name)) {
          signalSetters.add(setterElem.name.text);
        }
      } else if (calleeText === "createForm" && ts.isIdentifier(decl.name)) {
        const arg0 = decl.initializer.arguments[0];
        if (arg0 && ts.isObjectLiteralExpression(arg0)) {
          const fieldNames = new Set<string>();
          const readPropName = (name: ts.PropertyName): string | undefined =>
            ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
          const initialProp = arg0.properties.find((prop) => {
            if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) return false;
            const propName = readPropName(prop.name);
            return propName === "initialValues" || propName === "initial";
          });
          const sourceObj = initialProp
            ? (ts.isPropertyAssignment(initialProp) && ts.isObjectLiteralExpression(initialProp.initializer)
                ? initialProp.initializer
                : undefined)
            : arg0;
          if (sourceObj) {
            for (const prop of sourceObj.properties) {
              if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue;
              const fieldName = readPropName(prop.name);
              if (fieldName) fieldNames.add(fieldName);
            }
          }
          if (fieldNames.size > 0) formFieldsByVar.set(decl.name.text, fieldNames);
        }
      }
    }
  }
  return { signalSetters, formFieldsByVar };
}
