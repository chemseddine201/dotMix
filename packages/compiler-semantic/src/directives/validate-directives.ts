/**
 * @dotmix/compiler-semantic/directives/validate-directives — Scope validation, static diagnostics, and projection for directives.
 */

import {
  DIRECTIVE_GRAMMAR,
  isESTreeNode,
  type AttributeNode,
  type ConditionalAttributeNode,
  type ConditionalEventNode,
  type ESTreeNode,
  type ElementNode,
  type SourceSpan,
  type TemplateNode
} from "@dotmix/ast";
import { DiagnosticCodes, type Diagnostic } from "@dotmix/diagnostics";
import type { Scope } from "../types.js";
import { verifyExpressionIdentifiers, withBindingScope } from "../scope-analyzer.js";
import { collectScriptDirectiveHints, type DirectiveScriptHints } from "./expr-helpers.js";
export { collectScriptDirectiveHints, type DirectiveScriptHints };

const BOOLEAN_HTML_ATTR_SET = new Set<string>(DIRECTIVE_GRAMMAR.booleanHtmlAttributes);

function scanOnceWrites(
  nodes: readonly TemplateNode[],
  hints: DirectiveScriptHints,
  signalNames: ReadonlySet<string>,
  diagnostics: Diagnostic[]
): void {
  function checkExpr(expr: ESTreeNode | null | undefined, span: SourceSpan): void {
    if (!expr) return;
    const pushOnceWrite = (writeText: string): void => {
      diagnostics.push({
        code: DiagnosticCodes.MIX_ERR_ONCE_WRITE,
        message: `Signal write '${writeText}' is forbidden inside '{once}' / '<Once>'.`,
        severity: "error",
        span
      });
    };
    function visitAst(node: unknown): void {
      if (!isESTreeNode(node)) return;
      if (node.type === "CallExpression" && isESTreeNode(node.callee)) {
        if (node.callee.type === "Identifier" && typeof node.callee.name === "string") {
          const name = node.callee.name;
          if (hints.signalSetters.has(name) || (name.startsWith("set") && name.length > 3 && signalNames.has(name.slice(3, 4).toLowerCase() + name.slice(4)))) {
            pushOnceWrite(`${name}(...)`);
          }
        } else if (
          node.callee.type === "MemberExpression" &&
          node.callee.computed === false &&
          isESTreeNode(node.callee.object) &&
          node.callee.object.type === "Identifier" &&
          typeof node.callee.object.name === "string" &&
          signalNames.has(node.callee.object.name) &&
          isESTreeNode(node.callee.property) &&
          node.callee.property.type === "Identifier" &&
          node.callee.property.name === "set"
        ) {
          pushOnceWrite(`${node.callee.object.name}.set(...)`);
        }
      }
      for (const propValue of Object.values(node)) {
        if (Array.isArray(propValue)) {
          for (const elem of propValue) visitAst(elem);
        } else if (isESTreeNode(propValue)) {
          visitAst(propValue);
        }
      }
    }
    visitAst(expr);
  }

  for (const child of nodes) {
    switch (child.type) {
      case "Interpolation":
        checkExpr(child.expression, child.span);
        break;
      case "Element":
      case "ComponentCall":
      case "DynamicElement":
        for (const attr of child.attributes) {
          if (attr.type === "DynamicAttribute") {
            if (attr.templateValue) scanOnceWrites(attr.templateValue, hints, signalNames, diagnostics);
            else checkExpr(attr.expression, attr.span);
          } else if (attr.type === "DirectiveAttribute") checkExpr(attr.expression, attr.span);
          else if (attr.type === "ConditionalAttribute" && attr.expression) checkExpr(attr.expression, attr.span);
          else if (attr.type === "ClassMap" || attr.type === "StyleMap") checkExpr(attr.expression, attr.span);
        }
        scanOnceWrites(child.children, hints, signalNames, diagnostics);
        break;
      case "IfBlock":
        checkExpr(child.condition, child.span);
        scanOnceWrites(child.consequent, hints, signalNames, diagnostics);
        if (child.alternate) {
          scanOnceWrites(Array.isArray(child.alternate) ? child.alternate : [child.alternate as TemplateNode], hints, signalNames, diagnostics);
        }
        break;
      case "Once":
        scanOnceWrites(child.children, hints, signalNames, diagnostics);
        break;
      default:
        break;
    }
  }
}

export function validateElementDirectiveAttributes(
  node: TemplateNode & { readonly attributes: readonly AttributeNode[]; readonly tag?: string },
  currentScope: Scope,
  diagnostics: Diagnostic[],
  warnings: Diagnostic[]
): void {
  const baseAttrNames = new Set<string>();
  const baseEventNames = new Set<string>();
  const condAttrs = new Map<string, ConditionalAttributeNode[]>();
  const condEvents = new Map<string, ConditionalEventNode[]>();
  let hasDisabledAttr = false;
  let hasAriaDisabled = false;
  let hasHrefAttr = false;
  const verify = (expr: ESTreeNode, span: SourceSpan): void =>
    verifyExpressionIdentifiers(expr, currentScope, diagnostics, span);

  for (const attr of node.attributes) {
    switch (attr.type) {
      case "StaticAttribute":
      case "DynamicAttribute":
      case "DirectiveAttribute":
        baseAttrNames.add(attr.name);
        if (attr.name === "disabled") hasDisabledAttr = true;
        if (attr.name === "aria-disabled") hasAriaDisabled = true;
        if (attr.name === "href") hasHrefAttr = true;
        break;
      case "EventBinding":
        baseEventNames.add(attr.name);
        break;
      case "ConditionalAttribute": {
        if (attr.expression) verify(attr.expression, attr.span);
        if (attr.name === "disabled") hasDisabledAttr = true;
        if (attr.name === "aria-disabled" && (attr.modifier === "unless" || attr.modifier === "if")) hasAriaDisabled = true;
        const list = condAttrs.get(attr.name) ?? [];
        list.push(attr);
        condAttrs.set(attr.name, list);
        break;
      }
      case "ConditionalEvent": {
        verify(attr.expression, attr.span);
        const list = condEvents.get(attr.eventName) ?? [];
        list.push(attr);
        condEvents.set(attr.eventName, list);
        break;
      }
      case "ClassMap":
      case "StyleMap":
        verify(attr.expression, attr.span);
        break;
      case "ConditionalSpread":
        verify(attr.spreadExpression, attr.span);
        if (attr.condition) verify(attr.condition, attr.span);
        break;
      default:
        break;
    }
  }

  const checkConditionalGroups = <Entry extends { readonly modifier: string; readonly span: SourceSpan; readonly rawName?: string }>(
    groups: ReadonlyMap<string, Entry[]>,
    baseNames: ReadonlySet<string>,
    options: {
      readonly elseAloneNeedsMatch: boolean;
      readonly isBaseExempt: (name: string) => boolean;
      readonly conflictMessage: (name: string) => string;
      readonly elseAloneMessage: (name: string) => string;
      readonly withoutBaseMessage: (name: string, target: Entry) => string;
    }
  ): void => {
    for (const [name, list] of groups.entries()) {
      const hasIf = list.some((entry) => entry.modifier === "if");
      const hasUnless = list.some((entry) => entry.modifier === "unless");
      const hasMatch = options.elseAloneNeedsMatch && list.some((entry) => entry.modifier === "match");
      const elseEntries = list.filter((entry) => entry.modifier === "else");
      const push = (code: (typeof DiagnosticCodes)[keyof typeof DiagnosticCodes], message: string, span: SourceSpan): void => {
        diagnostics.push({ code, message, severity: "error", span });
      };
      if (hasIf && hasUnless) {
        push(DiagnosticCodes.MIX_ERR_CONDITIONAL_CONFLICT, options.conflictMessage(name), list[0]!.span);
      }
      if (elseEntries.length > 0 && !hasIf && !hasUnless && !hasMatch) {
        push(DiagnosticCodes.MIX_ERR_CONDITIONAL_ELSE_ALONE, options.elseAloneMessage(name), elseEntries[0]!.span);
      }
      if ((hasIf || hasUnless) && !baseNames.has(name) && !options.isBaseExempt(name)) {
        const targetMod = list.find((entry) => entry.modifier === "if" || entry.modifier === "unless")!;
        push(DiagnosticCodes.MIX_ERR_CONDITIONAL_WITHOUT_BASE, options.withoutBaseMessage(name, targetMod), targetMod.span);
      }
    }
  };

  checkConditionalGroups(condAttrs, baseAttrNames, {
    elseAloneNeedsMatch: true,
    isBaseExempt: (name) => BOOLEAN_HTML_ATTR_SET.has(name),
    conflictMessage: (name) => `Cannot combine ':if' and ':unless' on attribute '${name}'.`,
    elseAloneMessage: (name) => `'${name}:else' requires '${name}:if', '${name}:unless', or '${name}:match'.`,
    withoutBaseMessage: (name, target) => `'${name}:${target.modifier}' requires a base '${name}' attribute.`
  });
  checkConditionalGroups(condEvents, baseEventNames, {
    elseAloneNeedsMatch: false,
    isBaseExempt: () => false,
    conflictMessage: (name) => `Cannot combine ':if' and ':unless' on event '${name}'.`,
    elseAloneMessage: (name) => `':else' on event '${name}' requires ':if' or ':unless'.`,
    withoutBaseMessage: (name, target) => `Conditional event '${target.rawName}:${target.modifier}' requires a base handler for '${name}'.`
  });

  if (node.type === "Element") {
    const tagLower = (node as ElementNode).tag.toLowerCase();
    const hasConditionalClick = condEvents.has("click");
    if (hasConditionalClick && (tagLower === "button" || (tagLower === "a" && hasHrefAttr)) && !hasDisabledAttr && !hasAriaDisabled) {
      warnings.push({
        code: DiagnosticCodes.MIX_WARN_INERT_INTERACTIVE,
        message: `Conditional click handler on <${tagLower}> without 'disabled' or 'aria-disabled:unless' may confuse assistive technology.`,
        severity: "warning",
        span: condEvents.get("click")![0]!.span
      });
    }
  }
}

function checkFormFieldKnown(
  formExpr: ESTreeNode,
  fieldNameExpr: ESTreeNode,
  span: SourceSpan,
  hints: DirectiveScriptHints,
  diagnostics: Diagnostic[]
): void {
  if (formExpr.type !== "Identifier" || typeof formExpr.name !== "string") return;
  const knownFields = hints.formFieldsByVar.get(formExpr.name);
  if (!knownFields) return;
  if (fieldNameExpr.type === "Literal" && typeof fieldNameExpr.value === "string") {
    if (!knownFields.has(fieldNameExpr.value)) {
      diagnostics.push({
        code: DiagnosticCodes.MIX_ERR_FORM_FIELD_UNKNOWN,
        message: `Unknown form field '${fieldNameExpr.value}' on form '${formExpr.name}'.`,
        severity: "error",
        span
      });
    }
  }
}

export function validateDirectiveTemplateNode(
  node: TemplateNode,
  currentScope: Scope,
  diagnostics: Diagnostic[],
  warnings: Diagnostic[],
  hints: DirectiveScriptHints,
  signalNames: ReadonlySet<string>,
  recurse: (nodes: readonly TemplateNode[], scope: Scope) => void
): boolean {
  const verify = (
    expr: ESTreeNode | null | undefined,
    span: SourceSpan = node.span,
    scope: Scope = currentScope
  ): void => {
    if (expr) verifyExpressionIdentifiers(expr, scope, diagnostics, span);
  };
  const pushError = (code: (typeof DiagnosticCodes)[keyof typeof DiagnosticCodes], message: string, span: SourceSpan): void => {
    diagnostics.push({ code, message, severity: "error", span });
  };
  switch (node.type) {
    case "UnlessBlock":
      verify(node.condition);
      recurse(node.consequent, currentScope);
      if (node.alternate) recurse(node.alternate, currentScope);
      return true;
    case "IsSetBlock": {
      verify(node.value);
      recurse(node.consequent, withBindingScope(currentScope, node.asIdentifier, node.span));
      if (node.alternate) recurse(node.alternate, currentScope);
      return true;
    }
    case "IsEmptyBlock":
      verify(node.value);
      recurse(node.consequent, currentScope);
      if (node.alternate) recurse(node.alternate, currentScope);
      return true;
    case "SwitchBlock":
      verify(node.subject);
      for (const caseBranch of node.cases) {
        verify(caseBranch.condition, caseBranch.span);
        for (const candidate of caseBranch.values) verify(candidate, caseBranch.span);
        recurse(caseBranch.body, currentScope);
      }
      if (node.defaultBranch) recurse(node.defaultBranch, currentScope);
      return true;
    case "EachExtBlock": {
      verify(node.collection);
      const loopScope = withBindingScope(withBindingScope(currentScope, node.itemIdentifier, node.span), node.indexIdentifier, node.span);
      verify(node.keyExpression, node.span, loopScope);
      for (const ctrl of node.controls) verify(ctrl.condition, ctrl.span, loopScope);
      if (node.renderComponent) {
        if (node.controls.length > 0) {
          pushError(DiagnosticCodes.MIX_ERR_LOOP_CONTROL_POSITION, "Loop controls '{continue if}' / '{break if}' cannot be used with 'each ... render'.", node.controls[0]!.span);
        }
        verify(node.renderComponent);
      }
      recurse(node.children, loopScope);
      recurse(node.empty, currentScope);
      return true;
    }
    case "ForBlock": {
      verify(node.from);
      verify(node.to);
      if (node.step) {
        verify(node.step);
        if (node.step.type === "Literal" && node.step.value === 0) {
          pushError(DiagnosticCodes.MIX_ERR_FOR_STEP_ZERO, "'{for}' / '<For>' step cannot be 0.", node.span);
        }
      }
      if (node.times) {
        verify(node.times);
        if (node.times.type === "Literal" && typeof node.times.value === "number" && node.times.value > 100_000) {
          pushError(DiagnosticCodes.MIX_ERR_FOR_RANGE_TOO_LARGE, "'{for}' / '<For>' times count exceeds 100,000 iterations.", node.span);
        }
      } else if (node.from?.type === "Literal" && typeof node.from.value === "number" && node.to?.type === "Literal" && typeof node.to.value === "number") {
        const stepNum = node.step?.type === "Literal" && typeof node.step.value === "number" && node.step.value !== 0 ? Math.abs(node.step.value) : 1;
        if (Math.abs(node.to.value - node.from.value) / stepNum + 1 > 100_000) {
          pushError(DiagnosticCodes.MIX_ERR_FOR_RANGE_TOO_LARGE, "'{for}' / '<For>' range exceeds 100,000 iterations.", node.span);
        }
      }
      recurse(node.children, withBindingScope(currentScope, node.itemIdentifier, node.span));
      return true;
    }
    case "AuthBlock": {
      verify(node.guard);
      for (const roleExpr of node.roles) verify(roleExpr);
      verify(node.roleExpression);
      recurse(node.consequent, withBindingScope(currentScope, node.asIdentifier, node.span));
      if (node.alternate) recurse(node.alternate, currentScope);
      return true;
    }
    case "GuestBlock":
      verify(node.guard);
      recurse(node.consequent, currentScope);
      if (node.alternate) recurse(node.alternate, currentScope);
      return true;
    case "CanChain":
      for (const branch of node.branches) {
        verify(branch.action, branch.span);
        verify(branch.subject, branch.span);
        verify(branch.field, branch.span);
        recurse(branch.body, currentScope);
      }
      if (node.alternate) recurse(node.alternate, currentScope);
      return true;
    case "CannotBlock":
      verify(node.action);
      verify(node.subject);
      verify(node.field);
      recurse(node.consequent, currentScope);
      if (node.alternate) recurse(node.alternate, currentScope);
      return true;
    case "CanAnyBlock":
      verify(node.actions);
      verify(node.subject);
      recurse(node.consequent, currentScope);
      if (node.alternate) recurse(node.alternate, currentScope);
      return true;
    case "EnvGate":
      recurse(node.consequent, currentScope);
      if (node.alternate) recurse(node.alternate, currentScope);
      return true;
    case "ContextBlock":
      verify(node.contextExpr);
      recurse(node.consequent, withBindingScope(currentScope, node.asIdentifier, node.span));
      if (node.alternate) recurse(node.alternate, currentScope);
      return true;
    case "FieldError":
      verify(node.formExpr);
      verify(node.fieldName);
      checkFormFieldKnown(node.formExpr, node.fieldName, node.span, hints, diagnostics);
      recurse(node.children, withBindingScope(currentScope, node.asIdentifier, node.span));
      return true;
    case "FormErrors":
      verify(node.formExpr);
      recurse(node.children, withBindingScope(currentScope, node.asIdentifier, node.span));
      return true;
    case "FieldValid":
      verify(node.formExpr);
      verify(node.fieldName);
      checkFormFieldKnown(node.formExpr, node.fieldName, node.span, hints, diagnostics);
      recurse(node.children, currentScope);
      return true;
    case "Csrf":
    case "Verbatim":
      return true;
    case "Method":
      verify(node.value);
      return true;
    case "Section":
    case "HasSection":
    case "SectionMissing":
    case "Partial":
      verify(node.name);
      recurse(node.children, currentScope);
      return true;
    case "Yield":
      verify(node.name);
      recurse(node.fallback, currentScope);
      return true;
    case "StackPush":
      verify(node.target);
      verify(node.onceId);
      recurse(node.children, currentScope);
      return true;
    case "Stack":
      verify(node.name);
      return true;
    case "HeadGroup":
      for (const entry of node.entries) {
        validateElementDirectiveAttributes({ ...entry, type: "Element", tag: entry.tag, selfClosing: false } as ElementNode, currentScope, diagnostics, warnings);
        recurse(entry.children, currentScope);
      }
      return true;
    case "Include":
      verify(node.component);
      verify(node.props);
      verify(node.condition);
      verify(node.unless);
      recurse(node.pending, currentScope);
      recurse(node.fallback, currentScope);
      return true;
    case "IncludeFirst":
      verify(node.candidates);
      verify(node.props);
      recurse(node.pending, currentScope);
      recurse(node.fallback, currentScope);
      return true;
    case "Once":
      scanOnceWrites(node.children, hints, signalNames, diagnostics);
      recurse(node.children, currentScope);
      return true;
    case "Memo":
      verify(node.deps);
      verify(node.equals);
      if (node.deps.type === "ArrayExpression" && Array.isArray(node.deps.elements) && node.deps.elements.length === 0) {
        warnings.push({
          code: DiagnosticCodes.MIX_WARN_MEMO_EMPTY_DEPS,
          message: "'{memo}' / '<Memo>' with empty dependency array should use '{once}' / '<Once>'.",
          severity: "warning",
          span: node.span
        });
      }
      recurse(node.children, currentScope);
      return true;
    case "Lazy":
      verify(node.triggerExpr);
      recurse(node.children, currentScope);
      recurse(node.fallback, currentScope);
      return true;
    case "Hydrate":
      recurse(node.children, currentScope);
      return true;
    case "TryBlock": {
      recurse(node.children, currentScope);
      let catchScope = withBindingScope(currentScope, node.catchIdentifier, node.span);
      catchScope = withBindingScope(catchScope, node.resetIdentifier, node.span);
      recurse(node.fallback, catchScope);
      return true;
    }
    case "KeepAliveBlock":
      verify(node.activeKey);
      verify(node.max);
      recurse(node.children, withBindingScope(currentScope, node.asIdentifier, node.span));
      return true;
    case "SessionBlock":
      verify(node.key);
      recurse(node.consequent, withBindingScope(currentScope, node.asIdentifier, node.span));
      if (node.alternate) recurse(node.alternate, currentScope);
      return true;
    case "Json":
      verify(node.id);
      verify(node.data);
      return true;
    case "Dump":
      verify(node.value);
      return true;
    case "TemplateRenderFunction": {
      let innerScope = currentScope;
      for (const paramName of node.params) innerScope = withBindingScope(innerScope, paramName, node.span);
      recurse(node.body, innerScope);
      return true;
    }
    default:
      return false;
  }
}
