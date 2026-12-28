/**
 * @dotmix/cli — `mix lint` Command
 * Static analysis, unused import detection, slot consistency, and deprecated syntax audit.
 * Automated migration of legacy control-flow syntax with --fix.
 */

import fs from "node:fs";
import path from "node:path";
import type { SourceSpan } from "@dotmix/diagnostics";
import type { ParsedCliArgs } from "../args.js";
import { colors, banner } from "../terminal.js";
import { scanInputDirectory } from "../scanner.js";
import {
  isValidTemplateStyle,
  lintTemplateStyle,
  type TemplateStyle
} from "../directives/lint-template-style.js";

export type { TemplateStyle };
export { isValidTemplateStyle, lintTemplateStyle };

export interface LintIssue {
  readonly file: string;
  readonly line: number;
  readonly col: number;
  readonly severity: "error" | "warning";
  readonly rule: string;
  readonly message: string;
  readonly fixable: boolean;
  readonly span?: SourceSpan | undefined;
}

export interface LintResult {
  readonly success: boolean;
  readonly issues: readonly LintIssue[];
  readonly fixedCount: number;
}

export function lintSource(
  source: string,
  filename: string,
  templateStyle: TemplateStyle = "hybrid"
): LintIssue[] {
  const issues: LintIssue[] = [];
  const lines = source.split("\n");

  // 1. Check for deprecated control flow: {#if}, {:else}, {/if}, {#each}, {/each}
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;

    if (/\{#(if|each)\b/.test(line)) {
      const match = line.match(/\{#(if|each)\b/)!;
      issues.push({
        file: filename,
        line: i + 1,
        col: (match.index ?? 0) + 1,
        severity: "warning",
        rule: "deprecated-control-flow",
        message: `Deprecated '{#${match[1]}}' syntax. Use canonical '{${match[1]}}' instead.`,
        fixable: true,
      });
    }

    if (/\{:(else|elseif)\b/.test(line)) {
      const match = line.match(/\{:(else|elseif)\b/)!;
      issues.push({
        file: filename,
        line: i + 1,
        col: (match.index ?? 0) + 1,
        severity: "warning",
        rule: "deprecated-control-flow",
        message: `Deprecated '{:${match[1]}}' syntax. Use canonical '{${match[1]}}' instead.`,
        fixable: true,
      });
    }

    if (/\{\/(if|each)\}/.test(line)) {
      const match = line.match(/\{\/(if|each)\}/)!;
      const canonical = match[1] === "if" ? "endif" : "endeach";
      issues.push({
        file: filename,
        line: i + 1,
        col: (match.index ?? 0) + 1,
        severity: "warning",
        rule: "deprecated-control-flow",
        message: `Deprecated '{/${match[1]}}' syntax. Use canonical '{${canonical}}' instead.`,
        fixable: true,
      });
    }

    // 2. Check for invalid JSX-style inline conditionals: {cond && <el ...>}
    if (/\{[^{}]*&&\s*<[a-zA-Z$]/.test(line)) {
      const match = line.match(/\{[^{}]*&&\s*<[a-zA-Z$]/)!;
      issues.push({
        file: filename,
        line: i + 1,
        col: (match.index ?? 0) + 1,
        severity: "error",
        rule: "no-jsx-conditional",
        message: "JSX-style '{condition && <Element/>}' is prohibited in dotMix templates. Use '{if condition} ... {endif}' instead.",
        fixable: false,
      });
    }
  }

  // 3. Check for unused component imports
  const importRegex = /import\s+([A-Z][a-zA-Z0-9]*)\s+from\s+["'][^"']+\.(?:mix|tix)["']/g;
  let importMatch: RegExpExecArray | null;
  while ((importMatch = importRegex.exec(source)) !== null) {
    const compName = importMatch[1]!;
    // Search if compName is referenced in template as <CompName or in script
    const afterImport = source.slice(importMatch.index + importMatch[0].length);
    const tagRegex = new RegExp(`(?:<${compName}\\b|\\b${compName}\\b)`);
    if (!tagRegex.test(afterImport)) {
      // Find line number
      const before = source.slice(0, importMatch.index);
      const lineNum = before.split("\n").length;
      issues.push({
        file: filename,
        line: lineNum,
        col: 1,
        severity: "warning",
        rule: "unused-component-import",
        message: `Imported component '${compName}' is never used in template or script.`,
        fixable: false,
      });
    }
  }

  if (templateStyle !== "hybrid") {
    issues.push(...lintTemplateStyle(source, filename, templateStyle));
  }

  return issues;
}

/**
 * Rewrites one legacy `{#each list as item[, idx] [(key)]}` header to the
 * canonical form, preserving the explicit key expression (dropping it would
 * silently switch the block from explicit-key to implicit-key semantics).
 * Returns null when the header is not a recognisable legacy each header.
 */
function rewriteLegacyEachHeader(header: string): string | null {
  // Find the last top-level ` as ` (the collection may contain casts such
  // as `(items() as Item[])`, whose `as` is nested inside parentheses).
  let asIndex = -1;
  let asLength = 0;
  let depth = 0;
  let quote = "";
  for (let i = 0; i < header.length; i++) {
    const ch = header[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (depth === 0 && /\s/.test(ch)) {
      const match = /^\s+as\s+/.exec(header.slice(i));
      if (match) {
        asIndex = i;
        asLength = match[0].length;
        i += match[0].length - 1;
      }
    }
  }
  if (asIndex < 0) return null;

  const list = header.slice(0, asIndex).trim();
  const binding = header.slice(asIndex + asLength).trim();
  const bindingMatch =
    /^([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*,\s*([A-Za-z_$][A-Za-z0-9_$]*))?\s*(?:\(([\s\S]*)\))?$/.exec(binding);
  if (!list || !bindingMatch) return null;

  const item = bindingMatch[1]!;
  const idx = bindingMatch[2];
  const key = bindingMatch[3]?.trim();
  if (bindingMatch[3] !== undefined && !key) return null; // empty `()` key: leave untouched

  if (key) {
    // Canonical explicit-key form; without an index binding the
    // `{each list as item (key)}` form keeps indexIdentifier null.
    return idx
      ? `{each (${item}, ${idx}, ${key}) in ${list}}`
      : `{each ${list} as ${item} (${key})}`;
  }
  return idx ? `{each (${item}, ${idx}) in ${list}}` : `{each ${item} in ${list}}`;
}

/** Rewrites every legacy `{#each ...}` header in `source`, balancing nested delimiters. */
function fixLegacyEach(source: string): { fixedText: string; fixedCount: number } {
  let fixedText = "";
  let fixedCount = 0;
  let cursor = 0;
  for (;;) {
    const start = source.indexOf("{#each", cursor);
    if (start < 0) break;
    const headerStart = start + "{#each".length;
    if (!/\s/.test(source[headerStart] ?? "")) {
      fixedText += source.slice(cursor, headerStart);
      cursor = headerStart;
      continue;
    }
    // Scan to the header's closing `}`, ignoring delimiters inside
    // nested (), [], {} and string literals (keys like `(row.key())`).
    let depth = 0;
    let quote = "";
    let end = -1;
    for (let i = headerStart; i < source.length; i++) {
      const ch = source[i]!;
      if (quote) {
        if (ch === "\\") i++;
        else if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]") depth--;
      else if (ch === "}") {
        if (depth === 0) {
          end = i;
          break;
        }
        depth--;
      }
    }
    if (end < 0) break;
    const rewritten = rewriteLegacyEachHeader(source.slice(headerStart, end).trim());
    if (!rewritten) {
      fixedText += source.slice(cursor, end + 1);
    } else {
      fixedText += source.slice(cursor, start) + rewritten;
      fixedCount++;
    }
    cursor = end + 1;
  }
  fixedText += source.slice(cursor);
  return { fixedText, fixedCount };
}

export function fixSource(source: string): { fixedText: string; fixedCount: number } {
  let fixedText = source;
  let fixedCount = 0;

  // {#if expr} -> {if expr}
  fixedText = fixedText.replace(/\{#if\s+([^}]+)\}/g, (_, expr) => {
    fixedCount++;
    return `{if ${expr}}`;
  });

  // {:elseif expr} -> {elseif expr}
  fixedText = fixedText.replace(/\{:elseif\s+([^}]+)\}/g, (_, expr) => {
    fixedCount++;
    return `{elseif ${expr}}`;
  });

  // {:else} -> {else}
  fixedText = fixedText.replace(/\{:else\}/g, () => {
    fixedCount++;
    return `{else}`;
  });

  // {/if} -> {endif}
  fixedText = fixedText.replace(/\{\/if\}/g, () => {
    fixedCount++;
    return `{endif}`;
  });

  // {#each items as item, idx (item.id)} -> {each (item, idx, item.id) in items}
  // {#each items as item (item.id)} -> {each items as item (item.id)}
  // (explicit key preserved; see rewriteLegacyEachHeader)
  const eachFix = fixLegacyEach(fixedText);
  fixedText = eachFix.fixedText;
  fixedCount += eachFix.fixedCount;

  // {/each} -> {endeach}
  fixedText = fixedText.replace(/\{\/each\}/g, () => {
    fixedCount++;
    return `{endeach}`;
  });

  return { fixedText, fixedCount };
}

export function runLint(
  targetDir: string,
  shouldFix: boolean,
  templateStyle: TemplateStyle = "hybrid"
): LintResult {
  const { mixFiles } = scanInputDirectory(targetDir);
  const allIssues: LintIssue[] = [];
  let totalFixed = 0;

  for (const file of mixFiles) {
    const raw = fs.readFileSync(file, "utf-8");
    if (shouldFix) {
      const { fixedText, fixedCount } = fixSource(raw);
      if (fixedCount > 0) {
        fs.writeFileSync(file, fixedText, "utf-8");
        totalFixed += fixedCount;
      }
    }

    const currentSource = shouldFix ? fs.readFileSync(file, "utf-8") : raw;
    const issues = lintSource(currentSource, file, templateStyle);
    allIssues.push(...issues);
  }

  const hasErrors = allIssues.some((i) => i.severity === "error");
  return {
    success: !hasErrors,
    issues: allIssues,
    fixedCount: totalFixed,
  };
}

export async function lintCommand(parsed: ParsedCliArgs): Promise<number> {
  const targetDir = path.resolve(parsed.positional[0] || "src");
  const shouldFix = parsed.values.fix ?? false;
  const rawStyle = parsed.values.templateStyle ?? "hybrid";

  if (!isValidTemplateStyle(rawStyle)) {
    console.error(colors.red(`[ERROR] Invalid '--template-style' value '${rawStyle}'. Expected 'blocks', 'components', or 'hybrid'.`));
    return 2;
  }

  if (!fs.existsSync(targetDir)) {
    console.error(colors.red(`[ERROR] Directory '${targetDir}' not found.`));
    return 1;
  }

  const result = runLint(targetDir, shouldFix, rawStyle);

  if (parsed.values.json) {
    console.log(JSON.stringify(result, null, 2));
    return result.success ? 0 : 1;
  }

  if (!parsed.values.silent) {
    console.log(banner("Linter & Static Analysis", `Scanning files in ${colors.cyan(path.relative(process.cwd(), targetDir) || ".")}`));

    if (result.fixedCount > 0) {
      console.log(`  ${colors.green("✓")} Automatically fixed ${colors.bold(String(result.fixedCount))} syntax issue(s).\n`);
    }

    if (result.issues.length === 0) {
      console.log(`  ${colors.green("✓")} 0 lint errors, 0 warnings. Code is clean and canonical.\n`);
      return 0;
    }

    for (const issue of result.issues) {
      const relFile = path.relative(process.cwd(), issue.file);
      const loc = colors.dim(`${relFile}:${issue.line}:${issue.col}`);
      const badge =
        issue.severity === "error"
          ? colors.red("error")
          : colors.yellow("warning");
      const rule = colors.dim(`[${issue.rule}]`);
      console.log(`  ${badge}  ${loc}  ${issue.message} ${rule}`);
    }

    const errorCount = result.issues.filter((i) => i.severity === "error").length;
    const warnCount = result.issues.filter((i) => i.severity === "warning").length;
    console.log(`\n  Found ${colors.bold(String(errorCount))} error(s) and ${colors.bold(String(warnCount))} warning(s).\n`);
  }

  return result.success ? 0 : 1;
}
