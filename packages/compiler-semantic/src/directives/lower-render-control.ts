/**
 * @dotmix/compiler-semantic/directives/lower-render-control — Lowering of the render-control directive components: Once, Memo, Lazy, Hydrate, ErrorBoundary, KeepAlive.
 */

import {
  createDirectiveNode,
  deepFreeze,
  parseHydrateWhenSpec,
  type ComponentCallNode,
  type HydrateNode,
  type KeepAliveBlockNode,
  type LazyNode,
  type MemoNode,
  type OnceNode,
  type TemplateNode,
  type TryBlockNode
} from "@dotmix/ast";
import { DiagnosticCodes, type Diagnostic } from "@dotmix/diagnostics";
import { rewriteEachIndexInTemplateTree } from "./expr-each-helpers.js";
import {
  extractAttrExpression,
  extractChildRenderOrNodes,
  extractPropAsTemplateNodes,
  findAttr,
  pushDirectiveError,
  splitPrimaryAndElseChildren,
  type ImportedDirectiveTarget
} from "./directive-component-reader.js";

export function lowerRenderControlDirectiveComponent(
  node: ComponentCallNode,
  importedName: string,
  lookup: ReadonlyMap<string, ImportedDirectiveTarget>,
  diagnostics: Diagnostic[],
  lowerList: (list: readonly TemplateNode[]) => readonly TemplateNode[]
): TemplateNode | null {
  switch (importedName) {
    case "Once":
      return createDirectiveNode<OnceNode>({ type: "Once", form: "component", children: lowerList(node.children), span: node.span });

    case "Memo": {
      const depsSlice = extractAttrExpression(findAttr(node, "on"), node.span);
      if (!depsSlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<Memo>' requires an 'on' dependency array prop.", node.span);
        return node;
      }
      const eqSlice = extractAttrExpression(findAttr(node, "equals"), node.span);
      return createDirectiveNode<MemoNode>({
        type: "Memo",
        form: "component",
        deps: depsSlice.expression,
        rawDeps: depsSlice.raw,
        equals: eqSlice ? eqSlice.expression : null,
        rawEquals: eqSlice ? eqSlice.raw : null,
        children: lowerList(node.children),
        span: node.span
      });
    }

    case "Lazy": {
      const triggerSlice = extractAttrExpression(findAttr(node, "trigger"), node.span);
      const isIdle =
        triggerSlice &&
        triggerSlice.expression.type === "Literal" &&
        triggerSlice.expression.value === "idle";
      const { primaryChildren, elseNodes } = splitPrimaryAndElseChildren(node, lookup, diagnostics, lowerList, "fallback");
      return createDirectiveNode<LazyNode>({
        type: "Lazy",
        form: "component",
        trigger: isIdle ? "idle" : "visible",
        triggerExpr: triggerSlice ? triggerSlice.expression : null,
        rawTriggerExpr: triggerSlice ? triggerSlice.raw : null,
        children: lowerList(primaryChildren),
        fallback: elseNodes ?? deepFreeze([]),
        span: node.span
      });
    }

    case "Hydrate": {
      const whenExpr = extractAttrExpression(findAttr(node, "when"), node.span)?.expression;
      const mediaExpr = extractAttrExpression(findAttr(node, "media"), node.span)?.expression;
      const rawWhen = whenExpr?.type === "Literal" && typeof whenExpr.value === "string" ? whenExpr.value : "";
      const rawMedia = mediaExpr?.type === "Literal" && typeof mediaExpr.value === "string" ? mediaExpr.value : null;
      const parsed = rawWhen ? parseHydrateWhenSpec(rawWhen, rawMedia) : null;
      if (!parsed) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<Hydrate>' requires a valid 'when' prop: load | idle | visible | media \"<query>\" | never.", node.span);
        return node;
      }
      return createDirectiveNode<HydrateNode>({ type: "Hydrate", form: "component", when: parsed.when, media: parsed.media, children: lowerList(node.children), span: node.span });
    }

    case "ErrorBoundary": {
      const fb = extractPropAsTemplateNodes(findAttr(node, "fallback"));
      if (!fb) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<ErrorBoundary>' requires a 'fallback' prop.", node.span);
        return node;
      }
      const catchIdentifier = fb.params[0] ?? null;
      const resetIdentifier = fb.params[1] ?? null;
      return createDirectiveNode<TryBlockNode>({
        type: "TryBlock", form: "component", children: lowerList(node.children),
        catchIdentifier, resetIdentifier, fallback: rewriteEachIndexInTemplateTree(lowerList(fb.nodes), catchIdentifier), span: node.span
      });
    }

    case "KeepAlive": {
      const keySlice = extractAttrExpression(findAttr(node, "activeKey"), node.span);
      if (!keySlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<KeepAlive>' requires an 'activeKey' prop.", node.span);
        return node;
      }
      const maxSlice = extractAttrExpression(findAttr(node, "max"), node.span);
      const { params, nodes } = extractChildRenderOrNodes(node.children, lowerList);
      const boundIdent = params[0] ?? null;
      return createDirectiveNode<KeepAliveBlockNode>({
        type: "KeepAliveBlock",
        form: "component",
        activeKey: keySlice.expression,
        rawActiveKey: keySlice.raw,
        max: maxSlice ? maxSlice.expression : null,
        rawMax: maxSlice ? maxSlice.raw : null,
        asIdentifier: boundIdent,
        children: rewriteEachIndexInTemplateTree(nodes, boundIdent),
        span: node.span
      });
    }

    default:
      return null;
  }
}
