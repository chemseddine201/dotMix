/**
 * @dotmix/compiler-semantic/directives/lower-server-rendering — Lowering of the server-rendering directive components: Session, Json.
 */

import {
  createDirectiveNode,
  type ComponentCallNode,
  type JsonNode,
  type SessionBlockNode,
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

export function lowerServerRenderingDirectiveComponent(
  node: ComponentCallNode,
  importedName: string,
  lookup: ReadonlyMap<string, ImportedDirectiveTarget>,
  diagnostics: Diagnostic[],
  lowerList: (list: readonly TemplateNode[]) => readonly TemplateNode[]
): TemplateNode | null {
  switch (importedName) {
    case "Session": {
      const keySlice = extractAttrExpression(findAttr(node, "key"), node.span);
      if (!keySlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<Session>' requires a 'key' prop.", node.span);
        return node;
      }
      const { primaryChildren, elseNodes } = splitPrimaryAndElseChildren(node, lookup, diagnostics, lowerList);
      const { params, nodes } = extractChildRenderOrNodes(primaryChildren, lowerList);
      const boundIdent = params[0] ?? null;
      return createDirectiveNode<SessionBlockNode>({
        type: "SessionBlock",
        form: "component",
        key: keySlice.expression,
        rawKey: keySlice.raw,
        asIdentifier: boundIdent,
        consequent: rewriteEachIndexInTemplateTree(nodes, boundIdent),
        alternate: elseNodes,
        span: node.span
      });
    }

    case "Json": {
      const idSlice = extractAttrExpression(findAttr(node, "id"), node.span);
      const dataSlice = extractAttrExpression(findAttr(node, "data"), node.span);
      if (!idSlice || !dataSlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<Json>' requires 'id' and 'data' props.", node.span);
        return node;
      }
      return createDirectiveNode<JsonNode>({
        type: "Json",
        form: "component",
        id: idSlice.expression,
        rawId: idSlice.raw,
        data: dataSlice.expression,
        rawData: dataSlice.raw,
        span: node.span
      });
    }

    default:
      return null;
  }
}
