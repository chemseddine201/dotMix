/**
 * @dotmix/compiler-semantic/directives/lower-composition — Lowering of the composition directive components: Include, IncludeFirst.
 */

import {
  createDirectiveNode,
  deepFreeze,
  type ComponentCallNode,
  type IncludeFirstNode,
  type IncludeNode,
  type TemplateNode
} from "@dotmix/ast";
import { DiagnosticCodes, type Diagnostic } from "@dotmix/diagnostics";
import {
  extractAttrExpression,
  extractPropAsTemplateNodes,
  findAttr,
  pushDirectiveError,
  splitPrimaryAndElseChildren,
  type ImportedDirectiveTarget
} from "./directive-component-reader.js";

export function lowerCompositionDirectiveComponent(
  node: ComponentCallNode,
  importedName: string,
  lookup: ReadonlyMap<string, ImportedDirectiveTarget>,
  diagnostics: Diagnostic[],
  lowerList: (list: readonly TemplateNode[]) => readonly TemplateNode[]
): TemplateNode | null {
  switch (importedName) {
    case "Include": {
      const compSlice = extractAttrExpression(findAttr(node, "component"), node.span);
      if (!compSlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<Include>' requires a 'component' prop.", node.span);
        return node;
      }
      const propsSlice = extractAttrExpression(findAttr(node, "props"), node.span);
      const condSlice = extractAttrExpression(findAttr(node, "condition"), node.span);
      const unlessSlice = extractAttrExpression(findAttr(node, "unless"), node.span);
      const pendingProp = extractPropAsTemplateNodes(findAttr(node, "pending"));
      const fallbackProp = extractPropAsTemplateNodes(findAttr(node, "fallback"));
      return createDirectiveNode<IncludeNode>({
        type: "Include",
        form: "component",
        component: compSlice.expression,
        rawComponent: compSlice.raw,
        props: propsSlice ? propsSlice.expression : null,
        rawProps: propsSlice ? propsSlice.raw : null,
        condition: condSlice ? condSlice.expression : null,
        rawCondition: condSlice ? condSlice.raw : null,
        unless: unlessSlice ? unlessSlice.expression : null,
        rawUnless: unlessSlice ? unlessSlice.raw : null,
        pending: pendingProp ? lowerList(pendingProp.nodes) : deepFreeze([]),
        fallback: fallbackProp ? lowerList(fallbackProp.nodes) : deepFreeze([]),
        span: node.span
      });
    }

    case "IncludeFirst": {
      const candSlice = extractAttrExpression(findAttr(node, "candidates"), node.span);
      if (!candSlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<IncludeFirst>' requires a 'candidates' prop.", node.span);
        return node;
      }
      const propsSlice = extractAttrExpression(findAttr(node, "props"), node.span);
      const pendingProp = extractPropAsTemplateNodes(findAttr(node, "pending"));
      const { primaryChildren, elseNodes } = splitPrimaryAndElseChildren(node, lookup, diagnostics, lowerList, "fallback");
      const pendingNodes = pendingProp ? lowerList(pendingProp.nodes) : lowerList(primaryChildren);
      return createDirectiveNode<IncludeFirstNode>({
        type: "IncludeFirst",
        form: "component",
        candidates: candSlice.expression,
        rawCandidates: candSlice.raw,
        props: propsSlice ? propsSlice.expression : null,
        rawProps: propsSlice ? propsSlice.raw : null,
        pending: pendingNodes,
        fallback: elseNodes ?? deepFreeze([]),
        span: node.span
      });
    }

    default:
      return null;
  }
}
