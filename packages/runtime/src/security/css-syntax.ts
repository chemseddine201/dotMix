/**
 * @dotmix/runtime/security/css-syntax — a small CSS tokenizer for the one
 * job the style policy needs: telling a real declaration delimiter (`;`,
 * `{`, `}`, a comment) apart from the same characters inside a quoted string
 * or an unquoted `url(...)`. Splitting on every `;` made data: URLs
 * (`data:image/png;base64,...`) impossible and let a quoted semicolon corrupt
 * the declarations around it.
 */

import { isAsciiWhitespace } from "./url-policy.js";

export type CssScanProblem =
  | "delimiter"
  | "escaped-delimiter"
  | "comment"
  | "unterminated-string"
  | "unterminated-url"
  | "unbalanced-parenthesis";

const HEX_RE = /[0-9a-fA-F]/;

/** Reads the escape at `value[start] === "\\"`; returns its decoded text and the index after it. */
function readEscape(value: string, start: number): { text: string; end: number } {
  let i = start + 1;
  if (i >= value.length) return { text: "\uFFFD", end: i };
  if (HEX_RE.test(value[i]!)) {
    let hex = "";
    while (i < value.length && hex.length < 6 && HEX_RE.test(value[i]!)) {
      hex += value[i]!;
      i++;
    }
    if (value[i] === "\r" && value[i + 1] === "\n") i += 2;
    else if (i < value.length && isAsciiWhitespace(value[i]!)) i++;
    const cp = Number.parseInt(hex, 16);
    const valid = cp !== 0 && !(cp >= 0xd800 && cp <= 0xdfff) && cp <= 0x10ffff;
    return { text: valid ? String.fromCodePoint(cp) : "\uFFFD", end: i };
  }
  return { text: value[i]!, end: i + 1 };
}

/** Index after the quoted string that opens at `start`, or -1 when it is never closed. */
function skipString(value: string, start: number): number {
  const quote = value[start]!;
  let i = start + 1;
  while (i < value.length) {
    const ch = value[i]!;
    if (ch === "\\") {
      i = readEscape(value, i).end;
      continue;
    }
    if (ch === quote) return i + 1;
    if (ch === "\n" || ch === "\r" || ch === "\f") return -1;
    i++;
  }
  return -1;
}

/**
 * When `url(` starts at `start` with an unquoted argument, returns the index
 * after its `)`, -1 when it is never closed, or null when the argument is
 * quoted (the caller then treats it as a function with a string inside).
 */
function skipUnquotedUrl(value: string, start: number): number | null {
  let i = start + 4;
  while (i < value.length && isAsciiWhitespace(value[i]!)) i++;
  if (value[i] === "\"" || value[i] === "'") return null;
  while (i < value.length) {
    const ch = value[i]!;
    if (ch === "\\") {
      i = readEscape(value, i).end;
      continue;
    }
    if (ch === ")") return i + 1;
    i++;
  }
  return -1;
}

function isUrlStart(value: string, i: number): boolean {
  if (value.slice(i, i + 4).toLowerCase() !== "url(") return false;
  const prev = i > 0 ? value[i - 1]! : "";
  return !/[A-Za-z0-9_-]/.test(prev);
}

/**
 * Scans `text` and calls `onTopLevel(index)` for every `;` outside strings,
 * url() and parentheses. Returns the first structural problem, or null.
 * With `allowTopLevelSemicolon` (splitting a style string) a top-level `;`
 * is reported to the callback instead of being a problem, and only an
 * unterminated string or url() fails the scan: braces, comments, escaped
 * delimiters and stray parentheses stay inside their declaration, whose
 * value check then drops that declaration alone.
 */
function scan(
  text: string,
  allowTopLevelSemicolon: boolean,
  onTopLevel: (index: number) => void
): CssScanProblem | null {
  const splitting = allowTopLevelSemicolon;
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\"" || ch === "'") {
      const end = skipString(text, i);
      if (end === -1) return "unterminated-string";
      i = end;
      continue;
    }
    if (isUrlStart(text, i)) {
      const end = skipUnquotedUrl(text, i);
      if (end === -1) return "unterminated-url";
      if (end !== null) {
        i = end;
        continue;
      }
    }
    if (ch === "\\") {
      const esc = readEscape(text, i);
      // An escaped delimiter is an identifier character to a browser, but it
      // is still refused: the value may be re-serialized by code that
      // decodes escapes, and no legitimate style value needs one.
      if (!splitting && (esc.text === ";" || esc.text === "{" || esc.text === "}")) return "escaped-delimiter";
      i = esc.end;
      continue;
    }
    if (!splitting && ch === "/" && text[i + 1] === "*") return "comment";
    if (!splitting && ch === "*" && text[i + 1] === "/") return "comment";
    if (!splitting && (ch === "{" || ch === "}")) return "delimiter";
    if (ch === "(") depth++;
    else if (ch === ")") {
      if (depth === 0) {
        if (!splitting) return "unbalanced-parenthesis";
      } else {
        depth--;
      }
    } else if (ch === ";") {
      if (!splitting) return "delimiter";
      // Inside parentheses a ";" belongs to the block, as in the CSS syntax,
      // so it is not a split point.
      if (depth === 0) onTopLevel(i);
    }
    i++;
  }
  return depth === 0 || splitting ? null : "unbalanced-parenthesis";
}

/** Returns why a single property value is structurally unsafe, or null when it is one clean value. */
export function findCssValueProblem(value: string): CssScanProblem | null {
  return scan(value, false, () => {});
}

/**
 * Splits an inline style string into declarations on the `;` that really
 * end a declaration. Returns null only for an unterminated string or url(),
 * where no split point can be trusted; anything else unsafe stays in its own
 * declaration for the value check to reject.
 */
export function splitCssDeclarations(text: string): string[] | null {
  const cuts: number[] = [];
  const problem = scan(text, true, (index) => cuts.push(index));
  if (problem !== null) return null;
  const out: string[] = [];
  let from = 0;
  for (const cut of cuts) {
    out.push(text.slice(from, cut));
    from = cut + 1;
  }
  out.push(text.slice(from));
  return out.map((part) => part.trim()).filter((part) => part.length > 0);
}
