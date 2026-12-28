/**
 * @dotmix/cli — `mix check` (Static type checking & diagnostic verification)
 */

import fs from "node:fs";
import path from "node:path";
import { parse } from "@dotmix/compiler-frontend";
import { analyze, typecheckScriptModules, typecheckTix } from "@dotmix/compiler-semantic";
import { MixDiagnosticError, type Diagnostic } from "@dotmix/diagnostics";
import { compileCss, preprocessCss } from "@dotmix/compiler-css";
import { formatCliDiagnostic } from "./format-diagnostic.js";
import type { ParsedCliArgs } from "./args.js";
import { resolveCommandOptions } from "./config.js";
import { colors } from "./terminal.js";
import { scanInputDirectory } from "./scanner.js";
import { normalizeDriveLetter } from "./normalize-path.js";

export interface CheckOptions {
  files?: string[] | undefined;
  dir?: string | undefined;
  silent?: boolean | undefined;
  debug?: boolean | undefined;
}

export interface CheckResult {
  success: boolean;
  errorsCount: number;
  warningsCount: number;
  infoCount: number;
  diagnostics: Diagnostic[];
}

/** Full relative path (no basename collisions) for diagnostic spans. */
function relPath(absPath: string, fallbackBase: string): string {
  const abs = normalizeDriveLetter(path.resolve(absPath));
  const relToCwd = path.relative(normalizeDriveLetter(process.cwd()), abs);
  const rel =
    relToCwd && !relToCwd.startsWith("..") && !path.isAbsolute(relToCwd)
      ? relToCwd
      : path.relative(fallbackBase, abs) || path.basename(abs);
  return rel.split(path.sep).join("/");
}

function errorDiag(code: string, message: string, file: string): Diagnostic {
  const pos = { line: 1, column: 1, offset: 0 };
  return { code, message, severity: "error", span: { start: pos, end: pos, file } };
}

const targetDiag = (message: string, file: string): Diagnostic =>
  errorDiag("MIX_ERR_CHECK_TARGET", message, file);
const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
function debugStack(opts: CheckOptions, err: unknown): void {
  if (opts.debug && !opts.silent && err instanceof Error && err.stack) {
    console.error(err.stack);
  }
}

function compareDiags(a: Diagnostic, b: Diagnostic): number {
  return (
    (a.span.file ?? "").localeCompare(b.span.file ?? "") ||
    a.span.start.line - b.span.start.line ||
    a.span.start.column - b.span.start.column ||
    String(a.code).localeCompare(String(b.code)) ||
    a.message.localeCompare(b.message)
  );
}


export function check(opts: CheckOptions = {}): CheckResult {
  const targetDir = normalizeDriveLetter(opts.dir ? path.resolve(opts.dir) : process.cwd());
  const diags: Diagnostic[] = [];
  const sources = new Map<string, string>();

  // Validate the target up front: a missing/renamed directory or a bad
  // file target must be an error, never a false-green empty scan.
  let filePaths: string[] = [];
  let tsModules: string[] = [];
  let styleFiles: string[] = [];
  const compiledStylePaths = new Set<string>();
  if (opts.files && opts.files.length > 0) {
    for (const file of opts.files) {
      const abs = normalizeDriveLetter(path.resolve(file));
      const display = relPath(abs, path.dirname(abs));
      const problem = !/\.(mix|tix)$/.test(file)
        ? "is not a .mix/.tix component file"
        : !fs.existsSync(abs) || !fs.statSync(abs).isFile()
          ? "does not exist or is not a file"
          : null;
      if (problem) diags.push(targetDiag(`Check target '${display}' ${problem}.`, display));
      else filePaths.push(abs);
    }
  } else if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
    const display = relPath(targetDir, path.dirname(targetDir));
    const kind = fs.existsSync(targetDir) ? "is not a directory" : "does not exist";
    diags.push(targetDiag(`Check target '${display}' ${kind}.`, display));
  } else {
    try {
      const scannedSources = scanInputDirectory(targetDir);
      filePaths = scannedSources.mixFiles;
      styleFiles = scannedSources.styleFiles;
      tsModules = scannedSources.scriptFiles.filter(
        (filePath) => filePath.endsWith(".ts") && !filePath.endsWith(".d.ts")
      );
    } catch (err: unknown) {
      const display = relPath(targetDir, path.dirname(targetDir));
      diags.push(
        targetDiag(
          `Cannot scan '${display}': ${errText(err)}`,
          display
        )
      );
    }
  }

  for (const filePath of filePaths) {
    const filename = relPath(filePath, targetDir);
    let source = "";
    try {
      source = fs.readFileSync(filePath, "utf-8");
      sources.set(filePath, source);
      sources.set(filename, source);
      const readExternalStyle = (rel: string, fromFile?: string): string => {
        const baseDir = fromFile && path.isAbsolute(fromFile)
          ? path.dirname(fromFile)
          : fromFile
            ? path.dirname(path.resolve(path.dirname(filePath), fromFile))
            : path.dirname(filePath);
        const resolved = path.resolve(baseDir, rel);
        if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
          return fs.readFileSync(resolved, "utf-8");
        }
        throw Object.assign(
          new Error(
            `Cannot read external stylesheet "${rel}" imported from '${filePath}': no such file '${resolved}'.`
          ),
          { code: "MIX_ERR_PREPROCESSOR_MISSING" }
        );
      };
      const ast = parse(source, { filename, readFile: (rel) => readExternalStyle(rel) });
      const desc = analyze(ast, { filename, source, throwOnError: false });

      const seen = new Set<string>();
      const pushDiag = (diag: Diagnostic): void => {
        const key = [diag.code, diag.message, diag.span?.file ?? "",
          diag.span?.start?.line ?? 0, diag.span?.start?.column ?? 0].join("|");
        if (seen.has(key)) return;
        seen.add(key);
        diags.push(diag);
      };
      // analyze() warnings live in desc.warnings; report + count them.
      for (const diag of [...(desc.diagnostics ?? []), ...(desc.warnings ?? [])]) pushDiag(diag);

      // `mix check` compiles CSS too: a missing <style src>, a missing
      // partial, or a preprocessor error must not report green.
      const compileStyle = (content: string, styleFile: string, scoped: boolean, lang?: string): void => {
        compiledStylePaths.add(path.resolve(styleFile));
        if (content.trim().length === 0) return;
        const pre = preprocessCss(content, {
          filename: styleFile,
          ...(lang ? { lang } : {}),
          readFile: (rel, from) => readExternalStyle(rel, from)
        });
        compileCss(pre.code, { filename: path.basename(styleFile), scoped });
      };
      if (ast.style) {
        const styleLang = (ast.style as { lang?: string }).lang;
        if (ast.style.src) {
          const styleFile = path.resolve(path.dirname(filePath), ast.style.src);
          const content = ast.style.content.trim().length > 0
            ? ast.style.content
            : readExternalStyle(ast.style.src);
          compileStyle(content, styleFile, ast.style.scoped, styleLang);
        } else {
          compileStyle(ast.style.content, filePath, ast.style.scoped, styleLang);
        }
      }
      for (const cssImport of desc.cssImports ?? []) {
        const ownStylesheet = cssImport.startsWith("./") && !cssImport.slice(2).includes("/");
        const content = readExternalStyle(cssImport);
        compileStyle(
          content,
          path.resolve(path.dirname(filePath), cssImport),
          ownStylesheet
        );
      }

      if (filename.endsWith(".tix")) {
        const typecheckResult = typecheckTix(desc, source, {
          filename,
          baseDir: normalizeDriveLetter(path.dirname(filePath)),
          throwOnError: false
        });
        for (const diag of typecheckResult.diagnostics ?? []) pushDiag(diag);
      }
    } catch (err: unknown) {
      if (err instanceof MixDiagnosticError || (err && typeof err === "object" && "diagnostic" in err)) {
        const diag = (err as { diagnostic: Diagnostic }).diagnostic;
        diags.push(diag);
        debugStack(opts, err);
      } else {
        // Counted errors must also appear in `diagnostics` (JSON output
        // derives its counts from the same list), so record a diagnostic
        // instead of only bumping the counter. Fs errnos (ENOENT etc.)
        // are not diagnostic codes; do not leak them as such.
        const thrownCode =
          err && typeof err === "object" && "code" in err && typeof err.code === "string" &&
          err.code.startsWith("MIX_")
            ? err.code
            : "MIX_COMPILE_ERROR";
        const diag = errorDiag(thrownCode, errText(err), filename);
        if (!diags.some((d) => d.code === diag.code && d.message === diag.message &&
          (d.span.file ?? "") === filename)) {
          diags.push(diag);
        }
        debugStack(opts, err);
      }
    }
  }

  for (const styleFile of styleFiles) {
    if (compiledStylePaths.has(path.resolve(styleFile))) continue;
    try {
      const content = fs.readFileSync(styleFile, "utf-8");
      if (content.trim().length === 0) continue;
      const pre = preprocessCss(content, { filename: styleFile });
      compileCss(pre.code, { filename: path.basename(styleFile), scoped: false });
    } catch (err: unknown) {
      if (err instanceof MixDiagnosticError) {
        diags.push(err.diagnostic);
      } else {
        const thrownCode =
          err && typeof err === "object" && "code" in err && typeof err.code === "string" &&
          err.code.startsWith("MIX_")
            ? err.code
            : "MIX_COMPILE_ERROR";
        diags.push(errorDiag(thrownCode, errText(err), relPath(styleFile, targetDir)));
      }
      debugStack(opts, err);
    }
  }

  if (tsModules.length > 0) {
    try {
      const scriptCheck = typecheckScriptModules(targetDir, tsModules);
      if (scriptCheck.configPath === null) {
        if (!opts.silent) {
          console.log("[INFO] No tsconfig.json found: .ts modules were not type-checked.");
        }
      } else {
        for (const d of scriptCheck.diagnostics) {
          const pos = { line: d.line, column: d.column, offset: 0 };
          diags.push({
            code: `TS${d.code}`,
            message: d.message,
            severity: d.severity,
            span: {
              start: pos,
              end: pos,
              file: relPath(path.resolve(targetDir, d.file), targetDir),
            },
          });
        }
      }
    } catch (err: unknown) {
      // A throwing typecheck is an error diagnostic, not a crash with no
      // JSON output.
      const display = relPath(targetDir, path.dirname(targetDir));
      diags.push(
        errorDiag(
          "MIX_COMPILE_ERROR",
          `TS module check failed: ${errText(err)}`,
          display
        )
      );
      debugStack(opts, err);
    }
  }

  diags.sort(compareDiags);
  const count = (sev: string): number => diags.filter((d) => d.severity === sev).length;
  const errorsCount = count("error");
  const warningsCount = count("warning");
  const infoCount = count("info");
  for (const diag of diags) {
    if (!opts.silent) {
      const source =
        sources.get(diag.span.file ?? "") ??
        sources.get(path.basename(diag.span.file ?? ""));
      console.log(formatCliDiagnostic(diag, source));
    }
  }

  return {
    success: errorsCount === 0,
    errorsCount,
    warningsCount,
    infoCount,
    diagnostics: diags,
  };
}

// --- `mix check` command (JSON output never false-greens) ---

function errorResult(err: unknown): CheckResult {
  const nested =
    err && typeof err === "object" && "diagnostic" in err
      ? (err as { diagnostic?: CheckResult["diagnostics"][number] }).diagnostic
      : undefined;
  const pos = { line: 1, column: 1, offset: 0 };
  return {
    success: false,
    errorsCount: 1,
    warningsCount: 0,
    infoCount: 0,
    diagnostics: [
      nested ? { ...nested, severity: "error" as const } : {
        code: "MIX_COMPILE_ERROR",
        message: err instanceof Error ? err.message : String(err),
        severity: "error",
        span: { start: pos, end: pos, file: "" },
      },
    ],
  };
}

export async function checkCommand(parsed: ParsedCliArgs): Promise<number> {
  const isJson = parsed.values.format === "json" || Boolean(parsed.values.json);
  let res: CheckResult;
  try {
    const opts = await resolveCommandOptions(parsed, process.cwd());
    const target = opts.check.target;
    const checkOpts: Record<string, unknown> = { debug: parsed.values.debug, silent: isJson };
    if (target) {
      if (target.endsWith(".mix") || target.endsWith(".tix")) {
        checkOpts.files = [target];
      } else {
        checkOpts.dir = target;
      }
    }
    res = check(checkOpts);
  } catch (err: unknown) {
    // Bad target / unreadable tree / throwing typecheck or config must
    // still emit JSON in --json mode, never plain stderr with no payload.
    res = errorResult(err);
    if (!isJson) {
      console.error(formatCliDiagnostic(res.diagnostics[0]!));
      if (parsed.values.debug && err instanceof Error && err.stack) {
        console.error(err.stack);
      }
      return 1;
    }
  }

  if (isJson) {
    console.log(JSON.stringify({
      schemaVersion: 1,
      success: res.success,
      warningsCount: res.warningsCount,
      errorsCount: res.errorsCount,
      infoCount: res.infoCount,
      diagnostics: res.diagnostics
    }));
    return res.success ? 0 : 1;
  }

  if (!res.success) {
    return 1;
  }

  if (!parsed.values.silent) {
    console.log(`\n${colors.green("✓")} Check passed, 0 errors (${res.warningsCount} warnings).`);
  }
  return 0;
}
