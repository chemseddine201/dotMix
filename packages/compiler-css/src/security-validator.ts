/**
 * @dotmix/compiler-css/security-validator — Static CSS AST security validator.
 */

import type { CssPlainNode } from "css-tree";
import { MixDiagnosticError, DiagnosticCodes } from "@dotmix/diagnostics";
import { toMixSpan, type CssCompileOptions } from "./types.js";
import { parseImportStatement } from "./import-statement.js";

export function isSafeStaticCssUrl(rawUrl: string): boolean {
  // Strip control characters and whitespace before checking protocol (R-URL-01, R-CSS-05)
  const unquoted = rawUrl.replace(/^['"]|['"]$/g, "");
  let cleaned = "";
  for (let i = 0; i < unquoted.length; i++) {
    const code = unquoted.charCodeAt(i);
    if (code > 0x20 && code !== 0x7f) {
      cleaned += unquoted[i]!;
    }
  }
  cleaned = cleaned.toLowerCase();

  if (
    cleaned.startsWith("javascript:") ||
    cleaned.startsWith("vbscript:") ||
    cleaned.startsWith("data:text/html") ||
    cleaned.startsWith("data:image/svg+xml")
  ) {
    return false;
  }

  if (cleaned.startsWith("data:")) {
    return /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);/i.test(cleaned);
  }

  return true;
}

export function validateCssCharsetHeader(cssSource: string, options?: CssCompileOptions): void {
  const charsetMatch = /@charset\b/i.exec(cssSource);
  if (charsetMatch) {
    throw new MixDiagnosticError({
      code: DiagnosticCodes.MIX_ERR_CSS_FORBIDDEN_CHARSET,
      message: "'@charset' is forbidden in component <style> blocks.",
      severity: "error",
      span: toMixSpan(
        {
          start: { line: 1, column: charsetMatch.index + 1, offset: charsetMatch.index },
          end: {
            line: 1,
            column: charsetMatch.index + charsetMatch[0].length + 1,
            offset: charsetMatch.index + charsetMatch[0].length
          }
        },
        options
      )
    });
  }
}

/**
 * Any `@import`/`@charset` still present in the AST is forbidden: in scoped
 * component CSS always; in global CSS because the valid leading statements
 * were already extracted by `extractGlobalCssHead`, so what remains is
 * misplaced (browsers would silently ignore it) or local.
 */
export function validateAtruleSecurity(atName: string, node: CssPlainNode, options?: CssCompileOptions): void {
  const scoped = options?.scoped ?? true;
  if (atName === "import") {
    throw new MixDiagnosticError({
      code: DiagnosticCodes.MIX_ERR_CSS_FORBIDDEN_IMPORT,
      message: scoped
        ? "'@import' is forbidden in component <style> blocks; use a global stylesheet for external imports."
        : "'@import' must precede all other rules in a global stylesheet; a later one is ignored by browsers.",
      severity: "error",
      span: toMixSpan(node.loc, options)
    });
  }
  if (atName === "charset") {
    throw new MixDiagnosticError({
      code: DiagnosticCodes.MIX_ERR_CSS_FORBIDDEN_CHARSET,
      message: scoped
        ? "'@charset' is forbidden in component <style> blocks; it belongs at the start of a global stylesheet."
        : "'@charset' must be the first statement of a global stylesheet.",
      severity: "error",
      span: toMixSpan(node.loc, options)
    });
  }
}

export interface GlobalCssHead {
  /** Preserved leading statements (`@charset`, `@layer a, b;`, font `@import`s). */
  readonly head: string;
  readonly rest: string;
}

function headError(
  code: string,
  message: string,
  source: string,
  offset: number,
  options?: CssCompileOptions
): never {
  const before = source.slice(0, offset);
  const line = before.split("\n").length;
  const column = offset - before.lastIndexOf("\n");
  throw new MixDiagnosticError({
    code: code as never,
    message,
    severity: "error",
    span: toMixSpan(
      { start: { line, column, offset }, end: { line, column: column + 7, offset: offset + 7 } },
      options
    )
  });
}

/**
 * Extracts the valid head of a global stylesheet: an optional leading
 * `@charset`, empty `@layer` statements, and external `@import`s (fonts).
 * Local `@import`s are an explicit error — the merged bundle cannot honour
 * their relative URL, so they must enter through the module graph instead.
 */
export function extractGlobalCssHead(cssSource: string, options?: CssCompileOptions): GlobalCssHead {
  const head: string[] = [];
  let pos = cssSource.startsWith("\uFEFF") ? 1 : 0;
  let seenImportOrLayer = false;

  for (;;) {
    const rest = cssSource.slice(pos);
    const whitespace = /^\s+/.exec(rest);
    if (whitespace) { pos += whitespace[0].length; continue; }

    const charset = /^@charset\s+("[^"]*"|'[^']*')\s*;/i.exec(rest);
    if (charset) {
      if (head.length > 0 || seenImportOrLayer) {
        headError(
          DiagnosticCodes.MIX_ERR_CSS_FORBIDDEN_CHARSET,
          "'@charset' must be the first statement of a global stylesheet.",
          cssSource, pos, options
        );
      }
      head.push(`@charset ${charset[1]};`);
      pos += charset[0].length;
      continue;
    }
    if (/^@charset\b/i.test(rest)) {
      headError(
        DiagnosticCodes.MIX_ERR_CSS_FORBIDDEN_CHARSET,
        "Malformed '@charset' in global stylesheet: expected '@charset \"UTF-8\";' as the first statement.",
        cssSource, pos, options
      );
    }

    const layer = /^@layer\s+[A-Za-z_-][A-Za-z0-9_.-]*(?:\s*,\s*[A-Za-z_-][A-Za-z0-9_.-]*)*\s*;/i.exec(rest);
    if (layer) {
      head.push(layer[0].trim());
      seenImportOrLayer = true;
      pos += layer[0].length;
      continue;
    }

    if (/^@import\b/i.test(rest)) {
      const statement = parseImportStatement(cssSource, pos);
      if (!statement) {
        headError(
          DiagnosticCodes.MIX_ERR_CSS_FORBIDDEN_IMPORT,
          "Malformed '@import' in global stylesheet.",
          cssSource, pos, options
        );
      }
      for (const entry of statement!.specifiers) {
        const url = entry.specifier;
        if (!/^(?:https?:)?\/\//i.test(url)) {
          headError(
            DiagnosticCodes.MIX_ERR_CSS_FORBIDDEN_IMPORT,
            `Local '@import "${url}"' in a global stylesheet cannot be honoured in the merged bundle; import it from a script or inline it via .scss/.less. External https:// imports are supported.`,
            cssSource, pos, options
          );
        }
      }
      head.push(statement!.raw.trim());
      seenImportOrLayer = true;
      pos += statement!.length;
      continue;
    }
    break;
  }

  return { head: head.join("\n"), rest: cssSource.slice(pos) };
}

export function validateCssUrlNode(node: CssPlainNode, options?: CssCompileOptions): void {
  const rawVal =
    typeof node.value === "string"
      ? node.value
      : typeof (node.value as { value?: unknown } | null)?.value === "string"
        ? ((node.value as { value: string }).value)
        : "";
  if (!isSafeStaticCssUrl(rawVal)) {
    throw new MixDiagnosticError({
      code: DiagnosticCodes.MIX_SEC_UNSAFE_URL,
      message: `Unsafe URL protocol in static CSS url('${rawVal}') (R-CSS-05).`,
      severity: "error",
      span: toMixSpan(node.loc, options)
    });
  }
}
