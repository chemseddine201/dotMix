/**
 * @dotmix/compiler-codegen/directives/emit-server-rendering — Client codegen for the server-rendering family: session, partial, json.
 */

import type { JsonNode, PartialNode, SessionBlockNode } from "@dotmix/ast";
import { indentLines } from "../types.js";
import type { CodegenContext } from "../context.js";
import { emitFragRenderFn } from "./emit-control.js";

export function emitSessionBlock(
  ctx: CodegenContext,
  node: SessionBlockNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean
): string[] {
  const sessionHelper = ctx.useHelper("__mixSessionBlock");
  const keyJs = ctx.emitExpr(node.rawKey, node.key, loopGetters);
  const getterVar = ctx.nextId("get_sessionVal");
  const nextGetters = new Map(loopGetters);
  if (node.asIdentifier) {
    nextGetters.set(node.asIdentifier, getterVar);
  }
  const renderFn = emitFragRenderFn(ctx, node.consequent, nextGetters, inSvg, "sessionFrag", [getterVar]);
  const elseFn = node.alternate ? emitFragRenderFn(ctx, node.alternate, loopGetters, inSvg, "elseFrag") : "null";
  return [
    `${sessionHelper}(${parentVar}, (${keyJs}), ${indentLines(renderFn, 2).trimStart()}, ${elseFn});`
  ];
}

export function emitPartial(
  ctx: CodegenContext,
  node: PartialNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean
): string[] {
  return ctx.emitTemplateNodes(node.children, parentVar, loopGetters, inSvg);
}

export function emitJson(
  ctx: CodegenContext,
  node: JsonNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>
): string[] {
  const jsonHelper = ctx.useHelper("__mixJsonScript");
  const idJs = ctx.emitExpr(node.rawId, node.id, loopGetters);
  const dataJs = ctx.emitExpr(node.rawData, node.data, loopGetters);
  return [`${jsonHelper}(${parentVar}, (${idJs}), () => (${dataJs}));`];
}
