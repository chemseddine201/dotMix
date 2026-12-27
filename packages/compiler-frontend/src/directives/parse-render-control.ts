/**
 * @dotmix/compiler-frontend/directives/parse-render-control — Parsers for the render-control blocks: {once}, {memo}, {lazy}, {hydrate}, {try}, {keepalive}.
 */

import {
  createDirectiveNode,
  deepFreeze,
  parseHydrateWhenSpec,
  type DirectiveGrammarEntry,
  type ESTreeNode,
  type HydrateNode,
  type KeepAliveBlockNode,
  type LazyNode,
  type MemoNode,
  type OnceNode,
  type TemplateNode,
  type TryBlockNode
} from "@dotmix/ast";
import { DiagnosticCodes } from "@dotmix/diagnostics";
import { failSyntax, type ParserContext } from "../types.js";
import { isValidIdentifierName, matchDirectiveBranchAt } from "./scanner.js";
import {
  consumeExpectedClose,
  findHeaderCloseOffset,
  isClosingTagFor,
  parseOptionalElseBlockBodies,
  parseSingleBody,
  parseSliceRequired,
  scanTopLevelKeywords
} from "./scanner-expressions.js";
import { parseAsIdentSlice } from "./parse-as-identifier.js";

export function parseRenderControlBlock(
  ctx: ParserContext,
  entry: DirectiveGrammarEntry,
  startOffset: number,
  afterKeywordOffset: number,
  headerClose: number
): TemplateNode | null {
  switch (entry.id) {
    case "once": {
      ctx.pos = headerClose + 1;
      const children = parseSingleBody(ctx, entry, startOffset);
      return createDirectiveNode<OnceNode>({
        type: "Once",
        form: "block",
        children: deepFreeze(children),
        span: ctx.lineMap.span(startOffset, ctx.pos)
      });
    }

    case "memo": {
      const keywords = scanTopLevelKeywords(ctx.source, afterKeywordOffset, headerClose, new Set(["on", "by"]));
      const onKw = keywords.find((kw) => kw.keyword === "on");
      const byKw = keywords.find((kw) => kw.keyword === "by");
      const depsStart = onKw ? onKw.endOffset : afterKeywordOffset;
      const depsSlice = parseSliceRequired(ctx.source, depsStart, byKw ? byKw.startOffset : headerClose, ctx.lineMap, "'{memo}'");
      const equalsSlice = byKw
        ? parseSliceRequired(ctx.source, byKw.endOffset, headerClose, ctx.lineMap, "'{memo} by'")
        : null;
      ctx.pos = headerClose + 1;
      const children = parseSingleBody(ctx, entry, startOffset);
      return createDirectiveNode<MemoNode>({
        type: "Memo",
        form: "block",
        deps: depsSlice.expression,
        rawDeps: depsSlice.raw,
        equals: equalsSlice ? equalsSlice.expression : null,
        rawEquals: equalsSlice ? equalsSlice.raw : null,
        children: deepFreeze(children),
        span: ctx.lineMap.span(startOffset, ctx.pos)
      });
    }

    case "lazy": {
      const rawHeader = ctx.source.slice(afterKeywordOffset, headerClose).trim();
      let trigger: "visible" | "idle" = "visible";
      let triggerExpr: ESTreeNode | null = null;
      let rawTriggerExpr: string | null = null;
      if (rawHeader.length > 0) {
        if (rawHeader === "idle" || rawHeader === "visible") {
          trigger = rawHeader;
        } else {
          const triggerSlice = parseSliceRequired(ctx.source, afterKeywordOffset, headerClose, ctx.lineMap, "'{lazy}'");
          triggerExpr = triggerSlice.expression;
          rawTriggerExpr = triggerSlice.raw;
          if (triggerSlice.raw === '"idle"' || triggerSlice.raw === "'idle'") {
            trigger = "idle";
          }
        }
      }
      ctx.pos = headerClose + 1;
      const { consequent, alternate } = parseOptionalElseBlockBodies(ctx, entry, startOffset);
      return createDirectiveNode<LazyNode>({
        type: "Lazy",
        form: "block",
        trigger,
        triggerExpr,
        rawTriggerExpr,
        children: deepFreeze(consequent),
        fallback: deepFreeze(alternate ?? []),
        span: ctx.lineMap.span(startOffset, ctx.pos)
      });
    }

    case "hydrate": {
      const rawHeader = ctx.source.slice(afterKeywordOffset, headerClose).trim();
      const spec = parseHydrateWhenSpec(rawHeader);
      if (!spec) {
        failSyntax(
          DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
          "'{hydrate}' requires one of: load, idle, visible, media \"<query>\", or never.",
          ctx.lineMap,
          startOffset,
          headerClose + 1
        );
      }
      ctx.pos = headerClose + 1;
      const children = parseSingleBody(ctx, entry, startOffset);
      return createDirectiveNode<HydrateNode>({
        type: "Hydrate",
        form: "block",
        when: spec.when,
        media: spec.media,
        children: deepFreeze(children),
        span: ctx.lineMap.span(startOffset, ctx.pos)
      });
    }

    case "try": {
      if (ctx.source.slice(afterKeywordOffset, headerClose).trim().length > 0) {
        failSyntax(DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'{try}' does not accept header arguments.", ctx.lineMap, startOffset, headerClose + 1);
      }
      ctx.pos = headerClose + 1;
      const isCatchOrEndTry = (): boolean => {
        if (isClosingTagFor(ctx.source, ctx.pos, entry)) return true;
        const br = matchDirectiveBranchAt(ctx.source, ctx.pos);
        return br !== null && br.marker === "catch";
      };
      const children = ctx.parseChildren(isCatchOrEndTry);
      let catchIdentifier: string | null = null;
      let resetIdentifier: string | null = null;
      let fallback: TemplateNode[] = [];
      const catchBranch = matchDirectiveBranchAt(ctx.source, ctx.pos);
      if (catchBranch && catchBranch.marker === "catch") {
        if (catchBranch.noArgCloseEnd !== null) {
          ctx.pos = catchBranch.noArgCloseEnd;
        } else {
          const catchClose = findHeaderCloseOffset(ctx.source, catchBranch.afterKeywordOffset, ctx.lineMap, catchBranch.startOffset, "catch");
          const rawHeader = ctx.source.slice(catchBranch.afterKeywordOffset, catchClose).trim();
          const unwrapped = rawHeader.startsWith("(") && rawHeader.endsWith(")")
            ? rawHeader.slice(1, -1).trim()
            : rawHeader;
          const parts = unwrapped.split(",").map((p) => p.trim()).filter(Boolean);
          if (parts.length > 2) {
            failSyntax(DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'{catch}' accepts at most two identifiers: '{catch err}' or '{catch err, reset}'.", ctx.lineMap, catchBranch.startOffset, catchClose + 1);
          }
          if (parts[0]) {
            if (!isValidIdentifierName(parts[0])) {
              failSyntax(DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, `Invalid catch identifier '${parts[0]}' in '{try}'.`, ctx.lineMap, catchBranch.startOffset, catchClose + 1);
            }
            catchIdentifier = parts[0];
          }
          if (parts[1]) {
            if (!isValidIdentifierName(parts[1])) {
              failSyntax(DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, `Invalid reset identifier '${parts[1]}' in '{try}'.`, ctx.lineMap, catchBranch.startOffset, catchClose + 1);
            }
            resetIdentifier = parts[1];
          }
          ctx.pos = catchClose + 1;
        }
        fallback = ctx.parseChildren(() => isClosingTagFor(ctx.source, ctx.pos, entry));
      } else {
        failSyntax(DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'{try}' block requires a '{catch}' branch before '{endtry}'.", ctx.lineMap, startOffset, ctx.pos);
      }
      consumeExpectedClose(ctx, entry, startOffset);
      return createDirectiveNode<TryBlockNode>({
        type: "TryBlock",
        form: "block",
        children: deepFreeze(children),
        catchIdentifier,
        resetIdentifier,
        fallback: deepFreeze(fallback),
        span: ctx.lineMap.span(startOffset, ctx.pos)
      });
    }

    case "keepalive": {
      const keywords = scanTopLevelKeywords(ctx.source, afterKeywordOffset, headerClose, new Set(["max", "as"]));
      const maxKw = keywords.find((kw) => kw.keyword === "max");
      const asKw = keywords.find((kw) => kw.keyword === "as");
      const firstKwOffset = keywords[0] ? keywords[0].startOffset : headerClose;
      const keySlice = parseSliceRequired(ctx.source, afterKeywordOffset, firstKwOffset, ctx.lineMap, "'{keepalive}'");
      const maxSlice = maxKw
        ? parseSliceRequired(
            ctx.source,
            maxKw.endOffset,
            asKw && asKw.startOffset > maxKw.endOffset ? asKw.startOffset : headerClose,
            ctx.lineMap,
            "'{keepalive} max'"
          )
        : null;
      const asIdentifier = asKw ? parseAsIdentSlice(ctx, asKw.endOffset, headerClose, "keepalive") : null;
      ctx.pos = headerClose + 1;
      const children = parseSingleBody(ctx, entry, startOffset);
      return createDirectiveNode<KeepAliveBlockNode>({
        type: "KeepAliveBlock",
        form: "block",
        activeKey: keySlice.expression,
        rawActiveKey: keySlice.raw,
        max: maxSlice ? maxSlice.expression : null,
        rawMax: maxSlice ? maxSlice.raw : null,
        asIdentifier,
        children: deepFreeze(children),
        span: ctx.lineMap.span(startOffset, ctx.pos)
      });
    }

    default:
      return null;
  }
}
