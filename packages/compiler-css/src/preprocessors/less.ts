/**
 * @dotmix/compiler-css/preprocessors/less — Less variable (`@var`) and parametric mixin (`.name(@p)`) preprocessor stage.
 */

import { DiagnosticCodes, MixDiagnosticError } from "@dotmix/diagnostics";
import { replaceVariablesInText, spanAt, type MixinDefinition } from "../import-resolver.js";
import { flattenNestedCss, parseBlockItems, splitSelectorList } from "./postcss.js";

export const RESERVED_CSS_ATRULES = new Set([
  "media",
  "keyframes",
  "-webkit-keyframes",
  "-moz-keyframes",
  "supports",
  "font-face",
  "font-palette-values",
  "font-feature-values",
  "layer",
  "container",
  "page",
  "namespace",
  "property",
  "counter-style",
  "import",
  "use",
  "forward",
  "charset",
  "mixin",
  "include",
  "content",
  "scope",
  "starting-style",
  "view-transition",
  "position-try",
  "document",
  "-moz-document"
]);

export function extractAndExpandLessVariablesAndMixins(source: string, filename?: string): string {
  const vars = new Map<string, string>();
  const mixins = new Map<string, MixinDefinition>();

  // 1. Extract parametric mixins `.name(@p: default, ...) { ... }`
  let current = "";
  let i = 0;
  while (i < source.length) {
    const slice = source.slice(i);
    const mixinMatch = /^\.([A-Za-z_-][A-Za-z0-9_-]*)\s*\(([^)]*)\)\s*\{/.exec(slice);
    if (mixinMatch) {
      const mixinName = mixinMatch[1]!;
      const rawParamList = mixinMatch[2]!.trim();
      const params: Array<{ name: string; defaultValue: string }> = [];
      if (rawParamList.length > 0) {
        for (const part of rawParamList.split(",")) {
          const [rawName, rawDef] = part.split(":");
          const cleanName = (rawName ?? "").trim().replace(/^@/, "");
          if (cleanName) {
            params.push({
              name: cleanName,
              defaultValue: (rawDef ?? "").trim()
            });
          }
        }
      }
      let pos = i + mixinMatch[0].length;
      const openBraceEnd = pos;
      let bDepth = 1;
      while (pos < source.length && bDepth > 0) {
        if (source[pos] === "{") bDepth++;
        else if (source[pos] === "}") bDepth--;
        pos++;
      }
      const body = source.slice(openBraceEnd, pos - 1).trim();
      mixins.set(mixinName, { params, body });
      i = pos;
      continue;
    }
    current += source[i]!;
    i++;
  }

  // 1b. A plain class rule is also callable as a Less mixin (`.rounded { ... }`
  // then `.rounded();`); register it without removing the rule from the output,
  // so only genuinely unknown mixin calls error below.
  const collectPlainClassMixins = (cssText: string): void => {
    for (const item of parseBlockItems(cssText)) {
      if (item.kind !== "block" || item.header === undefined || item.body === undefined) continue;
      for (const selector of splitSelectorList(item.header)) {
        const classMatch = /^\.([A-Za-z_-][A-Za-z0-9_-]*)$/.exec(selector);
        if (classMatch && !mixins.has(classMatch[1]!)) {
          mixins.set(classMatch[1]!, { params: [], body: item.body.trim() });
        }
      }
      collectPlainClassMixins(item.body);
    }
  };
  collectPlainClassMixins(current);

  // 2. Extract `@var: value;` declarations (ignoring reserved CSS at-rules)
  const varDeclRegex = /@([A-Za-z_-][A-Za-z0-9_-]*)\s*:\s*([^;{}]+);/g;
  current = current.replace(varDeclRegex, (fullMatch, name: string, rawVal: string) => {
    if (RESERVED_CSS_ATRULES.has(name.toLowerCase())) {
      return fullMatch;
    }
    const cleanVal = replaceVariablesInText(rawVal.trim(), vars, "@");
    vars.set(name, cleanVal);
    return "";
  });

  // 3. Expand `.mixinName(args);` calls. An unknown mixin is an error, not a
  // call left sitting in the output CSS.
  const callRegex = /\.([A-Za-z_-][A-Za-z0-9_-]*)\s*\(([^)]*)\)\s*;/g;
  current = current.replace(
    callRegex,
    (fullMatch: string, name: string, rawArgs: string, offset: number) => {
      const def = mixins.get(name);
      const argList = rawArgs.trim().length > 0
        ? rawArgs.split(",").map((a) => a.trim())
        : [];
      if (!def || (def.params.length === 0 && argList.length > 0)) {
        throw new MixDiagnosticError({
          code: DiagnosticCodes.MIX_ERR_UNRESOLVED_IDENTIFIER,
          message: `Unknown mixin '.${name}()'${filename ? ` in '${filename}'` : ""}: no such mixin is defined.`,
          severity: "error",
          span: spanAt(current, offset, fullMatch.length, filename)
        });
      }
      const localVars = new Map(vars);
      def.params.forEach((param, idx) => {
        const val = argList[idx] !== undefined && argList[idx] !== "" ? argList[idx]! : param.defaultValue;
        localVars.set(param.name, replaceVariablesInText(val, vars, "@"));
      });
      return replaceVariablesInText(def.body, localVars, "@");
    }
  );

  // 4. Replace remaining `@var` references (including `@{var}` interpolation)
  const interpolated = current.replace(/@\{([A-Za-z_-][A-Za-z0-9_-]*)\}/g, (full, name: string) =>
    vars.has(name) ? vars.get(name)! : full
  );
  const expanded = replaceVariablesInText(interpolated, vars, "@");

  // 5. An unknown `@var` in value position is an error, not output CSS.
  // At-rules (reserved names, or a statement-start `@name ... {`) pass.
  const scan = expanded.replace(/"[^"]*"|'[^']*'/g, (quoted) => " ".repeat(quoted.length));
  for (const match of scan.matchAll(/@([A-Za-z_-][A-Za-z0-9_-]*)/g)) {
    const name = match[1]!;
    if (RESERVED_CSS_ATRULES.has(name.toLowerCase())) continue;
    const before = scan.slice(0, match.index).trimEnd();
    const prev = before[before.length - 1] ?? "";
    const inValuePosition = ":,(+-*/".includes(prev);
    const isInterpolation = scan[match.index + match[0].length] === "{";
    if (inValuePosition || isInterpolation) {
      throw new MixDiagnosticError({
        code: DiagnosticCodes.MIX_ERR_UNRESOLVED_IDENTIFIER,
        message: `Unknown variable '@${name}'${filename ? ` in '${filename}'` : ""}: not defined.`,
        severity: "error",
        span: spanAt(expanded, match.index, match[0].length, filename)
      });
    }
  }
  return expanded;
}

export function preprocessLess(source: string, filename?: string): string {
  const expanded = extractAndExpandLessVariablesAndMixins(source, filename);
  return flattenNestedCss(expanded);
}
