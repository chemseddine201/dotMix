/**
 * @dotmix/compiler-css/import-resolver — Build-time `@import` / `@use` / `@forward`
 * partial resolution, comment stripping, and variable substitution helpers.
 *
 * Semantics follow each language instead of one silent approximation:
 * - SCSS `@import` re-inlines on every occurrence (cascade order preserved);
 *   `@use`/`@forward` load a module once, honour `as <namespace>` renaming
 *   and `with (...)` configuration of `!default` variables.
 * - Plain-CSS imports Sass/Less leave alone (external URLs, `url(...)`,
 *   Less `.css` / `(css)`) are preserved as passthrough `@import`s for the
 *   compile stage to accept (global) or reject explicitly (scoped).
 * - Less `(reference)` imports contribute variables/mixins only,
 *   `(multiple)` re-inlines, `(optional)` tolerates a missing file, and an
 *   unknown option is an error. `sass:math` is registered for evaluation;
 *   other `sass:` modules are an explicit unsupported error.
 * - A partial that cannot be resolved, and an import cycle, are errors:
 *   replacing either with "" would silently drop styles. An empty partial
 *   file is not missing and inlines as empty.
 */

import * as path from "node:path";
import { DiagnosticCodes, MixDiagnosticError, type SourceSpan } from "@dotmix/diagnostics";
import type { PreprocessorLang, PreprocessCssOptions } from "./preprocess.js";
import {
  mapOutsideStrings,
  parseImportStatement,
  parseUseTail,
  wrapImportCondition,
  type ImportSpecifier,
  type ImportStatement
} from "./import-statement.js";
import { parseBlockItems } from "./preprocessors/postcss.js";
import { tryReadPartial } from "./partial-lookup.js";

export { tryReadPartial } from "./partial-lookup.js";

export interface MixinDefinition {
  readonly params: ReadonlyArray<{ name: string; defaultValue: string }>;
  readonly body: string;
}

export function makeDefaultSpan(filename?: string): SourceSpan {
  return {
    start: { line: 1, column: 1, offset: 0 },
    end: { line: 1, column: 2, offset: 1 },
    ...(filename !== undefined ? { file: filename } : {})
  };
}

/** Span of `length` characters at `offset` in `source`, for preprocessor diagnostics. */
export function spanAt(source: string, offset: number, length: number, filename?: string): SourceSpan {
  const before = source.slice(0, offset);
  const line = before.split("\n").length;
  const column = offset - before.lastIndexOf("\n");
  return {
    start: { line, column, offset },
    end: { line, column: column + length, offset: offset + length },
    ...(filename !== undefined ? { file: filename } : {})
  };
}

export function stripComments(source: string): string {
  let out = "";
  let i = 0;
  let inSingle = false;
  let inDouble = false;

  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (!inSingle && !inDouble && ch === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
      continue;
    }

    if (!inSingle && !inDouble && ch === "/" && next === "/") {
      // Avoid stripping protocol `://`
      const prev = i > 0 ? source[i - 1] : "";
      if (prev !== ":") {
        while (i < source.length && source[i] !== "\n") {
          i++;
        }
        continue;
      }
    }

    if (ch === "'" && !inDouble && source[i - 1] !== "\\") {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && source[i - 1] !== "\\") {
      inDouble = !inDouble;
    }

    out += ch;
    i++;
  }

  return out;
}

/**
 * Converts indented `.sass` syntax (when no braces are present) into brace-delimited SCSS.
 */
export function convertIndentedSassToScss(source: string): string {
  if (source.includes("{") || source.includes("}")) {
    return source;
  }
  const lines = source.split(/\r?\n/);
  const nonEmpty: Array<{ indent: number; text: string }> = [];

  for (const rawLine of lines) {
    const trimmedRight = rawLine.replace(/\s+$/, "");
    const trimmed = trimmedRight.trim();
    if (!trimmed || trimmed.startsWith("//")) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    nonEmpty.push({ indent, text: trimmed });
  }

  if (nonEmpty.length === 0) return "";

  const out: string[] = [];
  const indentStack: number[] = [nonEmpty[0]!.indent];

  for (let i = 0; i < nonEmpty.length; i++) {
    const cur = nonEmpty[i]!;
    const next = nonEmpty[i + 1];

    while (indentStack.length > 1 && cur.indent <= indentStack[indentStack.length - 1]!) {
      indentStack.pop();
      out.push("}");
    }

    if (next && next.indent > cur.indent) {
      out.push(`${cur.text} {`);
      indentStack.push(next.indent);
    } else {
      const semi = cur.text.endsWith(";") ? "" : ";";
      out.push(`${cur.text}${semi}`);
    }
  }

  while (indentStack.length > 1) {
    indentStack.pop();
    out.push("}");
  }

  return out.join("\n");
}

/** Identity of a partial across relative/absolute and posix/native spellings of its path. */
function partialKey(filePath: string): string {
  return path.resolve(filePath.replace(/\//g, path.sep));
}

export interface InlineContext {
  readonly dependencies: string[];
  /** Modules already loaded via @use/@forward or Less (once)/PostCSS, by path key. */
  readonly loadedOnce: Map<string, string>;
  /** Namespaces bound to the built-in sass:math module. */
  readonly mathAliases: Set<string>;
  mathStar: boolean;
}

export function createInlineContext(dependencies: string[]): InlineContext {
  return { dependencies, loadedOnce: new Map(), mathAliases: new Set(), mathStar: false };
}

const LESS_IMPORT_OPTIONS = new Set(["reference", "inline", "less", "css", "once", "multiple", "optional"]);

function isExternalSpecifier(specifier: string): boolean {
  return /^(?:https?:)?\/\//i.test(specifier) || /^data:/i.test(specifier);
}

function fail(
  code: string,
  message: string,
  source: string,
  statement: ImportStatement,
  fromFile: string
): never {
  throw new MixDiagnosticError({
    code: code as never,
    message,
    severity: "error",
    span: spanAt(source, statement.offset, statement.length, fromFile)
  });
}

/** Renames a @use module's variables/mixins under its namespace (`t--name`). */
function namespaceModule(css: string, namespace: string): string {
  const mixinNames = new Set<string>();
  for (const match of css.matchAll(/@mixin\s+([A-Za-z_-][A-Za-z0-9_-]*)/g)) {
    mixinNames.add(match[1]!);
  }
  return mapOutsideStrings(css, (chunk) => {
    let out = chunk.replace(
      /(@mixin\s+)([A-Za-z_-][A-Za-z0-9_-]*)/g,
      (_m, head: string, name: string) => `${head}${namespace}--${name}`
    );
    out = out.replace(
      /(@include\s+)([A-Za-z_-][A-Za-z0-9_-]*)/g,
      (full, head: string, name: string) =>
        mixinNames.has(name) ? `${head}${namespace}--${name}` : full
    );
    out = out.replace(
      /\$([A-Za-z_-][A-Za-z0-9_-]*)/g,
      (_m, name: string) => `$${namespace}--${name}`
    );
    return out;
  });
}

/** Less `(reference)`: keep variables and mixins, drop emitted rules. */
function referenceOnly(css: string): string {
  const kept: string[] = [];
  for (const item of parseBlockItems(css)) {
    if (item.kind === "declaration") {
      if (/^@[A-Za-z_-][A-Za-z0-9_-]*\s*:/.test(item.text)) kept.push(`${item.text};`);
      continue;
    }
    if (item.header === undefined || item.body === undefined) continue;
    const header = item.header.trim();
    if (/^\.[A-Za-z_-][A-Za-z0-9_-]*\s*\(/.test(header)) {
      kept.push(`${header} {${item.body}}`);
    } else if (/^\.[A-Za-z_-][A-Za-z0-9_-]*$/.test(header)) {
      kept.push(`${header}() {${item.body}}`);
    } else if (/^@[A-Za-z_-][A-Za-z0-9_-]*\s*:/.test(header)) {
      kept.push(`${header} {${item.body}}`);
    }
  }
  return kept.join("\n");
}

interface ResolveArgs {
  readonly source: string;
  readonly fromFile: string;
  readonly lang: PreprocessorLang;
  readonly options?: PreprocessCssOptions | undefined;
  readonly ctx: InlineContext;
  readonly stack: readonly string[];
}

function resolveSpecifier(
  statement: ImportStatement,
  entry: ImportSpecifier,
  args: ResolveArgs
): string {
  const { source, fromFile, lang, options, ctx, stack } = args;
  const { directive } = statement;
  const specifier = entry.specifier;
  const isLess = lang === "less";
  const isScss = lang === "scss" || lang === "sass";

  if (statement.options.length > 0 && !isLess) {
    fail(
      DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
      `Import options '(${statement.options.join(", ")})' in '${fromFile}' are Less-only, not valid in ${lang}.`,
      source, statement, fromFile
    );
  }
  for (const option of statement.options) {
    if (!LESS_IMPORT_OPTIONS.has(option)) {
      fail(
        DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
        `Unknown Less @import option '(${option})' in '${fromFile}' (supported: ${[...LESS_IMPORT_OPTIONS].join(", ")}).`,
        source, statement, fromFile
      );
    }
  }

  // Built-in Sass modules.
  if (/^sass:/i.test(specifier)) {
    const tail = parseUseTail(entry.tail);
    if (specifier.toLowerCase() === "sass:math" && directive !== "import") {
      if (tail.namespace === "*") ctx.mathStar = true;
      else ctx.mathAliases.add(tail.namespace ?? "math");
      return "";
    }
    fail(
      DiagnosticCodes.MIX_ERR_PREPROCESSOR_MISSING,
      `'${specifier}' from '${fromFile}' is not supported (only 'sass:math' is); use a local partial.`,
      source, statement, fromFile
    );
  }
  if (/^[a-z][a-z0-9-]*:/i.test(specifier) && !isExternalSpecifier(specifier)) {
    fail(
      DiagnosticCodes.MIX_ERR_PREPROCESSOR_MISSING,
      `Cannot resolve @${directive} "${specifier}" from '${fromFile}': built-in modules are not supported.`,
      source, statement, fromFile
    );
  }

  // Plain-CSS passthrough: external URLs and url(...) are left for the
  // browser/bundler, exactly as Sass and Less leave them. The compile
  // stage accepts them in global CSS and rejects them in scoped CSS.
  const lessCssPassthrough =
    isLess && directive === "import" &&
    (statement.options.includes("css") ||
      (specifier.toLowerCase().endsWith(".css") && !statement.options.includes("less")));
  if (directive === "import" && (entry.viaUrl || isExternalSpecifier(specifier) || lessCssPassthrough)) {
    const target = entry.viaUrl ? `url("${specifier}")` : `"${specifier}"`;
    return `@import ${target}${entry.tail ? ` ${entry.tail}` : ""};`;
  }
  if (directive !== "import" && (entry.viaUrl || isExternalSpecifier(specifier))) {
    fail(
      DiagnosticCodes.MIX_ERR_CSS_FORBIDDEN_IMPORT,
      `External @${directive} "${specifier}" in '${fromFile}' is forbidden: @${directive} modules must be local files. Use plain CSS @import for external stylesheets.`,
      source, statement, fromFile
    );
  }

  const found = tryReadPartial(specifier, fromFile, lang, options);
  if (!found) {
    if (isLess && statement.options.includes("optional")) return "";
    fail(
      DiagnosticCodes.MIX_ERR_PREPROCESSOR_MISSING,
      `Cannot resolve @${directive} "${specifier}" from '${fromFile}': no such partial.`,
      source, statement, fromFile
    );
  }
  const resolved = found!;
  const key = partialKey(resolved.resolvedPath);
  if (stack.some((entryPath) => partialKey(entryPath) === key)) {
    fail(
      DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
      `Circular @${directive} detected: ${[...stack, resolved.resolvedPath].join(" -> ")}. Break the import cycle.`,
      source, statement, fromFile
    );
  }
  if (!ctx.dependencies.includes(resolved.resolvedPath)) {
    ctx.dependencies.push(resolved.resolvedPath);
  }

  const tail = directive === "import" ? null : parseUseTail(entry.tail);
  if (tail?.showHide) {
    fail(
      DiagnosticCodes.MIX_ERR_PREPROCESSOR_MISSING,
      `@forward ... ${entry.tail.trim()} in '${fromFile}' is not supported: 'show'/'hide' filtering cannot be honoured.`,
      source, statement, fromFile
    );
  }
  if (tail && tail.condition) {
    fail(
      DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
      `Unexpected '${tail.condition}' after @${directive} "${specifier}" in '${fromFile}'.`,
      source, statement, fromFile
    );
  }

  // Load-once semantics: @use/@forward always, Less by default, PostCSS
  // @import. SCSS @import and Less (multiple) re-inline for cascade order.
  const loadOnce =
    directive !== "import" ||
    (isLess && !statement.options.includes("multiple")) ||
    (!isScss && !isLess);
  const namespace = tail?.namespace ?? null;
  const loadIdentity = `${namespace ?? ""}|${(tail?.config ?? []).map((c) => `${c.name}:${c.value}`).join(",")}`;
  if (loadOnce && ctx.loadedOnce.has(key)) {
    if (ctx.loadedOnce.get(key) !== loadIdentity) {
      fail(
        DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
        `Module "${specifier}" from '${fromFile}' was already loaded with a different namespace/configuration.`,
        source, statement, fromFile
      );
    }
    return "";
  }
  if (loadOnce) ctx.loadedOnce.set(key, loadIdentity);

  let partial = lang === "sass" ? convertIndentedSassToScss(resolved.content) : resolved.content;
  partial = inlinePartials(
    stripComments(partial), resolved.resolvedPath, lang, options, ctx, [...stack, resolved.resolvedPath]
  );

  if (isLess && statement.options.includes("reference")) {
    partial = referenceOnly(partial);
  }

  if (directive !== "import" && namespace !== null && namespace !== "*") {
    partial = namespaceModule(partial, namespace);
  }
  if (tail && tail.config.length > 0) {
    const prefix = namespace !== null && namespace !== "*" ? `${namespace}--` : "";
    const configured = tail.config
      .map((entryConfig) => `$${prefix}${entryConfig.name}: ${entryConfig.value};`)
      .join("\n");
    partial = `${configured}\n${partial}`;
  }

  if (directive === "import" && entry.tail) {
    return wrapImportCondition(partial, entry.tail);
  }
  return partial;
}

/**
 * Inlines `@import` / `@use` / `@forward` partials per the semantics above.
 * Statements are found outside strings; a malformed statement is an error,
 * never left in the output.
 */
export function inlinePartials(
  source: string,
  fromFile: string,
  lang: PreprocessorLang,
  options: PreprocessCssOptions | undefined,
  ctx: InlineContext,
  stack: readonly string[] = [fromFile]
): string {
  let out = "";
  let i = 0;
  let quote = "";
  while (i < source.length) {
    const ch = source[i]!;
    if (quote) {
      out += ch;
      if (ch === quote && source[i - 1] !== "\\") quote = "";
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === "@" && /^@(import|use|forward)\b/.test(source.slice(i, i + 10))) {
      const statement = parseImportStatement(source, i);
      if (!statement) {
        throw new MixDiagnosticError({
          code: DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
          message: `Malformed @import/@use in '${fromFile}' near '${source.slice(i, i + 40).trim()}'.`,
          severity: "error",
          span: spanAt(source, i, 7, fromFile)
        });
      }
      if (statement.directive !== "import" && statement.specifiers.length > 1) {
        fail(
          DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
          `@${statement.directive} in '${fromFile}' takes exactly one module, got ${statement.specifiers.length}.`,
          source, statement, fromFile
        );
      }
      out += statement.specifiers
        .map((entry) => resolveSpecifier(statement, entry, { source, fromFile, lang, options, ctx, stack }))
        .join("\n");
      i += statement.length;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function replaceVariablesInText(
  text: string,
  vars: ReadonlyMap<string, string>,
  prefix: "$" | "@"
): string {
  let current = text;
  // Sort keys longest-first to avoid partial prefix replacements
  const entries = [...vars.entries()].sort((a, b) => b[0].length - a[0].length);
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const [name, val] of entries) {
      const escaped = `${prefix === "$" ? "\\$" : "@"}${name}(?![A-Za-z0-9_-])`;
      const re = new RegExp(escaped, "g");
      const next = current.replace(re, val);
      if (next !== current) {
        current = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return current;
}
