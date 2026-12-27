/**
 * @dotmix/compiler-semantic/directives/lower-conditionals — Lowering of the If directive component (moved verbatim from lower-components.ts).
 */

import {
  deepFreeze,
  type ComponentCallNode,
  type ESTreeNode,
  type IfBlockNode,
  type TemplateNode
} from "@dotmix/ast";
import { DiagnosticCodes, type Diagnostic } from "@dotmix/diagnostics";
import {
  extractAttrExpression,
  findAttr,
  isNonWhitespaceText,
  matchBranchComponent,
  pushDirectiveError,
  type ImportedDirectiveTarget
} from "./directive-component-reader.js";

export function lowerIfComponent(
  node: ComponentCallNode,
  lookup: ReadonlyMap<string, ImportedDirectiveTarget>,
  diagnostics: Diagnostic[],
  lowerList: (list: readonly TemplateNode[]) => readonly TemplateNode[]
): TemplateNode {
  const condSlice = extractAttrExpression(findAttr(node, "condition"), node.span);
  if (!condSlice) {
    pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<If>' requires a 'condition' prop.", node.span);
    return node;
  }
  const primaryNodes: TemplateNode[] = [];
  const elseIfBranches: Array<{ cond: ESTreeNode; raw: string; body: readonly TemplateNode[]; span: ComponentCallNode["span"] }> = [];
  let elseNodes: readonly TemplateNode[] | null = null;

  for (const child of node.children) {
    const elseIfComp = matchBranchComponent(child, lookup, "ElseIf");
    if (elseIfComp) {
      if (elseNodes !== null) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_DIRECTIVE_BRANCH_ORDER, "'<ElseIf>' cannot appear after '<Else>'.", elseIfComp.span);
        continue;
      }
      const subCond = extractAttrExpression(findAttr(elseIfComp, "condition"), elseIfComp.span);
      if (!subCond) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<ElseIf>' requires a 'condition' prop.", elseIfComp.span);
        continue;
      }
      elseIfBranches.push({ cond: subCond.expression, raw: subCond.raw, body: lowerList(elseIfComp.children), span: elseIfComp.span });
      continue;
    }
    const elseComp = matchBranchComponent(child, lookup, "Else");
    if (elseComp) {
      if (elseNodes !== null) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_DIRECTIVE_BRANCH_ORDER, "Duplicate '<Else>' inside '<If>'.", elseComp.span);
        continue;
      }
      elseNodes = lowerList(elseComp.children);
      continue;
    }
    if ((elseIfBranches.length > 0 || elseNodes !== null) && isNonWhitespaceText(child)) {
      pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_DIRECTIVE_BRANCH_ORDER, "Content cannot appear after '<ElseIf>' or '<Else>' inside '<If>'.", child.span);
      continue;
    }
    primaryNodes.push(child);
  }

  let alternate: readonly TemplateNode[] | IfBlockNode | null = elseNodes;
  for (let i = elseIfBranches.length - 1; i >= 0; i--) {
    const branch = elseIfBranches[i]!;
    alternate = deepFreeze({
      type: "IfBlock",
      form: "component",
      condition: branch.cond,
      rawCondition: branch.raw,
      consequent: branch.body,
      alternate,
      span: branch.span
    });
  }

  return deepFreeze({
    type: "IfBlock",
    form: "component",
    condition: condSlice.expression,
    rawCondition: condSlice.raw,
    consequent: lowerList(primaryNodes),
    alternate,
    span: node.span
  });
}
