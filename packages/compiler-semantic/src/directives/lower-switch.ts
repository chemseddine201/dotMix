/**
 * @dotmix/compiler-semantic/directives/lower-switch — Lowering of the Switch directive component (moved verbatim from lower-components-shared.ts).
 */

import {
  createDirectiveNode,
  createDirectiveSubNode,
  deepFreeze,
  type ComponentCallNode,
  type SwitchBlockNode,
  type SwitchCaseBranch,
  type TemplateNode
} from "@dotmix/ast";
import { DiagnosticCodes, type Diagnostic } from "@dotmix/diagnostics";
import {
  type ImportedDirectiveTarget,
  extractAttrExpression,
  findAttr,
  isNonWhitespaceText,
  matchBranchComponent,
  pushDirectiveError,
  unpackArrayOrCommaExpressions
} from "./directive-component-reader.js";

export function lowerSwitchComponent(
  node: ComponentCallNode,
  lookup: ReadonlyMap<string, ImportedDirectiveTarget>,
  diagnostics: Diagnostic[],
  lowerList: (list: readonly TemplateNode[]) => readonly TemplateNode[]
): TemplateNode {
  const onSlice = extractAttrExpression(findAttr(node, "on"), node.span);
  const cases: SwitchCaseBranch[] = [];
  let defaultBranch: readonly TemplateNode[] | null = null;
  let seenBranch = false;

  for (const child of node.children) {
    const caseComp = matchBranchComponent(child, lookup, "Case");
    if (caseComp) {
      seenBranch = true;
      if (defaultBranch !== null) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_SWITCH_DEFAULT_ORDER, "'<Default>' must be the last branch inside '<Switch>'.", caseComp.span);
        continue;
      }
      const isAttr = findAttr(caseComp, "is");
      const condAttr = findAttr(caseComp, "condition");
      if ((isAttr && condAttr) || (!isAttr && !condAttr) || (isAttr && !onSlice)) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_SWITCH_CASE_FORM, "'<Case>' requires exactly one of 'is' (with Switch 'on') or 'condition'.", caseComp.span);
        continue;
      }
      if (condAttr) {
        const condSlice = extractAttrExpression(condAttr, caseComp.span)!;
        cases.push(createDirectiveSubNode<SwitchCaseBranch>({ kind: "condition", values: deepFreeze([]), rawValues: deepFreeze([]), condition: condSlice.expression, rawCondition: condSlice.raw, body: lowerList(caseComp.children), span: caseComp.span }));
      } else {
        const unpacked = unpackArrayOrCommaExpressions(isAttr, caseComp.span);
        cases.push(createDirectiveSubNode<SwitchCaseBranch>({ kind: "values", values: deepFreeze(unpacked.list), rawValues: deepFreeze(unpacked.rawList), condition: null, rawCondition: null, body: lowerList(caseComp.children), span: caseComp.span }));
      }
      continue;
    }
    const defaultComp = matchBranchComponent(child, lookup, "Default");
    if (defaultComp) {
      seenBranch = true;
      if (defaultBranch !== null) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_DIRECTIVE_BRANCH_ORDER, "Duplicate '<Default>' inside '<Switch>'.", defaultComp.span);
        continue;
      }
      defaultBranch = lowerList(defaultComp.children);
      continue;
    }
    if (isNonWhitespaceText(child)) {
      pushDirectiveError(diagnostics, seenBranch ? DiagnosticCodes.MIX_ERR_PARSE_SYNTAX : DiagnosticCodes.MIX_ERR_SWITCH_STRAY_CONTENT, "Unexpected content outside '<Case>' / '<Default>' inside '<Switch>'.", child.span);
    }
  }

  return createDirectiveNode<SwitchBlockNode>({
    type: "SwitchBlock",
    form: "component",
    subject: onSlice ? onSlice.expression : null,
    rawSubject: onSlice ? onSlice.raw : null,
    cases: deepFreeze(cases),
    defaultBranch,
    span: node.span
  });
}
