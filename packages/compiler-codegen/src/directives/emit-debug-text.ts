/**
 * @dotmix/compiler-codegen/directives/emit-debug-text — Client codegen for the debug-and-text family: dump and verbatim.
 */

import type { DumpNode, VerbatimNode } from "@dotmix/ast";
import type { CodegenContext } from "../context.js";

export function emitDump(
  ctx: CodegenContext,
  node: DumpNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>
): string[] {
  if (ctx.mode !== "development") {
    return [];
  }
  const jsonFmtHelper = ctx.useHelper("__mixJson");
  const valJs = ctx.emitExpr(node.rawValue, node.value, loopGetters);
  const detailsVar = ctx.nextId("dumpDetails");
  const summaryVar = ctx.nextId("dumpSummary");
  const preVar = ctx.nextId("dumpPre");
  const txtVar = ctx.nextId("dumpTxt");
  return [
    `const ${detailsVar} = __createElement("details");`,
    `__setAttribute(${detailsVar}, "class", "mix-dump");`,
    `const ${summaryVar} = __createElement("summary");`,
    `__insertNode(${summaryVar}, __createTextNode("Dump"));`,
    `const ${preVar} = __createElement("pre");`,
    `const ${txtVar} = __createTextNode("");`,
    `createEffect(() => { __setText(${txtVar}, ${jsonFmtHelper}((${valJs}), 2)); });`,
    `__insertNode(${preVar}, ${txtVar});`,
    `__insertNode(${detailsVar}, ${summaryVar});`,
    `__insertNode(${detailsVar}, ${preVar});`,
    `__insertNode(${parentVar}, ${detailsVar});`
  ];
}

export function emitVerbatim(
  ctx: CodegenContext,
  node: VerbatimNode,
  parentVar: string
): string[] {
  const txtVar = ctx.nextId("verbatimTxt");
  return [
    `const ${txtVar} = __createTextNode(${JSON.stringify(node.content)});`,
    `__insertNode(${parentVar}, ${txtVar});`
  ];
}
