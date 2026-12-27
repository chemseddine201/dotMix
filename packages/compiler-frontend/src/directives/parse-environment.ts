/**
 * @dotmix/compiler-frontend/directives/parse-environment — Parser for the environment-and-context block: {context}.
 */

import {
  createDirectiveNode,
  deepFreeze,
  type ContextBlockNode,
  type DirectiveGrammarEntry,
  type TemplateNode
} from "@dotmix/ast";
import { DiagnosticCodes } from "@dotmix/diagnostics";
import { failSyntax, type ParserContext } from "../types.js";
import { parseOptionalElseBlockBodies, parseSliceRequired, scanTopLevelKeywords } from "./scanner-expressions.js";
import { parseAsIdentSlice } from "./parse-as-identifier.js";

export function parseEnvironmentBlock(
  ctx: ParserContext,
  entry: DirectiveGrammarEntry,
  startOffset: number,
  afterKeywordOffset: number,
  headerClose: number
): TemplateNode | null {
  switch (entry.id) {
    case "context": {
      const keywords = scanTopLevelKeywords(ctx.source, afterKeywordOffset, headerClose, new Set(["as"]));
      const asKw = keywords[0];
      if (!asKw) {
        failSyntax(DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'{context}' requires 'as <ident>'.", ctx.lineMap, startOffset, headerClose + 1);
      }
      const ctxExpr = parseSliceRequired(ctx.source, afterKeywordOffset, asKw.startOffset, ctx.lineMap, "'{context}'");
      const asIdentifier = parseAsIdentSlice(ctx, asKw.endOffset, headerClose, "context");
      ctx.pos = headerClose + 1;
      const { consequent, alternate } = parseOptionalElseBlockBodies(ctx, entry, startOffset);
      return createDirectiveNode<ContextBlockNode>({
        type: "ContextBlock",
        form: "block",
        contextExpr: ctxExpr.expression,
        rawContextExpr: ctxExpr.raw,
        asIdentifier,
        consequent: deepFreeze(consequent),
        alternate: alternate ? deepFreeze(alternate) : null,
        span: ctx.lineMap.span(startOffset, ctx.pos)
      });
    }

    default:
      return null;
  }
}
