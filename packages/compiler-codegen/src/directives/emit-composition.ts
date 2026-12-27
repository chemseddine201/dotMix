/**
 * @dotmix/compiler-codegen/directives/emit-composition — Client codegen for the composition family: include and includefirst.
 */

import type { IncludeFirstNode, IncludeNode } from "@dotmix/ast";
import type { CodegenContext } from "../context.js";
import { emitFragRenderFn } from "./emit-control.js";

export function emitInclude(
  ctx: CodegenContext,
  node: IncludeNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean
): string[] {
  const includeHelper = ctx.useHelper("__mixInclude");
  const compJs = ctx.emitExpr(node.rawComponent, node.component, loopGetters);
  const propsArg = node.props ? `() => (${ctx.emitExpr(node.rawProps ?? "", node.props, loopGetters)})` : "null";
  const optFields: string[] = [];
  if (node.condition) {
    optFields.push(`condition: () => (${ctx.emitExpr(node.rawCondition ?? "", node.condition, loopGetters)})`);
  }
  if (node.unless) {
    optFields.push(`unless: () => (${ctx.emitExpr(node.rawUnless ?? "", node.unless, loopGetters)})`);
  }
  if (node.pending.length > 0) {
    optFields.push(`pending: ${emitFragRenderFn(ctx, node.pending, loopGetters, inSvg, "incPendingFrag")}`);
  }
  if (node.fallback.length > 0) {
    optFields.push(`fallback: ${emitFragRenderFn(ctx, node.fallback, loopGetters, inSvg, "incFallbackFrag")}`);
  }
  const optsArg = optFields.length > 0 ? `{ ${optFields.join(", ")} }` : "undefined";
  return [`${includeHelper}(${parentVar}, () => (${compJs}), ${propsArg}, ${optsArg});`];
}

export function emitIncludeFirst(
  ctx: CodegenContext,
  node: IncludeFirstNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean
): string[] {
  const firstHelper = ctx.useHelper("__mixIncludeFirst");
  const candidatesJs = ctx.emitExpr(node.rawCandidates, node.candidates, loopGetters);
  const propsArg = node.props ? `() => (${ctx.emitExpr(node.rawProps ?? "", node.props, loopGetters)})` : "null";
  const optFields: string[] = [];
  if (node.pending.length > 0) {
    optFields.push(`pending: ${emitFragRenderFn(ctx, node.pending, loopGetters, inSvg, "incPendingFrag")}`);
  }
  if (node.fallback.length > 0) {
    optFields.push(`fallback: ${emitFragRenderFn(ctx, node.fallback, loopGetters, inSvg, "incFallbackFrag")}`);
  }
  const optsArg = optFields.length > 0 ? `{ ${optFields.join(", ")} }` : "undefined";
  return [`${firstHelper}(${parentVar}, () => (${candidatesJs}), ${propsArg}, ${optsArg});`];
}
