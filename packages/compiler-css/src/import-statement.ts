/**
 * @dotmix/compiler-css/import-statement — Parsing of `@import` / `@use` /
 * `@forward` statements for the preprocessor stage: Less import options,
 * `as <namespace>`, `with (...)` configuration, and media/supports/layer
 * conditions are separated here so the resolver never silently discards
 * part of a statement it does not understand.
 */

export interface ImportSpecifier {
  readonly specifier: string;
  /** True when written as `url(...)` (a plain-CSS passthrough in Sass/Less). */
  readonly viaUrl: boolean;
  /** Text after the specifier: `as ns`, `with (...)`, or a media condition. */
  readonly tail: string;
}

export interface ImportStatement {
  readonly directive: "import" | "use" | "forward";
  /** Less options from `@import (reference, multiple) "..."`, lowercased. */
  readonly options: readonly string[];
  readonly specifiers: readonly ImportSpecifier[];
  readonly raw: string;
  readonly offset: number;
  readonly length: number;
}

/** Splits on top-level commas, respecting strings and (), [], {} nesting. */
export function splitTopLevel(text: string, separator = ","): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote && text[i - 1] !== "\\") quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** Index just past the balanced `}` matching the `{` at `open`, or -1. */
export function balancedBlockEnd(source: string, open: number): number {
  let depth = 0;
  let quote = "";
  for (let i = open; i < source.length; i++) {
    const ch = source[i]!;
    if (quote) {
      if (ch === quote && source[i - 1] !== "\\") quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/** Applies `fn` to the parts of `source` outside quoted strings. */
export function mapOutsideStrings(source: string, fn: (chunk: string) => string): string {
  let out = "";
  let i = 0;
  let chunkStart = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === '"' || ch === "'") {
      out += fn(source.slice(chunkStart, i));
      let j = i + 1;
      while (j < source.length && !(source[j] === ch && source[j - 1] !== "\\")) j++;
      j = Math.min(source.length, j + 1);
      out += source.slice(i, j);
      i = j;
      chunkStart = j;
      continue;
    }
    i++;
  }
  out += fn(source.slice(chunkStart));
  return out;
}

function parseSpecifierPart(part: string): ImportSpecifier | null {
  const trimmed = part.trim();
  const urlMatch = /^url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)\s*([\s\S]*)$/i.exec(trimmed);
  if (urlMatch) {
    return {
      specifier: (urlMatch[1] ?? urlMatch[2] ?? urlMatch[3] ?? "").trim(),
      viaUrl: true,
      tail: (urlMatch[4] ?? "").trim()
    };
  }
  const quoted = /^(?:"([^"]*)"|'([^']*)')\s*([\s\S]*)$/.exec(trimmed);
  if (quoted) {
    return {
      specifier: (quoted[1] ?? quoted[2] ?? "").trim(),
      viaUrl: false,
      tail: (quoted[3] ?? "").trim()
    };
  }
  return null;
}

/**
 * Parses the statement starting at `offset` (the `@`). Returns null when the
 * text at `offset` is not a well-formed import/use/forward statement; the
 * caller decides whether that is an explicit error.
 */
export function parseImportStatement(source: string, offset: number): ImportStatement | null {
  const head = /^@(import|use|forward)\b/.exec(source.slice(offset, offset + 10));
  if (!head) return null;
  const directive = head[1] as ImportStatement["directive"];

  // Find the terminating ';' at paren depth 0, outside strings.
  let depth = 0;
  let quote = "";
  let end = -1;
  for (let i = offset + head[0].length; i < source.length; i++) {
    const ch = source[i]!;
    if (quote) {
      if (ch === quote && source[i - 1] !== "\\") quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === ";" && depth === 0) { end = i; break; }
    else if ((ch === "{" || ch === "}") && depth === 0) break;
  }
  if (end === -1) return null;

  let rest = source.slice(offset + head[0].length, end).trim();
  const options: string[] = [];
  if (rest.startsWith("(")) {
    // Less options only when what follows the ')' is a specifier; a media
    // condition such as `@import "x" (min-width: 1px)` never leads.
    let parenDepth = 0;
    let close = -1;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "(") parenDepth++;
      else if (rest[i] === ")") {
        parenDepth--;
        if (parenDepth === 0) { close = i; break; }
      }
    }
    if (close === -1) return null;
    const after = rest.slice(close + 1).trim();
    if (/^(?:"|'|url\()/i.test(after)) {
      for (const opt of rest.slice(1, close).split(/[,\s]+/).filter(Boolean)) {
        options.push(opt.toLowerCase());
      }
      rest = after;
    }
  }

  const specifiers: ImportSpecifier[] = [];
  for (const part of splitTopLevel(rest)) {
    const parsed = parseSpecifierPart(part);
    if (!parsed || parsed.specifier.length === 0) return null;
    specifiers.push(parsed);
  }
  if (specifiers.length === 0) return null;

  return {
    directive,
    options,
    specifiers,
    raw: source.slice(offset, end + 1),
    offset,
    length: end + 1 - offset
  };
}

export interface UseTail {
  readonly namespace: string | null; // null = no `as`, "*" = star
  readonly config: ReadonlyArray<{ name: string; value: string }>;
  readonly condition: string; // media/supports/layer tail, "" when absent
  readonly showHide: boolean;
}

/** Parses the tail of an @use/@forward specifier (`as ns with ($a: 1)`). */
export function parseUseTail(tail: string): UseTail {
  let rest = tail.trim();
  let namespace: string | null = null;
  let config: Array<{ name: string; value: string }> = [];
  let showHide = false;

  const asMatch = /^as\s+(\*|[A-Za-z_-][A-Za-z0-9_-]*)\s*/.exec(rest);
  if (asMatch) {
    namespace = asMatch[1]!;
    rest = rest.slice(asMatch[0].length).trim();
  }
  const withMatch = /^with\s*\(/.exec(rest);
  if (withMatch) {
    const close = balancedParenEnd(rest, withMatch[0].length - 1) - 1;
    if (close >= 0) {
      const inner = rest.slice(withMatch[0].length, close);
      config = splitTopLevel(inner)
        .map((part) => {
          const colon = part.indexOf(":");
          if (colon === -1) return null;
          return {
            name: part.slice(0, colon).trim().replace(/^\$/, ""),
            value: part.slice(colon + 1).trim()
          };
        })
        .filter((entry): entry is { name: string; value: string } => entry !== null && entry.name.length > 0);
      rest = rest.slice(close + 1).trim();
    }
  }
  if (/^(?:show|hide)\b/.test(rest)) showHide = true;
  return { namespace, config, condition: showHide ? "" : rest, showHide };
}

/** Index just past the balanced `)` matching the `(` at `open`, or -1. */
export function balancedParenEnd(text: string, open: number): number {
  let depth = 0;
  let quote = "";
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote && text[i - 1] !== "\\") quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/** Wraps inlined CSS in the @media/@supports/@layer condition of an import tail. */
export function wrapImportCondition(css: string, condition: string): string {
  const tail = condition.trim();
  if (!tail) return css;
  const supports = /^supports\s*(\()/.exec(tail);
  if (supports) {
    const open = tail.indexOf("(");
    const end = balancedParenEnd(tail, open);
    if (end !== -1) {
      return `@supports ${tail.slice(open, end)} {\n${wrapImportCondition(css, tail.slice(end))}\n}`;
    }
  }
  const layer = /^layer(?:\s+([A-Za-z_-][A-Za-z0-9_.-]*))?(?:\s+([\s\S]*))?$/.exec(tail);
  if (layer) {
    return `@layer${layer[1] ? ` ${layer[1]}` : ""} {\n${wrapImportCondition(css, layer[2] ?? "")}\n}`;
  }
  return `@media ${tail} {\n${css}\n}`;
}
