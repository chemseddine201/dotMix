/**
 * @dotmix/compiler-semantic/typechecker — TypeScript 6.0.3 Compiler API verification adapter.
 */

import * as ts from "typescript";
import { deepFreeze } from "@dotmix/ast";
import type { ComponentNode } from "@dotmix/ast";
import { MixDiagnosticError, DiagnosticCodes } from "@dotmix/diagnostics";
import type { Diagnostic } from "@dotmix/diagnostics";
import { STYLE_EXTENSION_REGEX } from "./constants.js";
import { analyze } from "./scope-analyzer.js";
import { mapProjectedSpanToSource } from "./sourcemap.js";
import { projectTypeScript, extractTixModuleSurface } from "./projection.js";
import {
  posixDirname,
  normalizeDriveLetter,
  IMMUTABLE_DTS_SOURCE_FILE_CACHE,
  resolveMixPackageDts,
  VIRTUAL_AMBIENT_RUNTIME_DTS,
  toPosixPath
} from "./dts-resolver.js";
import { AUTH_USER_TYPE_HINT } from "./directives/project-auth.js";
import type {
  ComponentDescriptor,
  TypecheckOptions,
  TypecheckResult
} from "./types.js";

/**
 * The declaration files (`.d.ts`) of the nearest tsconfig.json project, such as src/env.d.ts.
 * They carry ambient types and module augmentations (for example `Register.auth`).
 */
function findProjectDeclarationFiles(baseDir: string): string[] {
  const configPath = ts.findConfigFile(baseDir, ts.sys.fileExists, "tsconfig.json");
  if (!configPath) return [];
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configFile.error) return [];
  const parsedConfig = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    posixDirname(toPosixPath(configPath))
  );
  return parsedConfig.fileNames
    .filter((fileName) => fileName.endsWith(".d.ts"))
    .map((fileName) => normalizeDriveLetter(toPosixPath(fileName)));
}

/** Adds the auth typing hint to "is of type unknown" errors on auth-bound users. */
function withAuthTypingHint(message: string, registeredAuthBindings: readonly string[]): string {
  for (const bindingName of registeredAuthBindings) {
    if (message.startsWith(`'${bindingName}' is of type 'unknown'`)) {
      return `${message}
${AUTH_USER_TYPE_HINT}`;
    }
  }
  return message;
}

/**
 * Verifies a `.tix` ComponentNode or ComponentDescriptor using the official TypeScript 6.0.3 Compiler API.
 */
export function typecheckTix(
  astOrDesc: ComponentNode | ComponentDescriptor,
  originalSource: string,
  options?: TypecheckOptions
): TypecheckResult {
  const isDescriptor = "ast" in astOrDesc;
  const ast: ComponentNode = isDescriptor ? astOrDesc.ast : astOrDesc;
  const filename =
    options?.filename ??
    (isDescriptor ? astOrDesc.filename : undefined) ??
    ast.span.file ??
    "Component.tix";
  const baseDir = normalizeDriveLetter(
    options?.baseDir ??
    (filename.includes("/") || filename.includes("\\")
      ? posixDirname(ts.sys.resolvePath(filename))
      : toPosixPath(ts.sys.getCurrentDirectory()))
  );

  const semanticDesc = isDescriptor
    ? astOrDesc
    : analyze(ast, {
        filename,
        source: originalSource,
        throwOnError: false
      });

  const projection = projectTypeScript(semanticDesc.ast, originalSource, filename);
  const diagnostics: Diagnostic[] = isDescriptor ? [] : [...semanticDesc.diagnostics];

  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true
  };

  const defaultHost = ts.createCompilerHost(compilerOptions, true);
  const defaultLibPath = toPosixPath(defaultHost.getDefaultLibFileName(compilerOptions));
  const normalizedVirtualFilename = toPosixPath(projection.virtualFilename);

  const virtualFileMap = new Map<string, string>();
  virtualFileMap.set(projection.virtualFilename, projection.code);
  virtualFileMap.set(normalizedVirtualFilename, projection.code);
  virtualFileMap.set("/__mix_ambient.d.ts", VIRTUAL_AMBIENT_RUNTIME_DTS);

  if (options?.virtualFiles) {
    for (const [vPath, vContent] of Object.entries(options.virtualFiles)) {
      const normVPath = toPosixPath(vPath);
      virtualFileMap.set(vPath, vContent);
      virtualFileMap.set(normVPath, vContent);
      if (normVPath.endsWith(".tix") || normVPath.endsWith(".mix")) {
        virtualFileMap.set(`${normVPath}.ts`, vContent);
      }
    }
  }

  const findVirtualFile = (fileName: string): string | undefined => {
    if (virtualFileMap.has(fileName)) return virtualFileMap.get(fileName);
    const normalized = toPosixPath(fileName);
    if (virtualFileMap.has(normalized)) return virtualFileMap.get(normalized);
    for (const [key, val] of virtualFileMap.entries()) {
      if (normalized.endsWith(`/${key.replace(/^\.\//, "")}`)) return val;
    }
    return undefined;
  };

  const customHost: ts.CompilerHost = {
    ...defaultHost,
    fileExists(fileName: string): boolean {
      return findVirtualFile(fileName) !== undefined || defaultHost.fileExists(fileName);
    },
    readFile(fileName: string): string | undefined {
      return findVirtualFile(fileName) ?? defaultHost.readFile(fileName);
    },
    getSourceFile(fileName: string, languageVersion: ts.ScriptTarget, onError?: (message: string) => void) {
      const virtualContent = findVirtualFile(fileName);
      if (virtualContent !== undefined) {
        return ts.createSourceFile(fileName, virtualContent, languageVersion, true);
      }
      const normalized = toPosixPath(fileName);
      if (normalized.endsWith(".d.ts")) {
        const canonicalKey = normalizeDriveLetter(normalized);
        const cachedSf = IMMUTABLE_DTS_SOURCE_FILE_CACHE.get(canonicalKey);
        if (cachedSf) {
          return cachedSf;
        }
        const sf = defaultHost.getSourceFile(fileName, languageVersion, onError);
        if (sf) {
          IMMUTABLE_DTS_SOURCE_FILE_CACHE.set(canonicalKey, sf);
        }
        return sf;
      }
      return defaultHost.getSourceFile(fileName, languageVersion, onError);
    },
    resolveModuleNames(moduleNames: string[], containingFile: string): (ts.ResolvedModule | undefined)[] {
      const normContaining = toPosixPath(containingFile);
      const containingDir =
        normContaining === normalizedVirtualFilename ||
        normContaining.endsWith(`/${normalizedVirtualFilename}`)
          ? toPosixPath(baseDir)
          : posixDirname(normContaining);

      const resolved = (
        resolvedFileName: string,
        extension: ts.Extension,
        isExternalLibraryImport?: boolean
      ): ts.ResolvedModuleFull =>
        isExternalLibraryImport
          ? { resolvedFileName, extension, isExternalLibraryImport }
          : { resolvedFileName, extension };

      return moduleNames.map((modName) => {
        if (STYLE_EXTENSION_REGEX.test(modName)) {
          return resolved("/__mix_ambient.d.ts", ts.Extension.Dts, true);
        }

        // 1. Check virtualFiles first (for unit tests supplying virtual files)
        const vCandidates = [
          modName,
          `${modName}.ts`,
          modName.replace(/^\.\//, ""),
          `${modName.replace(/^\.\//, "")}.ts`
        ];
        for (const cand of vCandidates) {
          if (virtualFileMap.has(cand)) {
            return resolved(cand, ts.Extension.Ts);
          }
        }

        // 2. Resolve @dotmix/* packages to their real emitted .d.ts files on disk
        if (modName.startsWith("@dotmix/")) {
          const dtsPath = resolveMixPackageDts(modName, normContaining, baseDir);
          if (dtsPath) {
            return resolved(dtsPath, ts.Extension.Dts, true);
          }
        }

        // 3. Resolve relative imports (.tix, .mix, .js -> .d.ts/.ts, .ts) on disk
        if (modName.startsWith("./") || modName.startsWith("../")) {
          const absTarget = toPosixPath(normalizeDriveLetter(ts.sys.resolvePath(`${containingDir}/${modName}`)));

          if (modName.endsWith(".tix") || modName.endsWith(".mix")) {
            const vKey = `${absTarget}.ts`;
            if (virtualFileMap.has(vKey)) {
              return resolved(vKey, ts.Extension.Ts);
            }
            if (ts.sys.fileExists(absTarget)) {
              const rawComp = ts.sys.readFile(absTarget) ?? "";
              const surfaceTs = extractTixModuleSurface(rawComp);
              virtualFileMap.set(vKey, surfaceTs);
              return resolved(vKey, ts.Extension.Ts);
            }
          } else {
            const candidates: Array<readonly [string, ts.Extension]> =
              modName.endsWith(".js") || modName.endsWith(".mjs")
                ? [
                    [absTarget.replace(/\.(m)?js$/, ".d.ts"), ts.Extension.Dts],
                    [absTarget.replace(/\.(m)?js$/, ".ts"), ts.Extension.Ts],
                    [absTarget, ts.Extension.Js]
                  ]
                : modName.endsWith(".ts")
                  ? [[absTarget, ts.Extension.Ts]]
                  : modName.endsWith(".d.ts")
                    ? [[absTarget, ts.Extension.Dts]]
                    : [];
            for (const [candidate, extension] of candidates) {
              if (ts.sys.fileExists(candidate)) {
                return resolved(candidate, extension);
              }
            }
          }
        }

        return ts.resolveModuleName(modName, containingFile, compilerOptions, defaultHost).resolvedModule;
      });
    }
  };

  const rootNames = [
    defaultLibPath,
    "/__mix_ambient.d.ts",
    ...findProjectDeclarationFiles(baseDir),
    normalizedVirtualFilename
  ];
  const program = ts.createProgram(rootNames, compilerOptions, customHost);
  const projectedSf =
    program.getSourceFile(normalizedVirtualFilename) ??
    program.getSourceFile(projection.virtualFilename);
  const tsDiagnostics = projectedSf ? program.getSemanticDiagnostics(projectedSf) : [];

  const seenDiagnostics = new Set<string>(
    diagnostics.map((d) =>
      JSON.stringify([d.code, d.span.start.offset, d.span.end.offset, d.message])
    )
  );

  for (const tsDiag of tsDiagnostics) {
    const msg = ts.flattenDiagnosticMessageText(tsDiag.messageText, "\n");
    const genStart = tsDiag.start ?? 0;
    const genLen = tsDiag.length ?? 1;
    const mapped = mapProjectedSpanToSource(
      projection.spanTable,
      genStart,
      genLen,
      originalSource,
      filename
    );

    let code: string;
    let message: string;
    if (mapped.isInternal) {
      code = DiagnosticCodes.MIX_INTERNAL_TYPECHECK;
      message = `Internal TypeScript projection diagnostic: ${msg}`;
    } else {
      const isInvalidKeyError =
        msg.includes("is not assignable to parameter of type 'string | number | symbol'") ||
        msg.includes("is not assignable to parameter of type 'PropertyKey'");
      code = isInvalidKeyError
        ? DiagnosticCodes.MIX_ERR_INVALID_KEY
        : DiagnosticCodes.MIX_ERR_INVALID_PROP_TYPE;
      message = isInvalidKeyError
        ? `Invalid explicit list key type: ${msg}. Keys must be assignable to 'string | number | symbol'.`
        : withAuthTypingHint(msg, projection.registeredAuthBindings ?? []);
    }

    const dedupeKey = JSON.stringify([
      code,
      mapped.span.start.offset,
      mapped.span.end.offset,
      message
    ]);
    if (seenDiagnostics.has(dedupeKey)) {
      continue;
    }
    seenDiagnostics.add(dedupeKey);
    diagnostics.push({
      code,
      message,
      severity: "error",
      span: mapped.span
    });
  }

  if ((options?.throwOnError ?? false) && diagnostics.length > 0) {
    throw new MixDiagnosticError(diagnostics[0]!);
  }

  return deepFreeze({
    projection,
    diagnostics
  });
}
