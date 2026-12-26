/**
 * @dotmix/compiler-semantic/directives/lower-forms — Lowering of the forms directive components: FieldError, FormErrors, FieldValid, Csrf, Method.
 */

import {
  createDirectiveNode,
  type ComponentCallNode,
  type CsrfNode,
  type FieldErrorNode,
  type FieldValidNode,
  type FormErrorsNode,
  type MethodNode,
  type TemplateNode
} from "@dotmix/ast";
import { DiagnosticCodes, type Diagnostic } from "@dotmix/diagnostics";
import { rewriteEachIndexInTemplateTree } from "./expr-each-helpers.js";
import {
  extractAttrExpression,
  extractChildRenderOrNodes,
  findAttr,
  pushDirectiveError
} from "./directive-component-reader.js";

export function lowerFormsDirectiveComponent(
  node: ComponentCallNode,
  importedName: string,
  diagnostics: Diagnostic[],
  lowerList: (list: readonly TemplateNode[]) => readonly TemplateNode[]
): TemplateNode | null {
  switch (importedName) {
    case "FieldError": {
      const formSlice = extractAttrExpression(findAttr(node, "form"), node.span);
      const nameSlice = extractAttrExpression(findAttr(node, "name"), node.span);
      if (!formSlice || !nameSlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<FieldError>' requires 'form' and 'name' props.", node.span);
        return node;
      }
      const { params, nodes } = extractChildRenderOrNodes(node.children, lowerList);
      const boundIdent = params[0] ?? null;
      return createDirectiveNode<FieldErrorNode>({
        type: "FieldError",
        form: "component",
        formExpr: formSlice.expression,
        rawFormExpr: formSlice.raw,
        fieldName: nameSlice.expression,
        rawFieldName: nameSlice.raw,
        asIdentifier: boundIdent,
        children: rewriteEachIndexInTemplateTree(nodes, boundIdent),
        span: node.span
      });
    }

    case "FormErrors": {
      const formSlice = extractAttrExpression(findAttr(node, "form"), node.span);
      if (!formSlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<FormErrors>' requires a 'form' prop.", node.span);
        return node;
      }
      const { params, nodes } = extractChildRenderOrNodes(node.children, lowerList);
      const boundIdent = params[0] ?? null;
      return createDirectiveNode<FormErrorsNode>({
        type: "FormErrors",
        form: "component",
        formExpr: formSlice.expression,
        rawFormExpr: formSlice.raw,
        asIdentifier: boundIdent,
        children: rewriteEachIndexInTemplateTree(nodes, boundIdent),
        span: node.span
      });
    }

    case "FieldValid": {
      const formSlice = extractAttrExpression(findAttr(node, "form"), node.span);
      const nameSlice = extractAttrExpression(findAttr(node, "name"), node.span);
      if (!formSlice || !nameSlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<FieldValid>' requires 'form' and 'name' props.", node.span);
        return node;
      }
      return createDirectiveNode<FieldValidNode>({
        type: "FieldValid",
        form: "component",
        formExpr: formSlice.expression,
        rawFormExpr: formSlice.raw,
        fieldName: nameSlice.expression,
        rawFieldName: nameSlice.raw,
        children: lowerList(node.children),
        span: node.span
      });
    }

    case "Csrf":
      return createDirectiveNode<CsrfNode>({ type: "Csrf", form: "component", span: node.span });

    case "Method": {
      const valSlice = extractAttrExpression(findAttr(node, "value"), node.span);
      if (!valSlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<Method>' requires a 'value' prop.", node.span);
        return node;
      }
      return createDirectiveNode<MethodNode>({
        type: "Method",
        form: "component",
        value: valSlice.expression,
        rawValue: valSlice.raw,
        span: node.span
      });
    }

    default:
      return null;
  }
}
