/**
 * @dotmix/compiler-frontend/directives/parse-composition — Parsers for the composition blocks: {include}, {includefirst}.
 */

import {
  createDirectiveNode,
  deepFreeze,
  type DirectiveGrammarEntry,
  type ESTreeNode,
  type IncludeFirstNode,
  type IncludeNode,
  type TemplateNode
} from "@dotmix/ast";
import type { ParserContext } from "../types.js";
import { parseOptionalElseBlockBodies, parseSliceRequired, scanTopLevelKeywords } from "./scanner-expressions.js";

export function parseCompositionBlock(
  ctx: ParserContext,
  entry: DirectiveGrammarEntry,
  startOffset: number,
  afterKeywordOffset: number,
  headerClose: number
): TemplateNode | null {
  switch (entry.id) {
    case "include": {
      const keywords = scanTopLevelKeywords(ctx.source, afterKeywordOffset, headerClose, new Set(["with", "if", "unless"]));
      const withKw = keywords.find((kw) => kw.keyword === "with") ?? null;
      const ifKw = keywords.find((kw) => kw.keyword === "if") ?? null;
      const unlessKw = keywords.find((kw) => kw.keyword === "unless") ?? null;
      const firstKwOffset = keywords[0] ? keywords[0].startOffset : headerClose;
      const compSlice = parseSliceRequired(ctx.source, afterKeywordOffset, firstKwOffset, ctx.lineMap, "'{include}' component");
      let propsSlice: { raw: string; expression: ESTreeNode } | null = null;
      if (withKw) {
        const withIdx = keywords.indexOf(withKw);
        const nextBoundary = withIdx + 1 < keywords.length ? keywords[withIdx + 1]!.startOffset : headerClose;
        propsSlice = parseSliceRequired(ctx.source, withKw.endOffset, nextBoundary, ctx.lineMap, "'{include} with'");
      }
      let condSlice: { raw: string; expression: ESTreeNode } | null = null;
      if (ifKw) {
        const ifIdx = keywords.indexOf(ifKw);
        const nextBoundary = ifIdx + 1 < keywords.length ? keywords[ifIdx + 1]!.startOffset : headerClose;
        condSlice = parseSliceRequired(ctx.source, ifKw.endOffset, nextBoundary, ctx.lineMap, "'{include} if'");
      }
      let unlessSlice: { raw: string; expression: ESTreeNode } | null = null;
      if (unlessKw) {
        const unlessIdx = keywords.indexOf(unlessKw);
        const nextBoundary = unlessIdx + 1 < keywords.length ? keywords[unlessIdx + 1]!.startOffset : headerClose;
        unlessSlice = parseSliceRequired(ctx.source, unlessKw.endOffset, nextBoundary, ctx.lineMap, "'{include} unless'");
      }
      ctx.pos = headerClose + 1;
      return createDirectiveNode<IncludeNode>({
        type: "Include",
        form: "block",
        component: compSlice.expression,
        rawComponent: compSlice.raw,
        props: propsSlice ? propsSlice.expression : null,
        rawProps: propsSlice ? propsSlice.raw : null,
        condition: condSlice ? condSlice.expression : null,
        rawCondition: condSlice ? condSlice.raw : null,
        unless: unlessSlice ? unlessSlice.expression : null,
        rawUnless: unlessSlice ? unlessSlice.raw : null,
        pending: deepFreeze([]),
        fallback: deepFreeze([]),
        span: ctx.lineMap.span(startOffset, ctx.pos)
      });
    }

    case "includefirst": {
      const keywords = scanTopLevelKeywords(ctx.source, afterKeywordOffset, headerClose, new Set(["with"]));
      const withKw = keywords[0];
      const candidatesSlice = parseSliceRequired(
        ctx.source,
        afterKeywordOffset,
        withKw ? withKw.startOffset : headerClose,
        ctx.lineMap,
        "'{includefirst}'"
      );
      const propsSlice = withKw
        ? parseSliceRequired(ctx.source, withKw.endOffset, headerClose, ctx.lineMap, "'{includefirst} with'")
        : null;
      ctx.pos = headerClose + 1;
      const { consequent, alternate } = parseOptionalElseBlockBodies(ctx, entry, startOffset);
      return createDirectiveNode<IncludeFirstNode>({
        type: "IncludeFirst",
        form: "block",
        candidates: candidatesSlice.expression,
        rawCandidates: candidatesSlice.raw,
        props: propsSlice ? propsSlice.expression : null,
        rawProps: propsSlice ? propsSlice.raw : null,
        pending: deepFreeze(consequent),
        fallback: deepFreeze(alternate ?? []),
        span: ctx.lineMap.span(startOffset, ctx.pos)
      });
    }

    default:
      return null;
  }
}
