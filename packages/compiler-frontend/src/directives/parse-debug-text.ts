/**
 * @dotmix/compiler-frontend/directives/parse-debug-text — Parsers for the debug-and-text blocks: {dump}, {verbatim}.
 */

import {
  createDirectiveNode,
  type DirectiveGrammarEntry,
  type DumpNode,
  type TemplateNode,
  type VerbatimNode
} from "@dotmix/ast";
import { DiagnosticCodes } from "@dotmix/diagnostics";
import { failSyntax, type ParserContext } from "../types.js";
import { matchDirectiveCloseAt } from "./scanner.js";
import { findHeaderCloseOffset, parseSliceRequired } from "./scanner-expressions.js";

export function parseVerbatimBlock(
  ctx: ParserContext,
  startOffset: number,
  afterKeywordOffset: number
): TemplateNode {
  const headerClose = findHeaderCloseOffset(ctx.source, afterKeywordOffset, ctx.lineMap, startOffset, "verbatim");
  if (ctx.source.slice(afterKeywordOffset, headerClose).trim().length > 0) {
    failSyntax(DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'{verbatim}' does not accept header arguments.", ctx.lineMap, startOffset, headerClose + 1);
  }
  const contentStart = headerClose + 1;
  let scanOffset = contentStart;
  let closeStart = -1;
  let closeEnd = -1;
  while (scanOffset < ctx.source.length) {
    const nextBrace = ctx.source.indexOf("{", scanOffset);
    if (nextBrace === -1) break;
    const closeMatch = matchDirectiveCloseAt(ctx.source, nextBrace);
    if (closeMatch && closeMatch.entry.id === "verbatim") {
      closeStart = nextBrace;
      closeEnd = closeMatch.closeEnd;
      break;
    }
    scanOffset = nextBrace + 1;
  }
  if (closeStart === -1) {
    failSyntax(DiagnosticCodes.MIX_ERR_UNCLOSED_TAG, "Unclosed '{verbatim}' block: missing '{endverbatim}'.", ctx.lineMap, startOffset, ctx.source.length);
  }
  const content = ctx.source.slice(contentStart, closeStart);
  ctx.pos = closeEnd;
  return createDirectiveNode<VerbatimNode>({
    type: "Verbatim",
    form: "block",
    content,
    span: ctx.lineMap.span(startOffset, ctx.pos)
  });
}

export function parseDebugTextBlock(
  ctx: ParserContext,
  entry: DirectiveGrammarEntry,
  startOffset: number,
  afterKeywordOffset: number,
  headerClose: number
): TemplateNode | null {
  switch (entry.id) {
    case "dump": {
      const valSlice = parseSliceRequired(ctx.source, afterKeywordOffset, headerClose, ctx.lineMap, "'{dump}'");
      ctx.pos = headerClose + 1;
      return createDirectiveNode<DumpNode>({
        type: "Dump",
        form: "block",
        value: valSlice.expression,
        rawValue: valSlice.raw,
        span: ctx.lineMap.span(startOffset, ctx.pos)
      });
    }

    default:
      return null;
  }
}
