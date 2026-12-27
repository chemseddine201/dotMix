/**
 * @dotmix/compiler-semantic/directives/directive-component-reader — Reading directive components: the registry import lookup, prop and child readers, and branch-component helpers (moved verbatim from lower-components-shared.ts).
 */

import * as ts from "typescript";
import {
  DIRECTIVE_GRAMMAR,
  createDirectiveNode,
  deepFreeze,
  type AttributeNode,
  type ComponentCallNode,
  type ComponentNode,
  type DirectiveBranchGrammar,
  type DirectiveGrammarEntry,
  type DynamicAttributeNode,
  type ESTreeNode,
  type StaticAttributeNode,
  type TemplateNode,
  type TemplateRenderFunctionNode,
  type ParameterTypeAnnotation
} from "@dotmix/ast";
import { DiagnosticCodes, type Diagnostic, type SourceSpan } from "@dotmix/diagnostics";

export interface ImportedDirectiveTarget {
  readonly entry?: DirectiveGrammarEntry;
  readonly branch?: DirectiveBranchGrammar;
  readonly importedName: string;
  readonly importSource: string;
}

const COMP_ENTRY_BY_NAME = new Map<string, DirectiveGrammarEntry>();
const BRANCH_BY_NAME = new Map<string, DirectiveBranchGrammar[]>();

for (const entry of DIRECTIVE_GRAMMAR.directives) {
  COMP_ENTRY_BY_NAME.set(entry.componentName, entry);
  for (const branch of entry.branchComponents) {
    const list = BRANCH_BY_NAME.get(branch.name) ?? [];
    list.push(branch);
    BRANCH_BY_NAME.set(branch.name, list);
  }
}

export function buildImportedDirectiveLookup(
  ast: ComponentNode
): ReadonlyMap<string, ImportedDirectiveTarget> {
  const lookup = new Map<string, ImportedDirectiveTarget>();
  if (!ast.script?.content) return lookup;

  const sourceFile = ts.createSourceFile(
    ast.span.file ?? "script.ts",
    ast.script.content,
    ts.ScriptTarget.Latest,
    true
  );

  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    if (stmt.importClause?.isTypeOnly) continue;
    const importSource = stmt.moduleSpecifier.text;
    const namedBindings = stmt.importClause?.namedBindings;
    if (!namedBindings || !ts.isNamedImports(namedBindings)) continue;

    for (const element of namedBindings.elements) {
      if (element.isTypeOnly) continue;
      const importedName = (element.propertyName ?? element.name).text;
      const localName = element.name.text;
      const compEntry = COMP_ENTRY_BY_NAME.get(importedName);
      if (compEntry && compEntry.importSources.includes(importSource)) {
        lookup.set(localName, { entry: compEntry, importedName, importSource });
        continue;
      }
      const branchMatches = BRANCH_BY_NAME.get(importedName);
      if (branchMatches && branchMatches.length > 0 && branchMatches[0]!.importSource === importSource) {
        lookup.set(localName, { branch: branchMatches[0]!, importedName, importSource });
      }
    }
  }
  return lookup;
}

export function pushDirectiveError(
  diagnostics: Diagnostic[],
  code: (typeof DiagnosticCodes)[keyof typeof DiagnosticCodes],
  message: string,
  span: SourceSpan
): void {
  diagnostics.push({ code, message, severity: "error", span });
}

/**
 * The expression slice of a required directive prop, or null after pushing the standard
 * "'<Name>' requires a '<prop>' prop." diagnostic.
 */
export function requireAttrExpression(
  node: ComponentCallNode,
  diagnostics: Diagnostic[],
  componentName: string,
  propName: string,
  article: "a" | "an" = "a"
): { expression: ESTreeNode; raw: string } | null {
  const slice = extractAttrExpression(findAttr(node, propName), node.span);
  if (!slice) {
    pushDirectiveError(
      diagnostics,
      DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
      `'<${componentName}>' requires ${article} '${propName}' prop.`,
      node.span
    );
  }
  return slice;
}

export function findAttr(node: ComponentCallNode, attrName: string): AttributeNode | undefined {
  return node.attributes.find(
    (attr) =>
      (attr.type === "StaticAttribute" || attr.type === "DynamicAttribute") &&
      attr.name === attrName
  );
}

export function extractAttrExpression(
  attr: AttributeNode | undefined,
  fallbackSpan: SourceSpan
): { expression: ESTreeNode; raw: string } | null {
  if (!attr) return null;
  if (attr.type === "StaticAttribute") {
    const literalJson = JSON.stringify(attr.value);
    const expr: ESTreeNode = deepFreeze({
      type: "Literal",
      value: attr.value,
      raw: literalJson,
      start: attr.span.start.offset,
      end: attr.span.end.offset,
      range: [attr.span.start.offset, attr.span.end.offset] as const,
      loc: attr.span
    });
    return { expression: expr, raw: literalJson };
  }
  if (attr.type === "DynamicAttribute") {
    return { expression: attr.expression, raw: attr.rawExpression };
  }
  void fallbackSpan;
  return null;
}

export function extractPropAsTemplateNodes(
  attr: AttributeNode | undefined
): { nodes: readonly TemplateNode[]; params: readonly string[] } | null {
  if (!attr) return null;
  if (attr.type === "DynamicAttribute") {
    const dyn = attr as DynamicAttributeNode;
    if (dyn.templateValue) {
      return { nodes: dyn.templateValue, params: dyn.templateParams ?? [] };
    }
    return {
      nodes: deepFreeze([
        {
          type: "Interpolation",
          expression: dyn.expression,
          rawExpression: dyn.rawExpression,
          span: dyn.span
        }
      ]),
      params: []
    };
  }
  if (attr.type === "StaticAttribute") {
    const stat = attr as StaticAttributeNode;
    return {
      nodes: deepFreeze([{ type: "Text", value: stat.value, span: stat.span }]),
      params: []
    };
  }
  return null;
}

export function extractChildRenderOrNodes(
  children: readonly TemplateNode[],
  transformList: (list: readonly TemplateNode[]) => readonly TemplateNode[]
): {
  params: readonly string[];
  paramTypes: readonly (ParameterTypeAnnotation | null)[];
  nodes: readonly TemplateNode[];
} {
  const nonWs = children.filter(isNonWhitespaceText);
  if (nonWs.length === 1 && nonWs[0]!.type === "TemplateRenderFunction") {
    const renderFn = nonWs[0] as TemplateRenderFunctionNode;
    return {
      params: renderFn.params,
      paramTypes: renderFn.paramTypes ?? [],
      nodes: transformList(renderFn.body)
    };
  }
  return { params: [], paramTypes: [], nodes: transformList(children) };
}

export function isNonWhitespaceText(node: TemplateNode): boolean {
  return !(node.type === "Text" && node.value.trim() === "");
}

export function matchBranchComponent(
  node: TemplateNode,
  lookup: ReadonlyMap<string, ImportedDirectiveTarget>,
  expectedBranchName?: string
): ComponentCallNode | null {
  if (node.type !== "ComponentCall") return null;
  const resolved = lookup.get(node.name);
  if (!resolved || !resolved.branch) return null;
  if (expectedBranchName && resolved.importedName !== expectedBranchName) return null;
  return node;
}

export function isImportedBranchComponent(
  node: TemplateNode,
  lookup: ReadonlyMap<string, ImportedDirectiveTarget>,
  expectedBranchName?: string
): boolean {
  return matchBranchComponent(node, lookup, expectedBranchName) !== null;
}

export function splitPrimaryAndElseChildren(
  node: ComponentCallNode,
  lookup: ReadonlyMap<string, ImportedDirectiveTarget>,
  diagnostics: Diagnostic[],
  transformList: (list: readonly TemplateNode[]) => readonly TemplateNode[],
  elsePropName: string = "else"
): {
  primaryChildren: readonly TemplateNode[];
  elseNodes: readonly TemplateNode[] | null;
} {
  const elseProp = findAttr(node, elsePropName);
  const primary: TemplateNode[] = [];
  let elseBranchNodes: TemplateNode[] | null = null;

  for (const child of node.children) {
    const elseComp = matchBranchComponent(child, lookup, "Else");
    if (elseComp) {
      if (elseBranchNodes !== null) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_DIRECTIVE_BRANCH_ORDER, "Duplicate '<Else>' child inside directive.", elseComp.span);
        continue;
      }
      if (elseProp) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_DIRECTIVE_ELSE_CONFLICT, `Cannot specify both '${elsePropName}' prop and '<Else>' child.`, elseComp.span);
      }
      elseBranchNodes = [...transformList(elseComp.children)];
      continue;
    }
    if (elseBranchNodes !== null && isNonWhitespaceText(child)) {
      pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_DIRECTIVE_BRANCH_ORDER, "Content or branches cannot follow '<Else>'.", child.span);
      continue;
    }
    primary.push(child);
  }

  let resolvedAlternate: readonly TemplateNode[] | null = elseBranchNodes;
  if (resolvedAlternate === null && elseProp) {
    const propTemplate = extractPropAsTemplateNodes(elseProp);
    resolvedAlternate = propTemplate ? transformList(propTemplate.nodes) : null;
  }

  return { primaryChildren: primary, elseNodes: resolvedAlternate };
}

export function unpackArrayOrCommaExpressions(
  attr: AttributeNode | undefined,
  fallbackSpan: SourceSpan
): { list: readonly ESTreeNode[]; rawList: readonly string[] } {
  const extracted = extractAttrExpression(attr, fallbackSpan);
  if (!extracted) return { list: [], rawList: [] };
  if (extracted.expression.type === "ArrayExpression" && Array.isArray(extracted.expression.elements)) {
    const list: ESTreeNode[] = [];
    const rawList: string[] = [];
    const baseOffset = extracted.expression.start ?? 0;
    for (const elem of extracted.expression.elements) {
      if (!elem || typeof elem !== "object") continue;
      const astElem = elem as ESTreeNode;
      list.push(astElem);
      if (typeof astElem.start === "number" && typeof astElem.end === "number") {
        rawList.push(extracted.raw.slice(astElem.start - baseOffset, astElem.end - baseOffset));
      } else {
        rawList.push(extracted.raw);
      }
    }
    return { list, rawList };
  }
  return { list: [extracted.expression], rawList: [extracted.raw] };
}

export { createDirectiveNode };
