/**
 * @dotmix/cli/format-diagnostic — Terminal rendering of a diagnostic.
 *
 * Moved from @dotmix/diagnostics in 0.6.0 with the message/hint metadata:
 * the CLI is the only consumer, so the diagnostics core stays light.
 */

import { formatDiagnosticCodeFrame, type Diagnostic } from "@dotmix/diagnostics";
import { getDiagnosticMetadata } from "./diagnostics-metadata.js";

export function formatCliDiagnostic(
  diagnostic: Diagnostic,
  source?: string,
  componentStack?: readonly string[]
): string {
  const prefix =
    diagnostic.severity === "error"
      ? "ERROR"
      : diagnostic.severity === "warning"
        ? "WARN"
        : "INFO";
  const file = diagnostic.span.file || "<anonymous>";
  const loc = `${file}:${diagnostic.span.start.line}:${diagnostic.span.start.column}`;
  const parts: string[] = [
    `[${prefix}] ${diagnostic.code} at ${loc}: ${diagnostic.message}`
  ];

  if (source && diagnostic.span.start.line >= 1) {
    parts.push(formatDiagnosticCodeFrame(source, diagnostic.span));
  }

  if (componentStack && componentStack.length > 0) {
    parts.push(`  Component stack:\n${componentStack.map((frame) => `    in ${frame}`).join("\n")}`);
  }

  const hint = getDiagnosticMetadata(diagnostic.code)?.hint;
  if (hint && !(diagnostic.notes ?? []).includes(hint)) {
    parts.push(`  Hint: ${hint}`);
  }
  if (diagnostic.notes && diagnostic.notes.length > 0) {
    for (const note of diagnostic.notes) {
      parts.push(`  Hint: ${note}`);
    }
  }

  parts.push(`  Docs: https://dotmix.dev/docs/errors#${diagnostic.code}`);
  return parts.join("\n");
}
