/**
 * @dotmix/compiler-css/import-resolver — Build-time `@import` / `@use` partial resolution, comment stripping, and variable substitution helpers.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { DiagnosticCodes, MixDiagnosticError, type SourceSpan } from "@dotmix/diagnostics";
import type { PreprocessorLang, PreprocessCssOptions } from "./preprocess.js";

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

export function tryReadPartial(
  specifier: string,
  fromFile: string,
  lang: PreprocessorLang,
  options?: PreprocessCssOptions
): { resolvedPath: string; content: string } | null {
  const posixFromDir = path.posix.dirname(fromFile.replace(/\\/g, "/"));
  const nativeFromDir = path.dirname(fromFile);
  const ext = `.${lang === "postcss" ? "pcss" : lang}`;
  const baseName = path.posix.basename(specifier);
  const dirName = path.posix.dirname(specifier);

  const relCandidates = [
    specifier,
    specifier.endsWith(ext) ? specifier : `${specifier}${ext}`,
    `${dirName}/_${baseName}`,
    `${dirName}/_${baseName.endsWith(ext) ? baseName : `${baseName}${ext}`}`
  ];

  for (const rel of relCandidates) {
    const posixResolved = path.posix.resolve(posixFromDir, rel);
    if (options?.readFile) {
      // Readers return "" for a file they cannot find, so an empty answer moves on to the next form.
      const customContent = options.readFile(posixResolved, fromFile) || options.readFile(rel, fromFile);
      if (customContent) {
        return { resolvedPath: posixResolved, content: customContent };
      }
    }

    const searchDirs = [nativeFromDir, ...(options?.loadPaths ?? [])];
    for (const dir of searchDirs) {
      const absCandidate = path.resolve(dir, rel);
      if (fs.existsSync(absCandidate) && fs.statSync(absCandidate).isFile()) {
        return {
          resolvedPath: absCandidate,
          content: fs.readFileSync(absCandidate, "utf-8")
        };
      }
    }
  }

  return null;
}

/** Identity of a partial across relative/absolute and posix/native spellings of its path. */
function partialKey(filePath: string): string {
  return path.resolve(filePath.replace(/\//g, path.sep));
}

/**
 * Inlines `@import` / `@use` partials. A partial that cannot be resolved, an
 * external URL, and an import cycle are compile errors: replacing any of them
 * with "" would silently drop styles the author asked for. A partial reached
 * again through a different branch (diamond) is de-duplicated, not an error.
 */
export function inlinePartials(
  source: string,
  fromFile: string,
  lang: PreprocessorLang,
  dependencies: string[],
  visited: Set<string>,
  options?: PreprocessCssOptions,
  importStack: readonly string[] = [fromFile]
): string {
  const importRegex = /@(import|use)\s+["']([^"']+)["'](?:\s+as\s+[^;]+)?\s*;/g;
  return source.replace(
    importRegex,
    (fullMatch: string, directive: string, rawSpec: string, offset: number) => {
      const specifier = rawSpec.trim();
      const span = spanAt(source, offset, fullMatch.length, fromFile);
      if (/^(?:https?:|url\()/i.test(specifier)) {
        throw new MixDiagnosticError({
          code: DiagnosticCodes.MIX_ERR_CSS_FORBIDDEN_IMPORT,
          message: `External @${directive} "${specifier}" in '${fromFile}' is forbidden: stylesheet partials must be local files the build can resolve.`,
          severity: "error",
          span
        });
      }
      const found = tryReadPartial(specifier, fromFile, lang, options);
      if (!found) {
        const builtinNote = /^[a-z][a-z0-9-]*:/i.test(specifier)
          ? " Built-in preprocessor modules are not supported."
          : "";
        throw new MixDiagnosticError({
          code: DiagnosticCodes.MIX_ERR_PREPROCESSOR_MISSING,
          message: `Cannot resolve @${directive} "${specifier}" imported from '${fromFile}': no such stylesheet partial.${builtinNote}`,
          severity: "error",
          span
        });
      }
      if (importStack.some((entry) => partialKey(entry) === partialKey(found.resolvedPath))) {
        throw new MixDiagnosticError({
          code: DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
          message: `Circular @${directive} detected: ${[...importStack, found.resolvedPath].join(" -> ")}. Break the import cycle.`,
          severity: "error",
          span
        });
      }
      if (!dependencies.includes(found.resolvedPath)) {
        dependencies.push(found.resolvedPath);
      }
      if ([...visited].some((entry) => partialKey(entry) === partialKey(found.resolvedPath))) {
        return "";
      }
      visited.add(found.resolvedPath);
      const partialSource =
        lang === "sass" ? convertIndentedSassToScss(found.content) : found.content;
      return inlinePartials(
        stripComments(partialSource),
        found.resolvedPath,
        lang,
        dependencies,
        visited,
        options,
        [...importStack, found.resolvedPath]
      );
    }
  );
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
