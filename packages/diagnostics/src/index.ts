/**
 * @dotmix/diagnostics — Common zero-dependency diagnostic error classes, codes, and spans.
 *
 * Message/hint metadata and the CLI formatter live in @dotmix/cli (their only
 * consumer) since 0.6.0; this core stays light for every toolchain package.
 */

import type { DiagnosticCode, DiagnosticSeverity } from "./codes.js";

export {
  DiagnosticCodes,
  type DiagnosticCode,
  type DiagnosticSeverity
} from "./codes.js";

export interface SourceLocation {
  readonly line: number;
  readonly column: number;
  readonly offset: number;
}

export interface SourceSpan {
  readonly start: SourceLocation;
  readonly end: SourceLocation;
  readonly file?: string;
}

export interface Diagnostic {
  readonly code: DiagnosticCode | string;
  readonly message: string;
  readonly severity: DiagnosticSeverity;
  readonly span: SourceSpan;
  readonly notes?: readonly string[];
}

export class MixError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(`[${code}] ${message}`);
    this.name = "MixError";
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export class MixDiagnosticError extends MixError {
  readonly diagnostic: Diagnostic;

  constructor(diagnostic: Diagnostic) {
    super(diagnostic.code, diagnostic.message);
    this.name = "MixDiagnosticError";
    this.diagnostic = diagnostic;
  }
}

export function formatDiagnosticCodeFrame(source: string, span: SourceSpan, contextLines: number = 3): string {
  const line = span.start.line;
  const col = span.start.column;
  const lines = source.split(/\r?\n/);
  const startLine = Math.max(1, line - contextLines);
  const endLine = Math.min(lines.length, line + contextLines);
  const gutterWidth = String(endLine).length;
  const width =
    span.end.line === span.start.line
      ? Math.max(1, span.end.column - span.start.column)
      : 1;
  const out: string[] = [];
  for (let ln = startLine; ln <= endLine; ln++) {
    const numStr = String(ln).padStart(gutterWidth, " ");
    const marker = ln === line ? ">" : " ";
    out.push(`${marker} ${numStr} | ${lines[ln - 1] ?? ""}`);
    if (ln === line) {
      const pad = " ".repeat(gutterWidth);
      const caret = " ".repeat(Math.max(0, col - 1)) + "^".repeat(width);
      out.push(`  ${pad} | ${caret}`);
    }
  }
  return out.join("\n");
}

