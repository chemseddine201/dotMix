/**
 * @dotmix/language-server/indexer — Document offset/position/span converters, URI normalization, and workspace file reader.
 */

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import type { SourceSpan } from "@dotmix/ast";
import type { Diagnostic } from "@dotmix/diagnostics";
import type { Position, Range } from "./types.js";

export function offsetToPosition(text: string, offset: number): Position {
  let line = 0;
  let character = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === "\n") {
      line++;
      character = 0;
    } else {
      character++;
    }
  }
  return { line, character };
}

export function positionToOffset(text: string, position: Position): number {
  let line = 0;
  let character = 0;
  for (let i = 0; i < text.length; i++) {
    if (line === position.line && character === position.character) {
      return i;
    }
    if (text[i] === "\n") {
      line++;
      character = 0;
    } else {
      character++;
    }
  }
  return text.length;
}

function validPosition(pos: unknown): { line: number; column: number } | null {
  if (!pos || typeof pos !== "object") return null;
  const { line, column } = pos as { line?: unknown; column?: unknown };
  if (typeof line !== "number" || !Number.isFinite(line) || line < 1) return null;
  if (typeof column !== "number" || !Number.isFinite(column) || column < 1) return null;
  return { line: Math.floor(line), column: Math.floor(column) };
}

/** True when `span` has usable start/end positions; malformed spans must
 *  never crash diagnostics (they fall back instead). */
export function isValidSpan(span: unknown): span is SourceSpan {
  if (!span || typeof span !== "object") return false;
  const candidate = span as { start?: unknown; end?: unknown };
  return validPosition(candidate.start) !== null && validPosition(candidate.end) !== null;
}

const FALLBACK_RANGE: Range = {
  start: { line: 0, character: 0 },
  end: { line: 0, character: 1 },
};

export function spanToRange(span: SourceSpan): Range {
  if (!isValidSpan(span)) return FALLBACK_RANGE;
  const start = validPosition(span.start)!;
  const end = validPosition(span.end)!;
  const range: Range = {
    start: { line: start.line - 1, character: start.column - 1 },
    end: { line: end.line - 1, character: end.column - 1 },
  };
  if (
    range.end.line < range.start.line ||
    (range.end.line === range.start.line && range.end.character < range.start.character)
  ) {
    range.end = { line: range.start.line, character: range.start.character + 1 };
  }
  return range;
}

/**
 * Extracts a diagnostic from a thrown error. A partial nested diagnostic
 * (missing/malformed span) falls back to the outer error's span; a
 * malformed span never propagates as a throw.
 */
export function diagnosticFromUnknownError(err: unknown): Diagnostic | null {
  if (!err || typeof err !== "object") return null;
  const outer = err as {
    diagnostic?: Partial<Diagnostic> | null;
    span?: unknown;
    code?: unknown;
    message?: unknown;
    severity?: unknown;
  };
  const nested =
    outer.diagnostic && typeof outer.diagnostic === "object" ? outer.diagnostic : null;
  const diag: Partial<Diagnostic> | null =
    nested ?? (outer.span !== undefined || outer.message !== undefined ? (outer as Partial<Diagnostic>) : null);
  if (!diag) return null;
  const span = isValidSpan(diag.span)
    ? diag.span
    : isValidSpan(outer.span)
      ? (outer.span as SourceSpan)
      : {
          start: { line: 1, column: 1, offset: 0 },
          end: { line: 1, column: 2, offset: 1 },
        };
  const code =
    typeof diag.code === "string" && diag.code
      ? diag.code
      : typeof outer.code === "string" && outer.code
        ? outer.code
        : "MIX_COMPILE_ERROR";
  let message =
    typeof diag.message === "string" && diag.message
      ? diag.message
      : typeof outer.message === "string" && outer.message
        ? outer.message
        : String(err);
  const prefix = `[${code}] `;
  if (message.startsWith(prefix)) message = message.slice(prefix.length);
  const severity =
    diag.severity === "warning" || diag.severity === "info" ? diag.severity : "error";
  return { code, message, severity, span };
}

export function getWordAtOffset(
  text: string,
  offset: number
): { word: string; start: number; end: number } | null {
  if (offset < 0 || offset > text.length) return null;
  let start = offset;
  while (start > 0 && /[a-zA-Z0-9_$]/.test(text[start - 1]!)) {
    start--;
  }
  let end = offset;
  while (end < text.length && /[a-zA-Z0-9_$]/.test(text[end]!)) {
    end++;
  }
  if (start === end) return null;
  return {
    word: text.slice(start, end),
    start,
    end,
  };
}

export function normalizeUri(uri: string): string {
  return uri.replace(/\\/g, "/");
}

export function resolveRelativeUri(baseUri: string, relativePath: string): string {
  const normBase = baseUri.replace(/\\/g, "/");
  const normRel = relativePath.replace(/\\/g, "/");

  const lastSlash = normBase.lastIndexOf("/");
  const baseDir = lastSlash >= 0 ? normBase.slice(0, lastSlash + 1) : "";

  const combined = baseDir + normRel;
  const isFileUri = combined.startsWith("file:///");
  const isSlash = combined.startsWith("/");

  const clean = isFileUri
    ? combined.slice(8)
    : isSlash
    ? combined.slice(1)
    : combined;

  const segments = clean.split("/");
  const resolved: string[] = [];
  for (const seg of segments) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") {
      if (resolved.length > 0) resolved.pop();
    } else {
      resolved.push(seg);
    }
  }

  if (isFileUri) {
    return "file:///" + resolved.join("/");
  }
  if (isSlash) {
    return "/" + resolved.join("/");
  }
  return resolved.join("/");
}

export function readWorkspaceFileContent(
  workspaceFiles: ReadonlyMap<string, string>,
  uri: string
): string | null {
  const norm = normalizeUri(uri);
  if (workspaceFiles.has(norm)) {
    return workspaceFiles.get(norm)!;
  }
  const pathOnly = norm.replace(/^file:\/\/\/?/, "");
  if (workspaceFiles.has(pathOnly)) {
    return workspaceFiles.get(pathOnly)!;
  }
  try {
    const fsPath = norm.startsWith("file://") ? fileURLToPath(norm) : norm;
    if (fs.existsSync(fsPath)) {
      return fs.readFileSync(fsPath, "utf-8");
    }
  } catch {
    // Ignore if not a valid fs path
  }
  return null;
}
