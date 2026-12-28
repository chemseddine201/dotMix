/**
 * @dotmix/compiler-css — Build-Time Stylesheet Preprocessor Stage
 *
 * Compiles `.scss`, `.sass`, `.less`, and `.pcss` / `.postcss` stylesheets into standard,
 * flat CSS prior to `compileCss` scoping and security validation:
 * - Resolves build-time `@import` and `@use` partials and records resolved paths in `dependencies`.
 * - Evaluates SCSS (`$var`) and Less (`@var`) variables.
 * - Expands SCSS `@mixin` / `@include` and Less parametric mixins.
 * - Flattens nested rules and parent selector `&` concatenation (`&-primary`, `&:hover`, `&.active`).
 * - Fails with `MIX_ERR_PREPROCESSOR_MISSING` for formats it does not compile (Stylus) and
 *   for `@import` / `@use` partials it cannot resolve; import cycles, external URL
 *   imports and unknown mixins are likewise errors, never empty output.
 * - Preserves strictly for plain `.css` and post-preprocessed output.
 */

import * as path from "node:path";
import { DiagnosticCodes, MixDiagnosticError } from "@dotmix/diagnostics";
import {
  makeDefaultSpan,
  stripComments,
  convertIndentedSassToScss,
  createInlineContext,
  inlinePartials
} from "./import-resolver.js";
import { parseImportStatement } from "./import-statement.js";
import { preprocessScss } from "./preprocessors/scss.js";
import { preprocessLess } from "./preprocessors/less.js";
import { preprocessPostcss } from "./preprocessors/postcss.js";

export type PreprocessorLang =
  | "css"
  | "scss"
  | "sass"
  | "less"
  | "pcss"
  | "postcss"
  | "styl"
  | "stylus"
  | string;

export interface PreprocessCssOptions {
  readonly lang?: PreprocessorLang | undefined;
  readonly filename?: string | undefined;
  readonly loadPaths?: readonly string[] | undefined;
  readonly readFile?: ((resolvedPath: string, fromFile: string) => string | null | undefined) | undefined;
}

export interface PreprocessCssResult {
  readonly code: string;
  readonly dependencies: readonly string[];
  readonly map?: {
    readonly version: 3;
    readonly file: string;
    readonly sources: readonly string[];
    readonly mappings: string;
  } | undefined;
}

export function detectPreprocessorLang(filename?: string, explicitLang?: string): PreprocessorLang {
  if (explicitLang) {
    return explicitLang.toLowerCase().replace(/^\./, "");
  }
  if (!filename) return "css";
  const ext = path.extname(filename).toLowerCase().replace(/^\./, "");
  if (ext === "scss" || ext === "sass" || ext === "less" || ext === "pcss" || ext === "postcss" || ext === "styl" || ext === "stylus") {
    return ext;
  }
  return "css";
}

export function preprocessCss(
  source: string,
  options?: PreprocessCssOptions
): PreprocessCssResult {
  const filename = options?.filename ?? "style.css";
  const lang = detectPreprocessorLang(filename, options?.lang);

  if (lang === "css") {
    return Object.freeze({
      code: source,
      dependencies: Object.freeze([])
    });
  }

  if (lang !== "scss" && lang !== "sass" && lang !== "less" && lang !== "pcss" && lang !== "postcss") {
    throw new MixDiagnosticError({
      code: DiagnosticCodes.MIX_ERR_PREPROCESSOR_MISSING,
      message: `'.${lang}' stylesheets are not supported ('${filename}'). Use .scss, .sass, .less, .pcss or .css.`,
      severity: "error",
      span: makeDefaultSpan(filename)
    });
  }

  const dependencies: string[] = [];
  const ctx = createInlineContext(dependencies);

  let working = lang === "sass" ? convertIndentedSassToScss(source) : source;
  working = stripComments(working);
  working = inlinePartials(working, filename, lang, options, ctx);

  let flattened: string;
  if (lang === "scss" || lang === "sass") {
    flattened = preprocessScss(working, filename, { aliases: ctx.mathAliases, star: ctx.mathStar });
  } else if (lang === "less") {
    flattened = preprocessLess(working, filename);
  } else {
    flattened = preprocessPostcss(working);
  }
  flattened = hoistCssHeadStatements(flattened);

  return Object.freeze({
    code: flattened,
    dependencies: Object.freeze(dependencies),
    map: Object.freeze({
      version: 3 as const,
      file: `${filename}.css`,
      sources: Object.freeze([filename, ...dependencies]),
      mappings: "AAAA"
    })
  });
}

/**
 * Plain-CSS passthrough `@import`s (and a leading `@charset`) must precede
 * every other rule or browsers ignore them; Sass hoists them, so do we.
 * Only top-level statements move — an `@import` inside `@media` stays put
 * for the compile stage to reject explicitly.
 */
function hoistCssHeadStatements(css: string): string {
  const head: string[] = [];
  let rest = "";
  let i = 0;
  let depth = 0;
  let quote = "";
  while (i < css.length) {
    const ch = css[i]!;
    if (quote) {
      rest += ch;
      if (ch === quote && css[i - 1] !== "\\") quote = "";
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; rest += ch; i++; continue; }
    if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    if (depth === 0 && ch === "@" && /^@(import|charset)\b/.test(css.slice(i, i + 9))) {
      if (css.startsWith("@charset", i)) {
        const semi = css.indexOf(";", i);
        if (semi !== -1) {
          head.unshift(css.slice(i, semi + 1));
          i = semi + 1;
          continue;
        }
      } else {
        const statement = parseImportStatement(css, i);
        if (statement) {
          head.push(statement.raw);
          i += statement.length;
          continue;
        }
      }
    }
    rest += ch;
    i++;
  }
  if (head.length === 0) return css;
  return `${head.join("\n")}\n${rest.trimStart()}`;
}
