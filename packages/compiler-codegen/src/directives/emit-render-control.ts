/**
 * @dotmix/compiler-codegen/directives/emit-render-control — Client codegen for the render-control family: once, memo, lazy, hydrate, try, keepalive.
 */

import type {
  HydrateNode,
  KeepAliveBlockNode,
  LazyNode,
  MemoNode,
  OnceNode,
  TryBlockNode
} from "@dotmix/ast";
import { indentLines } from "../types.js";
import type { CodegenContext } from "../context.js";
import { emitFragRenderFn } from "./emit-control.js";

export function emitOnce(
  ctx: CodegenContext,
  node: OnceNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean
): string[] {
  const onceHelper = ctx.useHelper("__mixOnce");
  const renderFn = emitFragRenderFn(ctx, node.children, loopGetters, inSvg, "onceFrag");
  return [`${onceHelper}(${parentVar}, ${indentLines(renderFn, 2).trimStart()});`];
}

export function emitMemo(
  ctx: CodegenContext,
  node: MemoNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean
): string[] {
  const memoHelper = ctx.useHelper("__mixMemo");
  const depsJs = ctx.emitExpr(node.rawDeps, node.deps, loopGetters);
  const renderFn = emitFragRenderFn(ctx, node.children, loopGetters, inSvg, "memoFrag");
  const equalsArg = node.equals ? `(${ctx.emitExpr(node.rawEquals ?? "", node.equals, loopGetters)})` : "null";
  return [`${memoHelper}(${parentVar}, () => (${depsJs}), ${indentLines(renderFn, 2).trimStart()}, ${equalsArg});`];
}

export function emitLazy(
  ctx: CodegenContext,
  node: LazyNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean
): string[] {
  const lazyHelper = ctx.useHelper("__mixLazy");
  const renderFn = emitFragRenderFn(ctx, node.children, loopGetters, inSvg, "lazyFrag");
  const fallbackArg = node.fallback.length > 0
    ? emitFragRenderFn(ctx, node.fallback, loopGetters, inSvg, "lazyFallbackFrag")
    : "null";
  return [`${lazyHelper}(${parentVar}, ${JSON.stringify(node.trigger)}, ${indentLines(renderFn, 2).trimStart()}, ${fallbackArg});`];
}

export function emitHydrate(
  ctx: CodegenContext,
  node: HydrateNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean
): string[] {
  return ctx.emitTemplateNodes(node.children, parentVar, loopGetters, inSvg);
}

export function emitTryBlock(
  ctx: CodegenContext,
  node: TryBlockNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean
): string[] {
  const boundaryHelper = ctx.useHelper("createErrorBoundary as __createErrorBoundary");
  const tryFn = emitFragRenderFn(ctx, node.children, loopGetters, inSvg, "tryFrag");
  const errGetterVar = ctx.nextId("get_tryErr");
  const resetParam = node.resetIdentifier ?? ctx.nextId("tryReset");
  const fallbackGetters = new Map(loopGetters);
  if (node.catchIdentifier) {
    fallbackGetters.set(node.catchIdentifier, errGetterVar);
  }
  if (node.resetIdentifier) {
    fallbackGetters.delete(node.resetIdentifier);
  }
  const catchFn = emitFragRenderFn(
    ctx,
    node.fallback,
    fallbackGetters,
    inSvg,
    "catchFrag",
    [errGetterVar, resetParam]
  );
  return [
    `${ctx.markExprSpan(boundaryHelper, "{try}", node.span.start.offset)}(`,
    `  ${parentVar},`,
    `  ${indentLines(tryFn, 2).trimStart()},`,
    `  ${indentLines(catchFn, 2).trimStart()}`,
    `);`
  ];
}

export function emitKeepAliveBlock(
  ctx: CodegenContext,
  node: KeepAliveBlockNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean
): string[] {
  const kaHelper = ctx.useHelper("KeepAlive as __KeepAlive");
  const keyJs = ctx.emitExpr(node.rawActiveKey, node.activeKey, loopGetters);
  const keyParamVar = ctx.nextId("kaKey");
  const keyGetterVar = ctx.nextId("get_kaKey");
  const nextGetters = new Map(loopGetters);
  if (node.asIdentifier) {
    nextGetters.set(node.asIdentifier, keyGetterVar);
  }
  const bodyFrag = ctx.nextId("kaFrag");
  const bodyLines = [
    `const ${keyGetterVar} = () => ${keyParamVar};`,
    `void ${keyGetterVar};`,
    `const ${bodyFrag} = document.createDocumentFragment();`,
    ...ctx.emitTemplateNodes(node.children, bodyFrag, nextGetters, inSvg),
    `return [...${bodyFrag}.childNodes];`
  ];
  const maxField = node.max ? `, max: (${ctx.emitExpr(node.rawMax ?? "", node.max, loopGetters)})` : "";
  return [
    `${kaHelper}({`,
    `  activeKey: () => (${keyJs})${maxField},`,
    `  children: (${keyParamVar}) => {`,
    indentLines(bodyLines.join("\n"), 4),
    `  }`,
    `}, ${parentVar});`
  ];
}
