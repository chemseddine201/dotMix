/**
 * @dotmix/compiler-frontend/directives/parse-server-rendering — Parsers for the server-rendering blocks: {session}, {json}.
 */

import {
  createDirectiveNode,
  deepFreeze,
  type DirectiveGrammarEntry,
  type JsonNode,
  type SessionBlockNode,
  type TemplateNode
} from "@dotmix/ast";
import { DiagnosticCodes } from "@dotmix/diagnostics";
import { failSyntax, type ParserContext } from "../types.js";
import { parseOptionalElseBlockBodies, parseSliceRequired, scanTopLevelKeywords } from "./scanner-expressions.js";
import { parseAsIdentSlice } from "./parse-as-identifier.js";

export function parseServerRenderingBlock(
  ctx: ParserContext,
  entry: DirectiveGrammarEntry,
  startOffset: number,
  afterKeywordOffset: number,
  headerClose: number
): TemplateNode | null {
  switch (entry.id) {
    case "session": {
      const keywords = scanTopLevelKeywords(ctx.source, afterKeywordOffset, headerClose, new Set(["as"]));
      const asKw = keywords[0];
      const keySlice = parseSliceRequired(
        ctx.source,
        afterKeywordOffset,
        asKw ? asKw.startOffset : headerClose,
        ctx.lineMap,
        "'{session}'"
      );
      const asIdentifier = asKw ? parseAsIdentSlice(ctx, asKw.endOffset, headerClose, "session") : null;
      ctx.pos = headerClose + 1;
      const { consequent, alternate } = parseOptionalElseBlockBodies(ctx, entry, startOffset);
      return createDirectiveNode<SessionBlockNode>({
        type: "SessionBlock",
        form: "block",
        key: keySlice.expression,
        rawKey: keySlice.raw,
        asIdentifier,
        consequent: deepFreeze(consequent),
        alternate: alternate ? deepFreeze(alternate) : null,
        span: ctx.lineMap.span(startOffset, ctx.pos)
      });
    }

    case "json": {
      const keywords = scanTopLevelKeywords(ctx.source, afterKeywordOffset, headerClose, new Set(["as"]));
      const asKw = keywords[0];
      if (!asKw) {
        failSyntax(DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'{json}' requires 'as <id>'.", ctx.lineMap, startOffset, headerClose + 1);
      }
      const dataSlice = parseSliceRequired(ctx.source, afterKeywordOffset, asKw.startOffset, ctx.lineMap, "'{json}' data");
      const idSlice = parseSliceRequired(ctx.source, asKw.endOffset, headerClose, ctx.lineMap, "'{json}' id");
      ctx.pos = headerClose + 1;
      return createDirectiveNode<JsonNode>({
        type: "Json",
        form: "block",
        id: idSlice.expression,
        rawId: idSlice.raw,
        data: dataSlice.expression,
        rawData: dataSlice.raw,
        span: ctx.lineMap.span(startOffset, ctx.pos)
      });
    }

    default:
      return null;
  }
}
