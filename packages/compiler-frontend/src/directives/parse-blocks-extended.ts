/**
 * @dotmix/compiler-frontend/directives/parse-blocks-extended — Form, layout, stack, composition, render-control, server, and debug block parsers.
 *
 * Forms and layouts are parsed in parse-forms-layouts.ts and every other family in its own module;
 * this function tries them in turn. A family returns null for a block it does not own, and every
 * block belongs to exactly one family.
 */

import type { DirectiveGrammarEntry, TemplateNode } from "@dotmix/ast";
import type { ParserContext } from "../types.js";
import { parseFormOrLayoutBlock } from "./parse-forms-layouts.js";
import { findHeaderCloseOffset } from "./scanner-expressions.js";
import { parseEnvironmentBlock } from "./parse-environment.js";
import { parseCompositionBlock } from "./parse-composition.js";
import { parseRenderControlBlock } from "./parse-render-control.js";
import { parseServerRenderingBlock } from "./parse-server-rendering.js";
import { parseDebugTextBlock, parseVerbatimBlock } from "./parse-debug-text.js";

export function parseExtendedDirectiveBlock(
  ctx: ParserContext,
  entry: DirectiveGrammarEntry,
  startOffset: number,
  afterKeywordOffset: number
): TemplateNode | null {
  if (entry.id === "verbatim") {
    return parseVerbatimBlock(ctx, startOffset, afterKeywordOffset);
  }

  const headerClose = findHeaderCloseOffset(ctx.source, afterKeywordOffset, ctx.lineMap, startOffset, entry.blockOpen);
  const formOrLayoutNode = parseFormOrLayoutBlock(ctx, entry, startOffset, afterKeywordOffset, headerClose);
  if (formOrLayoutNode) {
    return formOrLayoutNode;
  }

  return (
    parseEnvironmentBlock(ctx, entry, startOffset, afterKeywordOffset, headerClose) ??
    parseCompositionBlock(ctx, entry, startOffset, afterKeywordOffset, headerClose) ??
    parseRenderControlBlock(ctx, entry, startOffset, afterKeywordOffset, headerClose) ??
    parseServerRenderingBlock(ctx, entry, startOffset, afterKeywordOffset, headerClose) ??
    parseDebugTextBlock(ctx, entry, startOffset, afterKeywordOffset, headerClose)
  );
}
