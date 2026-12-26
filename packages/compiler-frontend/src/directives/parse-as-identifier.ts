/**
 * @dotmix/compiler-frontend/directives/parse-as-identifier — Reads the identifier after `as` in a block header (moved verbatim from parse-blocks-extended.ts).
 */

import { DiagnosticCodes } from "@dotmix/diagnostics";
import { skipJsWhitespaceAndComments } from "../expression.js";
import { failSyntax, type ParserContext } from "../types.js";
import { isValidIdentifierName } from "./scanner.js";

export function parseAsIdentSlice(ctx: ParserContext, asStart: number, headerClose: number, blockName: string): string {
  const identStart = skipJsWhitespaceAndComments(ctx.source, asStart, ctx.lineMap, headerClose);
  const identRaw = ctx.source.slice(identStart, headerClose).trim();
  if (!isValidIdentifierName(identRaw)) {
    failSyntax(
      DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
      `Expected valid identifier after 'as' in '{${blockName}}' block.`,
      ctx.lineMap,
      identStart,
      Math.max(identStart + 1, headerClose)
    );
  }
  return identRaw;
}
