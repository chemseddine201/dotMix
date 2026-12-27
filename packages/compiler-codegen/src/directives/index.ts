/**
 * @dotmix/compiler-codegen/directives — Client directive codegen dispatcher.
 */

import type { DirectiveTemplateNode, TemplateNode } from "@dotmix/ast";
import { DiagnosticCodes, MixDiagnosticError } from "@dotmix/diagnostics";
import type { CodegenContext } from "../context.js";
import {
  emitAuthBlock,
  emitCanAnyBlock,
  emitCanChain,
  emitCannotBlock,
  emitContextBlock,
  emitCsrf,
  emitEnvGate,
  emitFieldError,
  emitFieldValid,
  emitFormErrors,
  emitGuestBlock,
  emitMethod
} from "./emit-auth-forms.js";
import {
  emitEachExtBlock,
  emitForBlock,
  emitIsEmptyBlock,
  emitIsSetBlock,
  emitSwitchBlock,
  emitTemplateRenderFunctionFallback,
  emitUnlessBlock
} from "./emit-control.js";
import {
  emitHasOrMissingSection,
  emitHeadGroup,
  emitSectionFallback,
  emitStack,
  emitStackPush,
  emitYield
} from "./emit-layouts.js";
import { emitInclude, emitIncludeFirst } from "./emit-composition.js";
import {
  emitHydrate,
  emitKeepAliveBlock,
  emitLazy,
  emitMemo,
  emitOnce,
  emitTryBlock
} from "./emit-render-control.js";
import { emitJson, emitPartial, emitSessionBlock } from "./emit-server-rendering.js";
import { emitDump, emitVerbatim } from "./emit-debug-text.js";

export * from "./emit-attrs.js";

export function emitDirectiveTemplateNode(
  ctx: CodegenContext,
  node: TemplateNode,
  parentVar: string,
  loopGetters: ReadonlyMap<string, string>,
  inSvg: boolean
): string[] {
  switch (node.type) {
    case "UnlessBlock":
      return emitUnlessBlock(ctx, node, parentVar, loopGetters, inSvg);
    case "IsSetBlock":
      return emitIsSetBlock(ctx, node, parentVar, loopGetters, inSvg);
    case "IsEmptyBlock":
      return emitIsEmptyBlock(ctx, node, parentVar, loopGetters, inSvg);
    case "SwitchBlock":
      return emitSwitchBlock(ctx, node, parentVar, loopGetters, inSvg);
    case "EachExtBlock":
      return emitEachExtBlock(ctx, node, parentVar, loopGetters, inSvg);
    case "ForBlock":
      return emitForBlock(ctx, node, parentVar, loopGetters, inSvg);
    case "AuthBlock":
      return emitAuthBlock(ctx, node, parentVar, loopGetters, inSvg);
    case "GuestBlock":
      return emitGuestBlock(ctx, node, parentVar, loopGetters, inSvg);
    case "CanChain":
      return emitCanChain(ctx, node, parentVar, loopGetters, inSvg);
    case "CannotBlock":
      return emitCannotBlock(ctx, node, parentVar, loopGetters, inSvg);
    case "CanAnyBlock":
      return emitCanAnyBlock(ctx, node, parentVar, loopGetters, inSvg);
    case "EnvGate":
      return emitEnvGate(ctx, node, parentVar, loopGetters, inSvg);
    case "ContextBlock":
      return emitContextBlock(ctx, node, parentVar, loopGetters, inSvg);
    case "FieldError":
      return emitFieldError(ctx, node, parentVar, loopGetters, inSvg);
    case "FormErrors":
      return emitFormErrors(ctx, node, parentVar, loopGetters, inSvg);
    case "FieldValid":
      return emitFieldValid(ctx, node, parentVar, loopGetters, inSvg);
    case "Csrf":
      return emitCsrf(ctx, node, parentVar);
    case "Method":
      return emitMethod(ctx, node, parentVar, loopGetters);
    case "Section":
      return emitSectionFallback(ctx, node, parentVar, loopGetters, inSvg);
    case "Yield":
      return emitYield(ctx, node, parentVar, loopGetters, inSvg);
    case "HasSection":
      return emitHasOrMissingSection(ctx, node, parentVar, loopGetters, inSvg, false);
    case "SectionMissing":
      return emitHasOrMissingSection(ctx, node, parentVar, loopGetters, inSvg, true);
    case "StackPush":
      return emitStackPush(ctx, node, loopGetters, inSvg);
    case "Stack":
      return emitStack(ctx, node, parentVar, loopGetters);
    case "HeadGroup":
      return emitHeadGroup(ctx, node, loopGetters);
    case "Include":
      return emitInclude(ctx, node, parentVar, loopGetters, inSvg);
    case "IncludeFirst":
      return emitIncludeFirst(ctx, node, parentVar, loopGetters, inSvg);
    case "Once":
      return emitOnce(ctx, node, parentVar, loopGetters, inSvg);
    case "Memo":
      return emitMemo(ctx, node, parentVar, loopGetters, inSvg);
    case "Lazy":
      return emitLazy(ctx, node, parentVar, loopGetters, inSvg);
    case "Hydrate":
      return emitHydrate(ctx, node, parentVar, loopGetters, inSvg);
    case "TryBlock":
      return emitTryBlock(ctx, node, parentVar, loopGetters, inSvg);
    case "KeepAliveBlock":
      return emitKeepAliveBlock(ctx, node, parentVar, loopGetters, inSvg);
    case "SessionBlock":
      return emitSessionBlock(ctx, node, parentVar, loopGetters, inSvg);
    case "Partial":
      return emitPartial(ctx, node, parentVar, loopGetters, inSvg);
    case "Json":
      return emitJson(ctx, node, parentVar, loopGetters);
    case "Dump":
      return emitDump(ctx, node, parentVar, loopGetters);
    case "Verbatim":
      return emitVerbatim(ctx, node, parentVar);
    case "TemplateRenderFunction":
      return emitTemplateRenderFunctionFallback(ctx, node, parentVar, loopGetters, inSvg);
    default: {
      // Compile-time exhaustiveness: if a directive node type is missing above, it stays in the type
      // of `node` here and this assignment stops the build.
      const unhandled: Exclude<typeof node, DirectiveTemplateNode> = node;
      throw unhandledTemplateNode("client codegen", unhandled);
    }
  }
}

/**
 * A template node that no emitter handles used to vanish from the output without a trace. It is an
 * internal compiler error, reported with the node's type and source position.
 */
function unhandledTemplateNode(stage: string, node: { readonly type: string; readonly span: TemplateNode["span"] }): MixDiagnosticError {
  return new MixDiagnosticError({
    code: DiagnosticCodes.MIX_INTERNAL_UNHANDLED_NODE,
    severity: "error",
    message: `Internal compiler error: ${stage} has no emitter for template node type "${String(node.type)}".`,
    span: node.span
  });
}
