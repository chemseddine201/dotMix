/**
 * @dotmix/compiler-semantic/directives/lower-loops — Lowering of the Each directive component (moved verbatim from lower-components.ts).
 */

import {
  createDirectiveNode,
  deepFreeze,
  type ComponentCallNode,
  type EachBlockNode,
  type EachExtNode,
  type TemplateNode
} from "@dotmix/ast";
import { DiagnosticCodes, type Diagnostic } from "@dotmix/diagnostics";
import { extractEachKeyBody, rewriteEachIndexInTemplateTree } from "./expr-each-helpers.js";
import { normalizePredicateToCanonicalArrow } from "./expr-helpers.js";
import {
  extractAttrExpression,
  extractChildRenderOrNodes,
  extractPropAsTemplateNodes,
  findAttr,
  matchBranchComponent,
  pushDirectiveError,
  type ImportedDirectiveTarget
} from "./directive-component-reader.js";

export function lowerEachComponent(
  node: ComponentCallNode,
  lookup: ReadonlyMap<string, ImportedDirectiveTarget>,
  diagnostics: Diagnostic[],
  lowerList: (list: readonly TemplateNode[]) => readonly TemplateNode[]
): TemplateNode {
  const dataSlice = extractAttrExpression(findAttr(node, "data"), node.span);
  if (!dataSlice) {
    pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<Each>' requires a 'data' prop.", node.span);
    return node;
  }
  const renderSlice = extractAttrExpression(findAttr(node, "render"), node.span);
  const asAttr = findAttr(node, "as");
  const asPropName = asAttr?.type === "StaticAttribute" ? asAttr.value : null;
  const fallbackProp = extractPropAsTemplateNodes(findAttr(node, "fallback"));
  const skipSlice = extractAttrExpression(findAttr(node, "skip"), node.span);
  const stopSlice = extractAttrExpression(findAttr(node, "stop"), node.span);
  const keyPropSlice = extractAttrExpression(findAttr(node, "key"), node.span);

  const primaryChildren: TemplateNode[] = [];
  let emptyNodes: readonly TemplateNode[] = fallbackProp ? lowerList(fallbackProp.nodes) : deepFreeze([]);
  let hasEmptyChild = false;

  for (const child of node.children) {
    const emptyComp = matchBranchComponent(child, lookup, "Empty");
    if (emptyComp) {
      if (hasEmptyChild) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_DIRECTIVE_BRANCH_ORDER, "Duplicate '<Empty>' inside '<Each>'.", emptyComp.span);
        continue;
      }
      if (fallbackProp) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_DIRECTIVE_ELSE_CONFLICT, "Cannot specify both 'fallback' prop and '<Empty>' child on '<Each>'.", emptyComp.span);
      }
      hasEmptyChild = true;
      emptyNodes = lowerList(emptyComp.children);
      continue;
    }
    primaryChildren.push(child);
  }

  const { params, nodes } = extractChildRenderOrNodes(primaryChildren, lowerList);
  const itemIdentifier = params[0] ?? asPropName ?? "item";
  const indexIdentifier = params[1] ?? null;
  const normalizedChildren = rewriteEachIndexInTemplateTree(nodes, indexIdentifier);

  const normalizedKey = keyPropSlice
    ? extractEachKeyBody(keyPropSlice.expression, keyPropSlice.raw, itemIdentifier, indexIdentifier)
    : null;
  const keyExpr = normalizedKey
    ? normalizedKey.expression
    : deepFreeze({ type: "Identifier", name: itemIdentifier, start: node.span.start.offset, end: node.span.end.offset, range: [node.span.start.offset, node.span.end.offset] as const, loc: node.span });
  const rawKeyExpr = normalizedKey ? normalizedKey.raw : itemIdentifier;
  const explicitKey = keyPropSlice !== null;

  if (!renderSlice && !skipSlice && !stopSlice && !hasEmptyChild && !fallbackProp) {
    return deepFreeze({
      type: "EachBlock",
      form: "component",
      collection: dataSlice.expression,
      rawCollection: dataSlice.raw,
      itemIdentifier,
      indexIdentifier,
      keyExpression: keyExpr,
      rawKeyExpression: rawKeyExpr,
      explicitKey,
      children: normalizedChildren,
      span: node.span
    }) as EachBlockNode;
  }

  return createDirectiveNode<EachExtNode>({
    type: "EachExtBlock",
    form: "component",
    collection: dataSlice.expression,
    rawCollection: dataSlice.raw,
    itemIdentifier,
    indexIdentifier,
    keyExpression: keyExpr,
    rawKeyExpression: rawKeyExpr,
    explicitKey,
    controls: deepFreeze([]),
    skipExpression: skipSlice ? skipSlice.expression : null,
    rawSkipExpression: skipSlice ? normalizePredicateToCanonicalArrow(skipSlice.expression, skipSlice.raw) : null,
    stopExpression: stopSlice ? stopSlice.expression : null,
    rawStopExpression: stopSlice ? normalizePredicateToCanonicalArrow(stopSlice.expression, stopSlice.raw) : null,
    renderComponent: renderSlice ? renderSlice.expression : null,
    rawRenderComponent: renderSlice ? renderSlice.raw : null,
    renderPropName: asPropName ?? (renderSlice ? "item" : null),
    children: normalizedChildren,
    empty: emptyNodes,
    span: node.span
  });
}
