/**
 * @dotmix/compiler-semantic/directives/bare-getter-tracking — Marks ESTree nodes whose loop getters are read bare, and rewrites an expression through those marks (moved verbatim from expr-helpers.ts).
 */

import { isESTreeNode, type ESTreeNode } from "@dotmix/ast";
import { collectPatternIdentifiers } from "../scope-analyzer.js";

const BARE_GETTER_AST_MAP = new WeakMap<ESTreeNode, ReadonlySet<string>>();

export function markBareGetterIdents(astNode: ESTreeNode, names: ReadonlySet<string>): void {
  if (names.size > 0) {
    BARE_GETTER_AST_MAP.set(astNode, names);
  }
}

export function hasBareGetterRef(astNode: ESTreeNode): boolean {
  return BARE_GETTER_AST_MAP.has(astNode);
}

export function getBareGetterIdents(astNode: ESTreeNode): ReadonlySet<string> | undefined {
  return BARE_GETTER_AST_MAP.get(astNode);
}

export function collectShadowedForNode(node: ESTreeNode, shadowed: ReadonlySet<string>): ReadonlySet<string> {
  if (node.type !== "ArrowFunctionExpression" && node.type !== "FunctionExpression") {
    return shadowed;
  }
  const nextSet = new Set(shadowed);
  const params = Array.isArray(node.params) ? (node.params as ESTreeNode[]) : [];
  for (const paramNode of params) {
    collectPatternIdentifiers(paramNode, nextSet);
  }
  return nextSet;
}

const SKIPPED_NODE_KEYS = new Set([
  "type", "start", "end", "loc", "range", "typeAnnotation", "typeParameters", "returnType"
]);
const TYPE_ASSERTION_TYPES = new Set([
  "TSAsExpression", "TSTypeAssertion", "TSNonNullExpression", "TSSatisfiesExpression"
]);

export interface RewriteExpressionOptions {
  /** Drop `as T` / `!` / `satisfies T` wrappers instead of keeping their raw text. */
  readonly unwrapTypeAssertions?: boolean;
  /** Visit nested type-assertion wrappers too (implies unwrapping them); other type nodes stay raw. */
  readonly visitAssertionChildren?: boolean;
  /** Expand `{item}` to `{item: __get_item()}` when the shorthand value is rewritten. */
  readonly expandShorthand?: boolean;
  /** Remove parameter and return type annotations from function expressions. */
  readonly stripFunctionTypeAnnotations?: boolean;
}

/**
 * Shared expression-text rewrite: walks the ESTree, splicing `resolveIdentifier(name)` over each
 * unshadowed identifier it answers for and keeping the raw text everywhere else.
 */
export function rewriteExpressionText(
  rawExpression: string,
  expressionAst: ESTreeNode,
  shadowed: ReadonlySet<string>,
  resolveIdentifier: (name: string) => string | undefined,
  options: RewriteExpressionOptions = {}
): string {
  const baseOffset = expressionAst.start ?? 0;
  const unwrap = options.unwrapTypeAssertions === true || options.visitAssertionChildren === true;

  function visit(node: ESTreeNode, activeShadowed: ReadonlySet<string>): string {
    const relStart = (node.start ?? baseOffset) - baseOffset;
    const relEnd = (node.end ?? baseOffset + rawExpression.length) - baseOffset;
    if (unwrap && TYPE_ASSERTION_TYPES.has(node.type)) {
      const inner = node.expression as ESTreeNode | undefined;
      if (inner) return visit(inner, activeShadowed);
    }
    if (node.type === "Identifier" && typeof node.name === "string") {
      if (!activeShadowed.has(node.name)) {
        const resolved = resolveIdentifier(node.name);
        if (resolved !== undefined) return resolved;
      }
      return rawExpression.slice(relStart, relEnd);
    }
    const nextShadowed = collectShadowedForNode(node, activeShadowed);
    const replacements: Array<{ start: number; end: number; text: string }> = [];
    const collect = (child: unknown, propKey: string): void => {
      if (!isESTreeNode(child)) return;
      const isAssertion = TYPE_ASSERTION_TYPES.has(child.type);
      if (child.type.startsWith("TS") && !(options.visitAssertionChildren && isAssertion)) {
        if (unwrap) return;
      }
      if (typeof child.start !== "number" || typeof child.end !== "number") {
        if (!isAssertion) return;
      }
      const start = (child.start ?? baseOffset) - baseOffset;
      const end = (child.end ?? baseOffset) - baseOffset;
      let text = visit(child, nextShadowed);
      if (
        options.expandShorthand &&
        (node.type === "Property" || node.type === "ObjectProperty") &&
        propKey === "value" &&
        node.shorthand === true &&
        text !== rawExpression.slice(start, end)
      ) {
        text = `${rawExpression.slice(start, end)}: ${text}`;
      }
      // Unchanged children need no splice; pushing them would also shadow nested edits
      // (a parameter's raw text contains the type annotation scheduled for removal).
      if (text !== rawExpression.slice(start, end)) replacements.push({ start, end, text });
    };
    for (const [propKey, propValue] of Object.entries(node)) {
      if (SKIPPED_NODE_KEYS.has(propKey)) continue;
      if (node.type === "MemberExpression" && propKey === "property" && node.computed === false) continue;
      if ((node.type === "Property" || node.type === "ObjectProperty") && propKey === "key" && node.computed === false && (node.shorthand !== true || options.expandShorthand)) continue;
      if (Array.isArray(propValue)) {
        for (const elem of propValue) collect(elem, propKey);
      } else {
        collect(propValue, propKey);
      }
    }
    if (
      options.stripFunctionTypeAnnotations &&
      (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression")
    ) {
      const params = Array.isArray(node.params) ? (node.params as ESTreeNode[]) : [];
      for (const param of params) {
        const typeAnn = param.typeAnnotation as ESTreeNode | undefined;
        if (typeAnn && typeof typeAnn.start === "number" && typeof typeAnn.end === "number") {
          replacements.push({ start: typeAnn.start - baseOffset, end: typeAnn.end - baseOffset, text: "" });
        }
      }
      const retType = node.returnType as ESTreeNode | undefined;
      if (retType && typeof retType.start === "number" && typeof retType.end === "number") {
        replacements.push({ start: retType.start - baseOffset, end: retType.end - baseOffset, text: "" });
      }
    }
    if (replacements.length === 0) return rawExpression.slice(relStart, relEnd);
    replacements.sort((left, right) => left.start - right.start);
    let out = "";
    let cursor = relStart;
    for (const rep of replacements) {
      if (rep.start < cursor || rep.end > relEnd) continue;
      out += rawExpression.slice(cursor, rep.start) + rep.text;
      cursor = rep.end;
    }
    return out + rawExpression.slice(cursor, relEnd);
  }

  return visit(expressionAst, shadowed);
}

export function transformWithBareGetters(
  rawExpression: string,
  expressionAst: ESTreeNode,
  loopGetterMap: ReadonlyMap<string, string>
): string {
  const bareIdents = BARE_GETTER_AST_MAP.get(expressionAst);
  if (!bareIdents || bareIdents.size === 0) {
    return rawExpression;
  }
  return rewriteExpressionText(
    rawExpression,
    expressionAst,
    new Set(),
    (name) => {
      const getterName = loopGetterMap.get(name);
      if (getterName === undefined) return undefined;
      return bareIdents.has(name) ? getterName : `${getterName}()`;
    },
    { unwrapTypeAssertions: true }
  );
}
