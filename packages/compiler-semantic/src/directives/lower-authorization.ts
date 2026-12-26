/**
 * @dotmix/compiler-semantic/directives/lower-authorization — Lowering of the Can directive component chain (moved verbatim from lower-components-shared.ts).
 */

import {
  createDirectiveNode,
  createDirectiveSubNode,
  deepFreeze,
  type CanBranch,
  type CanChainNode,
  type ComponentCallNode,
  type TemplateNode
} from "@dotmix/ast";
import { DiagnosticCodes, type Diagnostic } from "@dotmix/diagnostics";
import {
  type ImportedDirectiveTarget,
  extractAttrExpression,
  findAttr,
  isImportedBranchComponent,
  matchBranchComponent,
  pushDirectiveError
} from "./directive-component-reader.js";

export function lowerCanComponent(
  node: ComponentCallNode,
  lookup: ReadonlyMap<string, ImportedDirectiveTarget>,
  diagnostics: Diagnostic[],
  lowerList: (list: readonly TemplateNode[]) => readonly TemplateNode[]
): TemplateNode {
  const hasElseCanOrElse = node.children.some(
    (child) => isImportedBranchComponent(child, lookup, "ElseCan") || isImportedBranchComponent(child, lookup, "Else")
  );
  if (!hasElseCanOrElse) {
    return deepFreeze({ ...node, children: lowerList(node.children) });
  }
  const fallbackAttr = findAttr(node, "fallback");
  if (fallbackAttr) {
    pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_DIRECTIVE_ELSE_CONFLICT, "Cannot specify both 'fallback' prop and '<ElseCan>'/'<Else>' children on '<Can>'.", fallbackAttr.span);
  }
  const makeBranch = (comp: ComponentCallNode, body: readonly TemplateNode[]): CanBranch | null => {
    const actionSlice = extractAttrExpression(findAttr(comp, "I"), comp.span);
    if (!actionSlice) {
      pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, `'<${comp.name}>' requires an 'I' action prop.`, comp.span);
      return null;
    }
    const thisSlice = extractAttrExpression(findAttr(comp, "this"), comp.span);
    const typeSlice = extractAttrExpression(findAttr(comp, "a") ?? findAttr(comp, "an"), comp.span);
    const fieldSlice = extractAttrExpression(findAttr(comp, "field"), comp.span);
    return createDirectiveSubNode<CanBranch>({
      action: actionSlice.expression,
      rawAction: actionSlice.raw,
      subject: thisSlice ? thisSlice.expression : null,
      rawSubject: thisSlice ? thisSlice.raw : null,
      subjectType: typeSlice ? typeSlice.expression : null,
      rawSubjectType: typeSlice ? typeSlice.raw : null,
      field: fieldSlice ? fieldSlice.expression : null,
      rawField: fieldSlice ? fieldSlice.raw : null,
      body,
      span: comp.span
    });
  };

  const firstBody: TemplateNode[] = [];
  const branches: CanBranch[] = [];
  let alternate: readonly TemplateNode[] | null = null;

  for (const child of node.children) {
    const elseCanComp = matchBranchComponent(child, lookup, "ElseCan");
    if (elseCanComp) {
      if (alternate !== null) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_DIRECTIVE_BRANCH_ORDER, "'<ElseCan>' cannot appear after '<Else>'.", elseCanComp.span);
        continue;
      }
      const branchObj = makeBranch(elseCanComp, lowerList(elseCanComp.children));
      if (branchObj) branches.push(branchObj);
      continue;
    }
    const elseComp = matchBranchComponent(child, lookup, "Else");
    if (elseComp) {
      if (alternate !== null) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_DIRECTIVE_BRANCH_ORDER, "Duplicate '<Else>' inside '<Can>'.", elseComp.span);
        continue;
      }
      alternate = lowerList(elseComp.children);
      continue;
    }
    firstBody.push(child);
  }

  const headBranch = makeBranch(node, lowerList(firstBody));
  if (!headBranch) return node;
  return createDirectiveNode<CanChainNode>({
    type: "CanChain",
    form: "component",
    branches: deepFreeze([headBranch, ...branches]),
    alternate,
    span: node.span
  });
}
