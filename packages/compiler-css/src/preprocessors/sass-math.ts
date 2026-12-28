/**
 * @dotmix/compiler-css/preprocessors/sass-math — Evaluation of the built-in
 * `sass:math` module functions the preprocessor supports. Unknown functions
 * and incompatible units are explicit diagnostics, never left in the output.
 */

import { DiagnosticCodes, MixDiagnosticError } from "@dotmix/diagnostics";
import { spanAt } from "../import-resolver.js";
import { mapOutsideStrings, splitTopLevel } from "../import-statement.js";
import type { ScssMathContext } from "./scss.js";

interface Numeric {
  readonly value: number;
  readonly unit: string;
}

const SUPPORTED = new Set([
  "div", "percentage", "round", "ceil", "floor", "abs", "min", "max",
  "clamp", "pow", "sqrt", "hypot", "unitless", "compatible", "is-unitless"
]);

function parseNumeric(raw: string): Numeric | null {
  const match = /^(-?\d+(?:\.\d+)?|-?\.\d+)([a-z%]*)$/i.exec(raw.trim());
  if (!match) return null;
  return { value: Number(match[1]), unit: (match[2] ?? "").toLowerCase() };
}

function formatNumeric({ value, unit }: Numeric): string {
  const rounded = Math.round(value * 1e10) / 1e10;
  return `${rounded}${unit}`;
}

export function evaluateSassMath(source: string, math: ScssMathContext, filename?: string): string {
  const fail = (message: string, offset: number): never => {
    throw new MixDiagnosticError({
      code: DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
      message: `${message}${filename ? ` in '${filename}'` : ""}.`,
      severity: "error",
      span: spanAt(source, offset, 10, filename)
    });
  };

  const evaluate = (fn: string, rawArgs: string, offset: number): string => {
    if (!SUPPORTED.has(fn)) {
      fail(`'math.${fn}' is not supported (supported: ${[...SUPPORTED].join(", ")})`, offset);
    }
    const args = splitTopLevel(rawArgs).map((arg) => parseNumeric(arg));
    if (args.some((arg) => arg === null)) {
      fail(`'math.${fn}(${rawArgs.trim()})' needs plain-number arguments`, offset);
    }
    const nums = args as Numeric[];
    const [a, b, c] = nums as [Numeric, Numeric?, Numeric?];
    const sameUnit = (x: Numeric, y: Numeric): string => {
      if (x.unit && y.unit && x.unit !== y.unit) {
        fail(`'math.${fn}' incompatible units '${x.unit}'/'${y.unit}'`, offset);
      }
      return x.unit || y.unit;
    };
    switch (fn) {
      case "div": {
        if (!b || b.value === 0) fail("'math.div' by zero", offset);
        if (a.unit && b!.unit && a.unit !== b!.unit) {
          fail(`'math.div' incompatible units '${a.unit}'/'${b!.unit}'`, offset);
        }
        return formatNumeric({ value: a.value / b!.value, unit: a.unit === b!.unit ? "" : a.unit });
      }
      case "percentage":
        if (a.unit) fail("'math.percentage' expects a unitless number", offset);
        return formatNumeric({ value: a.value * 100, unit: "%" });
      case "round": return formatNumeric({ value: Math.round(a.value), unit: a.unit });
      case "ceil": return formatNumeric({ value: Math.ceil(a.value), unit: a.unit });
      case "floor": return formatNumeric({ value: Math.floor(a.value), unit: a.unit });
      case "abs": return formatNumeric({ value: Math.abs(a.value), unit: a.unit });
      case "min":
      case "max": {
        const unit = nums.reduce((acc, n) => sameUnit({ value: 0, unit: acc }, n), "");
        const values = nums.map((n) => n.value);
        return formatNumeric({ value: fn === "min" ? Math.min(...values) : Math.max(...values), unit });
      }
      case "clamp": {
        if (!b || !c) fail("'math.clamp' expects three arguments", offset);
        const unit = sameUnit(sameUnit(a, b!) === a.unit ? a : b!, c!);
        return formatNumeric({ value: Math.min(Math.max(b!.value, a.value), c!.value), unit });
      }
      case "pow":
        if (a.unit || b?.unit) fail("'math.pow' expects unitless numbers", offset);
        return formatNumeric({ value: Math.pow(a.value, b?.value ?? 0), unit: "" });
      case "sqrt":
        if (a.unit) fail("'math.sqrt' expects a unitless number", offset);
        return formatNumeric({ value: Math.sqrt(a.value), unit: "" });
      case "hypot": {
        const unit = nums.reduce((acc, n) => sameUnit({ value: 0, unit: acc }, n), "");
        return formatNumeric({ value: Math.hypot(...nums.map((n) => n.value)), unit });
      }
      case "unitless":
      case "is-unitless":
        return a.unit ? "false" : "true";
      case "compatible":
        return b && (!a.unit || !b.unit || a.unit === b.unit) ? "true" : "false";
      default:
        return fail(`'math.${fn}' is not supported`, offset);
    }
  };

  return mapOutsideStrings(source, (chunk) => {
    let out = chunk.replace(
      /\b([A-Za-z_-][A-Za-z0-9_-]*)\.([A-Za-z_-][A-Za-z0-9_-]*)\s*\(([^()]*)\)/g,
      (full, alias: string, fn: string, rawArgs: string, offset: number) => {
        if (math.aliases.has(alias)) return evaluate(fn, rawArgs, offset);
        if (alias === "math") {
          fail(`'math.${fn}' requires '@use "sass:math";' before use`, offset);
        }
        return full;
      }
    );
    if (math.star) {
      out = out.replace(
        /\b(div|percentage|hypot|unitless)\s*\(([^()]*)\)/g,
        (_full, fn: string, rawArgs: string, offset: number) => evaluate(fn, rawArgs, offset)
      );
    }
    return out;
  });
}
