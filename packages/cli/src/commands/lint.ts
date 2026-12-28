/**
 * @dotmix/cli — `mix lint`: static analysis, unused imports, deprecated
 * syntax audit, and automated legacy control-flow migration with --fix.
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

export { isValidTemplateStyle, lintTemplateStyle, type TemplateStyle };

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

// --- Legacy control-flow scanner/codemod (lexically aware) ---
// Legacy tokens inside strings, comments, <script>/<style>, HTML comments,
// tag attribute values, and template expressions are never rewritten.
// Regex literals in headers (e.g. a collection filter `/}/`) do not
// terminate the header scan, so later blocks are still processed.
type Kind = "if" | "each" | "else" | "elseif" | "endif" | "endeach";
interface Finding {
  readonly start: number;
  readonly end: number;
  readonly kind: Kind;
  readonly fix: string | null;
}

// After these tokens a `/` starts a regex literal, not division. Template
// header keywords included: `{#each /}/.test(x) as ...}`.
const REGEX_AFTER = "(,=:[!&|?{};+-*%<>^~";
const REGEX_AFTER_WORD =
  " return typeof instanceof in of new delete void case do else yield await each if elseif ";

/** Skips a quoted string, template literal, or regex literal at `start`. */
function skipDelimited(src: string, start: number): number {
  const quote = src[start]!;
  let i = start + 1;
  let inClass = false;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === "\\") i += 2;
    else if (quote === "`" && ch === "$" && src[i + 1] === "{") {
      const end = scanRegion(src, i + 1, false)[0];
      if (end < 0) return src.length;
      i = end;
    } else if (ch === "\n" && quote !== "`") return i;
    else if (quote === "/" && ch === "[") { inClass = true; i++; }
    else if (quote === "/" && ch === "]") { inClass = false; i++; }
    else if (ch === quote && !inClass) {
      i++;
      if (quote === "/") while (i < src.length && /[a-z]/i.test(src[i]!)) i++;
      return i;
    } else i++;
  }
  return src.length;
}

/** Index past a string/comment/regex literal at `i`, or -1 if none starts there. */
function skipLiteral(
  src: string,
  i: number,
  prev: string
): readonly [number, string] | null {
  const ch = src[i]!;
  if (ch === '"' || ch === "'" || ch === "`") return [skipDelimited(src, i), ch];
  if (ch !== "/") return null;
  if (src[i + 1] === "/") {
    const nl = src.indexOf("\n", i);
    return [nl < 0 ? src.length : nl, prev];
  }
  if (src[i + 1] === "*") {
    const close = src.indexOf("*/", i + 2);
    return [close < 0 ? src.length : close + 2, prev];
  }
  if (prev === "" || REGEX_AFTER.includes(prev) || REGEX_AFTER_WORD.includes(` ${prev} `)) {
    return [skipDelimited(src, i), "/"];
  }
  return null;
}

/**
 * Scans an expression region ignoring delimiters in strings/comments/regex.
 * collectAs=false: `start` is `{`; returns index past matching `}` or -1.
 * collectAs=true: scans a whole each-header, collecting top-level `as`.
 */
function scanRegion(
  src: string,
  start: number,
  collectAs: boolean
): readonly [number, Array<{ start: number; end: number }>] {
  const asPositions: Array<{ start: number; end: number }> = [];
  let depth = 0;
  let prev = "";
  let i = start;
  // Template sigils ({#each, {:else, {/if}) are not expression tokens:
  // the `/` in `{/if}` must not be read as a regex start.
  if (!collectAs && "#:/".includes(src[start + 1] ?? "")) {
    depth = 1;
    i = start + 2;
  }
  while (i < src.length) {
    const ch = src[i]!;
    const literal = skipLiteral(src, i, prev);
    if (literal) {
      [i, prev] = literal;
      continue;
    }
    if ("([{".includes(ch)) {
      if (collectAs || ch === "{") depth++;
    } else if (")]}".includes(ch)) {
      if (collectAs || ch === "}") {
        depth--;
        if (!collectAs && depth === 0) return [i + 1, asPositions];
      }
    } else if (/[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j]!)) j++;
      const word = src.slice(i, j);
      if (collectAs && depth === 0 && word === "as") asPositions.push({ start: i, end: j });
      prev = word;
      i = j;
      continue;
    }
    if (!/\s/.test(ch)) prev = ch;
    i++;
  }
  return [collectAs ? src.length : -1, asPositions];
}

/**
 * Rewrites `{#each list as item[, idx] [(key)]}` to canonical form,
 * preserving the explicit key. A cast collection (`items as Item[]`) is
 * parenthesised so the canonical `in` form round-trips through the parser
 * (unparenthesised, the parser takes the cast `as` as binding separator).
 * Null when the header is not recognisable.
 */
function rewriteEach(header: string): string | null {
  const asPositions = scanRegion(header, 0, true)[1];
  const lastAs = asPositions[asPositions.length - 1];
  if (!lastAs) return null;
  const list = header.slice(0, lastAs.start).trim();
  const binding = header.slice(lastAs.end).trim();
  const m = /^([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*,\s*([A-Za-z_$][A-Za-z0-9_$]*))?\s*(?:\(([\s\S]*)\))?$/.exec(binding);
  if (!list || !m) return null;
  const item = m[1]!;
  const idx = m[2];
  const key = m[3]?.trim();
  if (m[3] !== undefined && !key) return null;
  const listExpr = scanRegion(list, 0, true)[1].length > 0 ? `(${list})` : list;
  if (key) {
    return idx
      ? `{each (${item}, ${idx}, ${key}) in ${listExpr}}`
      : `{each ${listExpr} as ${item} (${key})}`;
  }
  return idx ? `{each (${item}, ${idx}) in ${listExpr}}` : `{each ${item} in ${listExpr}}`;
}

function replacementFor(kind: Kind, inner: string): string | null {
  const trimmed = inner.trim();
  if (kind === "each") return rewriteEach(trimmed);
  if (kind === "if" || kind === "elseif") return trimmed ? `{${kind} ${trimmed}}` : null;
  return trimmed === "" ? `{${kind}}` : null;
}

function matchLegacy(
  src: string,
  start: number
): { kind: Kind; inner: number } | null {
  const m = /^\{(?:#(?:each|if)|:(?:elseif|else)|\/(?:each|if))(?![A-Za-z0-9_$])/.exec(
    src.slice(start, start + 10)
  );
  if (!m) return null;
  const token = m[0].slice(2) as Kind;
  const kind: Kind =
    m[0][1] === "/" ? (token === "if" ? "endif" : "endeach") : token;
  const inner = start + m[0].length;
  if (kind === "else") {
    const elseIf = /^\s+if(?![A-Za-z0-9_$])/.exec(src.slice(inner));
    if (elseIf) return { kind: "elseif", inner: inner + elseIf[0].length };
  }
  return { kind, inner };
}

/** Skips a `<...>` tag, respecting attribute quotes and `{expr}` values. */
function skipTag(src: string, start: number): number {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '"' || ch === "'") {
      const close = src.indexOf(ch, i + 1);
      i = close < 0 ? src.length : close + 1;
    } else if (ch === "{") {
      const end = scanRegion(src, i, false)[0];
      if (end < 0) return src.length;
      i = end;
    } else if (ch === ">") return i + 1;
    else i++;
  }
  return src.length;
}

/** Finds every legacy control-flow token outside protected regions. */
function scanLegacy(src: string): Finding[] {
  const out: Finding[] = [];
  let i = 0;
  while (i < src.length) {
    if (src.startsWith("<!--", i)) {
      const close = src.indexOf("-->", i + 4);
      i = close < 0 ? src.length : close + 3;
      continue;
    }
    const ch = src[i]!;
    if (ch === "<") {
      const rawText = /^<(script|style)(?=[\s>])/i.exec(src.slice(i, i + 10));
      if (rawText) {
        const openEnd = skipTag(src, i);
        const closeMatch = new RegExp(`</${rawText[1]}\\s*>`, "i").exec(src.slice(openEnd));
        i = closeMatch ? openEnd + closeMatch.index + closeMatch[0].length : src.length;
      } else if (/[A-Za-z/!]/.test(src[i + 1] ?? "")) {
        i = skipTag(src, i);
      } else i++;
      continue;
    }
    if (ch === "{") {
      const tok = matchLegacy(src, i);
      const end = scanRegion(src, i, false)[0];
      if (end < 0) {
        if (tok) out.push({ start: i, end: src.length, kind: tok.kind, fix: null });
        break;
      }
      if (tok) {
        out.push({
          start: i,
          end,
          kind: tok.kind,
          fix: replacementFor(tok.kind, src.slice(tok.inner, end - 1)),
        });
      }
      i = end; // non-legacy expressions skipped whole (strings protected)
      continue;
    }
    i++;
  }
  return out;
}

function fixLegacy(src: string): {
  fixedText: string;
  fixedCount: number;
  unfixableCount: number;
} {
  let fixedText = "";
  let cursor = 0;
  let fixedCount = 0;
  let unfixableCount = 0;
  for (const f of scanLegacy(src)) {
    if (f.fix === null) {
      unfixableCount++;
      continue;
    }
    fixedText += src.slice(cursor, f.start) + f.fix;
    cursor = f.end;
    fixedCount++;
  }
  return { fixedText: fixedText + src.slice(cursor), fixedCount, unfixableCount };
}

export function lintSource(
  source: string,
  filename: string,
  templateStyle: TemplateStyle = "hybrid"
): LintIssue[] {
  const issues: LintIssue[] = [];
  const lines = source.split("\n");

  // 1. Check for deprecated control flow: {#if}, {:else}, {/if}, {#each}, {/each}
  // Lexically aware scan: tokens in strings/comments/<script> are ignored,
  // and `fixable` is only true when --fix can actually rewrite the header.
  for (const f of scanLegacy(source)) {
    const before = source.slice(0, f.start);
    const kind = f.kind;
    const token =
      kind === "endif" ? "{/if}"
      : kind === "endeach" ? "{/each}"
      : kind === "else" || kind === "elseif" ? `{:${kind}}`
      : `{#${kind}}`;
    issues.push({
      file: filename,
      line: before.split("\n").length,
      col: f.start - before.lastIndexOf("\n"),
      severity: "warning",
      rule: "deprecated-control-flow",
      message:
        f.fix === null
          ? `Deprecated '${token}' syntax; rewrite manually as '{${kind}}'.`
          : `Deprecated '${token}' syntax. Use '{${kind}}'.`,
      fixable: f.fix !== null,
    });
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;

    // 2. Check for invalid JSX-style inline conditionals: {cond && <el ...>}
    if (/\{[^{}]*&&\s*<[a-zA-Z$]/.test(line)) {
      const match = line.match(/\{[^{}]*&&\s*<[a-zA-Z$]/)!;
      issues.push({
        file: filename,
        line: i + 1,
        col: (match.index ?? 0) + 1,
        severity: "error",
        rule: "no-jsx-conditional",
        message: "JSX-style '{cond && <El/>}' is prohibited. Use '{if cond} ... {endif}'.",
        fixable: false,
      });
    }
  }

  // 3. Check for unused component imports
  const importRegex = /import\s+([A-Z][a-zA-Z0-9]*)\s+from\s+["'][^"']+\.(?:mix|tix)["']/g;
  for (let m: RegExpExecArray | null; (m = importRegex.exec(source)) !== null;) {
    const name = m[1]!;
    if (!new RegExp(`\\b${name}\\b`).test(source.slice(m.index + m[0].length))) {
      issues.push({
        file: filename,
        line: source.slice(0, m.index).split("\n").length,
        col: 1,
        severity: "warning",
        rule: "unused-component-import",
        message: `Imported component '${name}' is never used.`,
        fixable: false,
      });
    }
  }

  if (templateStyle !== "hybrid") {
    issues.push(...lintTemplateStyle(source, filename, templateStyle));
  }

  return issues;
}

export const fixSource = fixLegacy;

/** Atomic in-place write: temp file in the same directory + rename.
 *  Symlinks are preserved by writing through to their target. */
function writeFileAtomic(file: string, content: string): void {
  const target = fs.realpathSync(file);
  const dir = path.dirname(target);
  const tmp = path.join(dir, `.${path.basename(target)}.mix-tmp-${process.pid}-${Math.random().toString(36).slice(2, 10)}`);
  fs.writeFileSync(tmp, content, { encoding: "utf-8", mode: fs.statSync(target).mode });
  try {
    fs.renameSync(tmp, target);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* temp already gone */ }
    throw err;
  }
}

export function runLint(
  targetDir: string,
  shouldFix: boolean,
  templateStyle: TemplateStyle = "hybrid"
): LintResult {
  if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
    throw new Error(`Lint target '${targetDir}' is not a directory.`);
  }
  const issues: LintIssue[] = [];
  let fixedCount = 0;
  for (const file of scanInputDirectory(targetDir).mixFiles) {
    let source = fs.readFileSync(file, "utf-8");
    if (shouldFix) {
      const fixed = fixSource(source);
      if (fixed.fixedCount > 0) {
        writeFileAtomic(file, fixed.fixedText);
        fixedCount += fixed.fixedCount;
        source = fixed.fixedText;
      }
    }
    issues.push(...lintSource(source, file, templateStyle));
  }
  // After --fix, remaining deprecated syntax is unfixable: fail honestly
  // instead of a fake-green exit 0.
  const success =
    !issues.some((i) => i.severity === "error") &&
    !(shouldFix && issues.some((i) => i.rule === "deprecated-control-flow"));
  return { success, issues, fixedCount };
}

export async function lintCommand(parsed: ParsedCliArgs): Promise<number> {
  const targetDir = path.resolve(parsed.positional[0] || "src");
  const shouldFix = parsed.values.fix ?? false;
  const rawStyle = parsed.values.templateStyle ?? "hybrid";

  if (!isValidTemplateStyle(rawStyle)) {
    console.error(colors.red(`[ERROR] Invalid --template-style '${rawStyle}' (blocks|components|hybrid).`));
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
    console.log(banner("Lint", `Scanning ${colors.cyan(path.relative(process.cwd(), targetDir) || ".")}`));

    if (result.fixedCount > 0) {
      console.log(`  ${colors.green("✓")} Automatically fixed ${colors.bold(String(result.fixedCount))} issue(s).\n`);
    }

    if (result.issues.length === 0) {
      console.log(`  ${colors.green("✓")} 0 lint errors, 0 warnings.\n`);
      return 0;
    }

    for (const issue of result.issues) {
      const loc = colors.dim(
        `${path.relative(process.cwd(), issue.file)}:${issue.line}:${issue.col}`
      );
      const badge = issue.severity === "error" ? colors.red("error") : colors.yellow("warning");
      console.log(`  ${badge}  ${loc}  ${issue.message} ${colors.dim(`[${issue.rule}]`)}`);
    }
    const count = (sev: string): number =>
      result.issues.filter((i) => i.severity === sev).length;
    const errorCount = count("error");
    const warnCount = count("warning");
    console.log(`\n  Found ${colors.bold(String(errorCount))} error(s) and ${colors.bold(String(warnCount))} warning(s).\n`);
  }

  return result.success ? 0 : 1;
}
