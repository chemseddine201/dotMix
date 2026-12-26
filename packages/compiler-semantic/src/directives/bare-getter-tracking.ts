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

export function transformWithBareGetters(
  rawExpression: string,
  expressionAst: ESTreeNode,
  loopGetterMap: ReadonlyMap<string, string>
): string {
  const bareIdents = BARE_GETTER_AST_MAP.get(expressionAst);
  if (!bareIdents || bareIdents.size === 0) {
    return rawExpression;
  }
  const baseOffset = expressionAst.start ?? 0;

  function emitWithBare(node: ESTreeNode, shadowed: ReadonlySet<string>): string {
    const relStart = (node.start ?? baseOffset) - baseOffset;
    const relEnd = (node.end ?? baseOffset + rawExpression.length) - baseOffset;
    if (
      node.type === "TSAsExpression" ||
      node.type === "TSTypeAssertion" ||
      node.type === "TSNonNullExpression" ||
      node.type === "TSSatisfiesExpression"
    ) {
      const inner = node.expression as ESTreeNode | undefined;
      if (inner) return emitWithBare(inner, shadowed);
    }
    if (node.type === "Identifier" && typeof node.name === "string") {
      if (!shadowed.has(node.name) && loopGetterMap.has(node.name)) {
        const getterName = loopGetterMap.get(node.name)!;
        return bareIdents!.has(node.name) ? getterName : `${getterName}()`;
      }
      return rawExpression.slice(relStart, relEnd);
    }
    const nextShadowed = collectShadowedForNode(node, shadowed);
    const replacements: Array<{ start: number; end: number; text: string }> = [];
    for (const [propKey, propValue] of Object.entries(node)) {
      if (propKey === "type" || propKey === "start" || propKey === "end" || propKey === "loc" || propKey === "range" || propKey === "typeAnnotation" || propKey === "typeParameters" || propKey === "returnType") continue;
      if (node.type === "MemberExpression" && propKey === "property" && node.computed === false) continue;
      if ((node.type === "Property" || node.type === "ObjectProperty") && propKey === "key" && node.computed === false && node.shorthand !== true) continue;
      if (Array.isArray(propValue)) {
        for (const elem of propValue) {
          if (isESTreeNode(elem) && typeof elem.start === "number" && typeof elem.end === "number" && !elem.type.startsWith("TS")) {
            replacements.push({ start: elem.start - baseOffset, end: elem.end - baseOffset, text: emitWithBare(elem, nextShadowed) });
          }
        }
      } else if (isESTreeNode(propValue) && typeof propValue.start === "number" && typeof propValue.end === "number" && !propValue.type.startsWith("TS")) {
        replacements.push({ start: propValue.start - baseOffset, end: propValue.end - baseOffset, text: emitWithBare(propValue, nextShadowed) });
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

  return emitWithBare(expressionAst, new Set());
}
