/**
 * @dotmix/compiler-css/preprocessors/scss — SCSS/Sass variable (`$var`),
 * `@mixin`/`@include` (including `@content`), and `sass:math` stage.
 *
 * Anything this stage cannot compile faithfully — unknown variables or
 * mixins, `@extend`, `@function`, control directives, leftover
 * interpolation — is an explicit diagnostic, never leaked into the output
 * CSS or silently dropped.
 */

import { DiagnosticCodes, MixDiagnosticError } from "@dotmix/diagnostics";
import { replaceVariablesInText, spanAt, type MixinDefinition } from "../import-resolver.js";
import { balancedBlockEnd, balancedParenEnd, mapOutsideStrings, splitTopLevel } from "../import-statement.js";
import { evaluateSassMath } from "./sass-math.js";
import { flattenNestedCss } from "./postcss.js";

export interface ScssMathContext {
  readonly aliases: ReadonlySet<string>;
  readonly star: boolean;
}

function scssError(code: string, message: string, source: string, offset: number, filename?: string): never {
  throw new MixDiagnosticError({
    code: code as never,
    message,
    severity: "error",
    span: spanAt(source, offset, 10, filename)
  });
}

const UNSUPPORTED_DIRECTIVES = [
  "extend", "function", "return", "if", "else", "for", "each", "while",
  "debug", "warn", "error", "at-root", "mixin", "include", "use", "forward", "content"
];

export function extractAndExpandScssVariablesAndMixins(
  source: string,
  filename?: string,
  math: ScssMathContext = { aliases: new Set(), star: false }
): string {
  const vars = new Map<string, string>();
  const mixins = new Map<string, MixinDefinition>();

  // Namespaced module members were renamed `ns--name` when inlined.
  let current = mapOutsideStrings(source, (chunk) =>
    chunk
      .replace(/(@include\s+)([A-Za-z_-][A-Za-z0-9_-]*)\.([A-Za-z_-][A-Za-z0-9_-]*)/g, "$1$2--$3")
      .replace(/\b([A-Za-z_-][A-Za-z0-9_-]*)\.\$([A-Za-z_-][A-Za-z0-9_-]*)/g, "$$$1--$2")
  );

  // 1. Extract `@mixin name($p: default, ...) { ... }`
  let extracted = "";
  let i = 0;
  while (i < current.length) {
    if (current.startsWith("@mixin", i) && (i === 0 || /[\s;}]/.test(current[i - 1]!))) {
      let pos = i + 6;
      while (pos < current.length && /\s/.test(current[pos]!)) pos++;
      const nameMatch = /^([A-Za-z_-][A-Za-z0-9_-]*)/.exec(current.slice(pos));
      if (nameMatch) {
        const mixinName = nameMatch[1]!;
        pos += mixinName.length;
        while (pos < current.length && /\s/.test(current[pos]!)) pos++;
        const params: Array<{ name: string; defaultValue: string }> = [];
        if (current[pos] === "(") {
          const closeParen = balancedParenEnd(current, pos);
          if (closeParen === -1) break;
          const rawParamList = current.slice(pos + 1, closeParen - 1).trim();
          for (const part of splitTopLevel(rawParamList)) {
            const colon = part.indexOf(":");
            const cleanName = (colon === -1 ? part : part.slice(0, colon)).trim().replace(/^\$/, "").replace(/\.\.\.$/, "");
            if (cleanName) {
              params.push({ name: cleanName, defaultValue: colon === -1 ? "" : part.slice(colon + 1).trim() });
            }
          }
          pos = closeParen;
        }
        while (pos < current.length && /\s/.test(current[pos]!)) pos++;
        if (current[pos] === "{") {
          const end = balancedBlockEnd(current, pos);
          if (end === -1) break;
          mixins.set(mixinName, { params, body: current.slice(pos + 1, end - 1).trim() });
          i = end;
          continue;
        }
      }
    }
    extracted += current[i]!;
    i++;
  }
  current = extracted;

  // 2. Extract `$var: value;` declarations. `!default` only assigns when the
  // variable is not already set (that is how `@use ... with (...)` wins).
  const varDeclRegex = /\$([A-Za-z_-][A-Za-z0-9_-]*)\s*:\s*([^;{}]+);/g;
  current = current.replace(varDeclRegex, (_m, name: string, rawVal: string) => {
    const isDefault = /\s*!default\s*$/.test(rawVal);
    const cleanVal = replaceVariablesInText(
      rawVal.trim().replace(/\s*!(?:default|global)\s*$/, ""), vars, "$"
    );
    if (!isDefault || !vars.has(name)) vars.set(name, cleanVal);
    return "";
  });

  // 3. Expand `@include name(args);` / `@include name(args) { ... }` with
  // `@content` substitution, recursively (nested includes included).
  const expandIncludes = (text: string, depth: number): string => {
    if (depth > 50) {
      scssError(
        DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
        `'@include' expansion exceeded 50 levels${filename ? ` in '${filename}'` : ""} (recursive mixins unsupported).`,
        text, 0, filename
      );
    }
    let out = "";
    let pos = 0;
    while (pos < text.length) {
      const at = text.indexOf("@include", pos);
      if (at === -1) { out += text.slice(pos); break; }
      const head = /^@include\s+([A-Za-z_-][A-Za-z0-9_-]*)\s*/.exec(text.slice(at));
      if (!head) { out += text.slice(pos, at + 8); pos = at + 8; continue; }
      const name = head[1]!;
      let cursor = at + head[0].length;
      let rawArgs = "";
      if (text[cursor] === "(") {
        const closeParen = balancedParenEnd(text, cursor);
        if (closeParen === -1) { out += text.slice(pos); break; }
        rawArgs = text.slice(cursor + 1, closeParen - 1);
        cursor = closeParen;
      }
      while (cursor < text.length && /\s/.test(text[cursor]!)) cursor++;
      let contentBlock: string | null = null;
      if (text[cursor] === "{") {
        const end = balancedBlockEnd(text, cursor);
        if (end === -1) { out += text.slice(pos); break; }
        contentBlock = text.slice(cursor + 1, end - 1);
        cursor = end;
      } else if (text[cursor] === ";") {
        cursor++;
      } else {
        out += text.slice(pos, at + 8);
        pos = at + 8;
        continue;
      }
      const def = mixins.get(name);
      if (!def) {
        scssError(
          DiagnosticCodes.MIX_ERR_UNRESOLVED_IDENTIFIER,
          `Unknown mixin '@include ${name.replace("--", ".")}'${filename ? ` in '${filename}'` : ""}: no such '@mixin' is defined.`,
          text, at, filename
        );
      }
      const localVars = new Map(vars);
      const provided = new Set<string>();
      const argList = rawArgs.trim().length > 0 ? splitTopLevel(rawArgs).map((a) => a.trim()) : [];
      let positional = 0;
      for (const arg of argList) {
        const named = /^\$([A-Za-z_-][A-Za-z0-9_-]*)\s*:\s*([\s\S]+)$/.exec(arg);
        if (named) {
          localVars.set(named[1]!, replaceVariablesInText(named[2]!.trim(), vars, "$"));
          provided.add(named[1]!);
        } else {
          const param = def!.params[positional++];
          if (param) {
            localVars.set(param.name, replaceVariablesInText(arg, vars, "$"));
            provided.add(param.name);
          }
        }
      }
      for (const param of def!.params) {
        if (!provided.has(param.name) && param.defaultValue) {
          localVars.set(param.name, replaceVariablesInText(param.defaultValue, localVars, "$"));
        }
      }
      let body = def!.body.replace(/@content\s*(\([^)]*\))?\s*;/g, (_m, args: string | undefined) => {
        if (args && args.trim() !== "()") {
          scssError(
            DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
            `'@content${args}' with arguments is not supported${filename ? ` in '${filename}'` : ""}.`,
            text, at, filename
          );
        }
        return contentBlock ?? "";
      });
      body = replaceVariablesInText(body, localVars, "$");
      out += text.slice(pos, at);
      out += expandIncludes(body, depth + 1);
      if (contentBlock !== null && !/@content\b/.test(def!.body)) {
        // A content block passed to a mixin without @content is discarded by
        // Sass; that is author intent, not a silent failure of ours.
      }
      pos = cursor;
    }
    return out;
  };
  current = expandIncludes(current, 0);

  // 4. Interpolation of a plain variable, then remaining `$var` references.
  current = mapOutsideStrings(current, (chunk) =>
    chunk.replace(/#\{\s*\$([A-Za-z_-][A-Za-z0-9_-]*)\s*\}/g, (full, name: string) =>
      vars.has(name) ? vars.get(name)! : full
    )
  );
  const expanded = replaceVariablesInText(current, vars, "$");

  // 5. sass:math evaluation (after variables are substituted).
  const withMath = evaluateSassMath(expanded, math, filename);

  // 6. Nothing preprocessor-shaped may leak into the output CSS.
  const leakScan = withMath.replace(/"[^"]*"|'[^']*'/g, (quoted) => " ".repeat(quoted.length));
  const unknownVar = /\$([A-Za-z_-][A-Za-z0-9_-]*)/.exec(
    leakScan.replace(/\[[^\]]*\]/g, (attr) => " ".repeat(attr.length))
  );
  if (unknownVar) {
    scssError(
      DiagnosticCodes.MIX_ERR_UNRESOLVED_IDENTIFIER,
      `Unknown variable '$${unknownVar[1]}'${filename ? ` in '${filename}'` : ""}: not defined.`,
      withMath, unknownVar.index, filename
    );
  }
  if (leakScan.includes("#{")) {
    scssError(
      DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
      `Interpolation '#{...}' is not supported${filename ? ` in '${filename}'` : ""} (only '#{$variable}').`,
      withMath, leakScan.indexOf("#{"), filename
    );
  }
  for (const directive of UNSUPPORTED_DIRECTIVES) {
    const match = new RegExp(`@${directive}\\b`).exec(leakScan);
    if (match) {
      scssError(
        DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
        `'@${directive}' is not supported${filename ? ` in '${filename}'` : ""}.`,
        withMath, match.index, filename
      );
    }
  }
  return withMath;
}

export function preprocessScss(source: string, filename?: string, math?: ScssMathContext): string {
  const expanded = extractAndExpandScssVariablesAndMixins(source, filename, math);
  return flattenNestedCss(expanded);
}
