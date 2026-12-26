/**
 * @dotmix/compiler-semantic/directives/lower-environment — Lowering of the environment-and-context directive component: Context.
 */

import {
  createDirectiveNode,
  type ComponentCallNode,
  type ContextBlockNode,
  type TemplateNode
} from "@dotmix/ast";
import { DiagnosticCodes, type Diagnostic } from "@dotmix/diagnostics";
import { rewriteEachIndexInTemplateTree } from "./expr-each-helpers.js";
import {
  extractAttrExpression,
  extractChildRenderOrNodes,
  findAttr,
  pushDirectiveError,
  splitPrimaryAndElseChildren,
  type ImportedDirectiveTarget
} from "./directive-component-reader.js";

export function lowerEnvironmentDirectiveComponent(
  node: ComponentCallNode,
  importedName: string,
  lookup: ReadonlyMap<string, ImportedDirectiveTarget>,
  diagnostics: Diagnostic[],
  lowerList: (list: readonly TemplateNode[]) => readonly TemplateNode[]
): TemplateNode | null {
  switch (importedName) {
    case "Context": {
      const ofSlice = extractAttrExpression(findAttr(node, "of"), node.span);
      if (!ofSlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<Context>' requires an 'of' prop.", node.span);
        return node;
      }
      const { primaryChildren, elseNodes } = splitPrimaryAndElseChildren(node, lookup, diagnostics, lowerList);
      const { params, nodes } = extractChildRenderOrNodes(primaryChildren, lowerList);
      const boundIdent = params[0] ?? null;
      return createDirectiveNode<ContextBlockNode>({
        type: "ContextBlock",
        form: "component",
        contextExpr: ofSlice.expression,
        rawContextExpr: ofSlice.raw,
        asIdentifier: boundIdent,
        consequent: rewriteEachIndexInTemplateTree(nodes, boundIdent),
        alternate: elseNodes,
        span: node.span
      });
    }

    default:
      return null;
  }
}
