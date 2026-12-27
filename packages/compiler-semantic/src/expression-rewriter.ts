/**
 * @dotmix/compiler-semantic/expression-rewriter — AST-based expression transformer for code generation (Guardrail D).
 */

import type { ESTreeNode } from "@dotmix/ast";
import { rewriteExpressionText } from "./directives/bare-getter-tracking.js";

/**
 * AST-based expression transformer for code generation (Guardrail D: zero regexes).
 * Rewrites referenced `{#each}` loop variables to their signal getter calls (e.g. `item` -> `__get_item()`)
 * and strips TypeScript type assertions (`as T`, `!`, `satisfies T`) using exact AST offsets.
 */
export function transformExpressionAstToJs(
  rawExpression: string,
  expressionAst: ESTreeNode,
  loopGetterMap: ReadonlyMap<string, string>
): string {
  return rewriteExpressionText(
    rawExpression,
    expressionAst,
    new Set(),
    (name) => {
      const getterName = loopGetterMap.get(name);
      return getterName === undefined ? undefined : `${getterName}()`;
    },
    { visitAssertionChildren: true, expandShorthand: true, stripFunctionTypeAnnotations: true }
  );
}
