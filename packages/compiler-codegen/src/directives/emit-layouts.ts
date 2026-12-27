/**
 * @dotmix/compiler-codegen/directives/emit-layouts — Client codegen for the layouts-and-stacks family: head, sections, yield, stacks.
 */

import type {
  HasSectionNode,
  HeadChildEntry,
  HeadGroupNode,
  SectionMissingNode,
  SectionNode,
  StackNode,
  StackPushNode,
  TemplateNode,
  YieldNode
} from "@dotmix/ast";
import { indentLines } from "../types.js";
import type { CodegenContext } from "../context.js";
import { emitFragRenderFn } from "./emit-control.js";

function emitHeadTextExpr(
  ctx: CodegenContext,
  nodes: readonly TemplateNode[],
  loopGetters: ReadonlyMap<string, string>
): string {
  const parts: string[] = [];
  for (const child of nodes) {
    if (child.type === "Text") {
      parts.push(JSON.stringify(child.value));
    } else if (child.type === "Interpolation") {
      const jsExpr = ctx.emitExpr(child.rawExpression, child.expression, loopGetters);
      parts.push(`String((${jsExpr}) ?? "")`);
    }
  }
  return parts.length > 0 ? parts.join(" + ") : "\"\"";
}

function emitHeadEntryObject(
  ctx: CodegenContext,
  entry: HeadChildEntry,
  loopGetters: ReadonlyMap<string, string>
): string {
  if (entry.tag === "title") {
    const textExpr = emitHeadTextExpr(ctx, entry.children, loopGetters);
    return `{ kind: "title", text: () => (${textExpr}) }`;
  }
  const attrPairs: string[] = [];
  for (const attr of entry.attributes) {
    if (attr.type === "StaticAttribute") {
      attrPairs.push(`${JSON.stringify(attr.name)}: ${JSON.stringify(attr.value)}`);
    } else if (attr.type === "DynamicAttribute") {
      const jsExpr = ctx.emitExpr(attr.rawExpression, attr.expression, loopGetters);
      attrPairs.push(`${JSON.stringify(attr.name)}: String((${jsExpr}) ?? "")`);
    }
  }
  return `{ kind: ${JSON.stringify(entry.tag)}, attrs: () => ({ ${attrPairs.join(", ")} }) }`;
}

export function emitHeadGroup(
  ctx: CodegenContext,
  node: HeadGroupNode,
  loopGetters: ReadonlyMap<string, string>
): string[] {
  if (node.entries.length === 0) return [];
  const headHelper = ctx.useHelper("__mixHead");
  const specs = node.entries.map((entry) => emitHeadEntryObject(ctx, entry, loopGetters));
  return [`${headHelper}([${specs.join(", ")}]);`];
}

export function emitSectionFallback(
  ctx: CodegenContext,
  node: SectionNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean
): string[] {
  return ctx.emitTemplateNodes(node.children, parentVar, loopGetters, inSvg);
}

export function emitYield(
  ctx: CodegenContext,
  node: YieldNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean
): string[] {
  const nameArg =
    node.name.type === "Literal" && typeof node.name.value === "string"
      ? JSON.stringify(node.name.value)
      : `(${ctx.emitExpr(node.rawName, node.name, loopGetters)})`;
  const fallbackFn = node.fallback.length > 0
    ? emitFragRenderFn(ctx, node.fallback, loopGetters, inSvg, "yieldFallbackFrag")
    : "null";
  return [`__renderSlot(${parentVar}, ${nameArg}, ${fallbackFn});`];
}

export function emitHasOrMissingSection(
  ctx: CodegenContext,
  node: HasSectionNode | SectionMissingNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean,
  invert: boolean
): string[] {
  const nameExpr =
    node.name.type === "Literal" && typeof node.name.value === "string"
      ? JSON.stringify(node.name.value)
      : `(${ctx.emitExpr(node.rawName, node.name, loopGetters)})`;
  const renderFn = emitFragRenderFn(ctx, node.children, loopGetters, inSvg, "sectionCondFrag");
  const condBody = invert ? `!(__props?.slots?.[${nameExpr}])` : `Boolean(__props?.slots?.[${nameExpr}])`;
  return [
    `__createConditional(${parentVar}, [`,
    `  {`,
    `    condition: () => ${condBody},`,
    `    render: ${indentLines(renderFn, 4).trimStart()}`,
    `  }`,
    `], null);`
  ];
}

export function emitStackPush(
  ctx: CodegenContext,
  node: StackPushNode,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean
): string[] {
  const helperName = ctx.useHelper(node.operation === "prepend" ? "__mixPrependStack" : "__mixPushStack");
  const targetJs = ctx.emitExpr(node.rawTarget, node.target, loopGetters);
  const renderFn = emitFragRenderFn(ctx, node.children, loopGetters, inSvg, "stackFrag");
  const onceArg = node.onceId ? `, (${ctx.emitExpr(node.rawOnceId ?? "", node.onceId, loopGetters)})` : "";
  return [`${helperName}((${targetJs}), ${renderFn}${onceArg});`];
}

export function emitStack(
  ctx: CodegenContext,
  node: StackNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>
): string[] {
  const stackHelper = ctx.useHelper("__mixRenderStack");
  const nameJs = ctx.emitExpr(node.rawName, node.name, loopGetters);
  return [`${stackHelper}(${parentVar}, (${nameJs}));`];
}
