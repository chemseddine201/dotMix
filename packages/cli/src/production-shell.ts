/**
 * @dotmix/cli — production shell for `mix build`.
 * Writes dist/index.html, copies the runtime packages the bundle imports into dist/vendor with an
 * import map, and copies the project's public/ directory, so dist/ can be deployed as a static site.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listDynamicImportSpecifiers, listStaticImportSpecifiers } from "@dotmix/compiler-semantic";
import { copyPublicDirectory, listFilesRecursively } from "./public-files.js";

const VENDOR_DIRECTORY_NAME = "vendor";
const RUNTIME_PACKAGE_SCOPE = "@dotmix/";
const SOURCE_ENTRY_SCRIPT_PATTERN =
  /[ \t]*<script\b[^>]*\bsrc=["'](?:\.?\/)?src\/[^"']*["'][^>]*>\s*<\/script>[ \t]*\r?\n?/gi;

export interface ProductionShellOptions {
  readonly projectDirectory: string;
  readonly outputDirectory: string;
  readonly basePath: string;
  /** URL of the entry module (with base). */
  readonly entryModuleUrl: string | undefined;
  /** URLs (with base) preloaded with <link rel="modulepreload">. */
  readonly modulePreloadUrls: readonly string[];
  /** Import map entries of the application modules (unhashed URL to hashed URL). */
  readonly moduleImportMap: Readonly<Record<string, string>>;
  /** Stylesheet path relative to dist/. */
  readonly stylesheetFile: string | undefined;
  /** Emitted application modules, scanned for the runtime packages they import. */
  readonly moduleFilePaths: readonly string[];
}

export interface ProductionShellResult {
  readonly indexHtmlPath: string;
  readonly writtenFiles: readonly string[];
  /** Copied vendor module files (absolute paths), for honest bundle-size reporting. */
  readonly vendorFiles: readonly string[];
}

type ExportTarget = string | { readonly [condition: string]: ExportTarget } | null;

interface RuntimePackageManifest {
  readonly name: string;
  readonly main?: string;
  readonly module?: string;
  readonly exports?: ExportTarget;
}

export function normalizeBasePath(basePath: string | undefined): string {
  const trimmedBase = (basePath ?? "/").trim();
  if (trimmedBase === "" || trimmedBase === "/") return "/";
  const withLeadingSlash = trimmedBase.startsWith("/") || trimmedBase.startsWith(".") ? trimmedBase : `/${trimmedBase}`;
  return withLeadingSlash.endsWith("/") ? withLeadingSlash : `${withLeadingSlash}/`;
}

export function writeProductionShell(options: ProductionShellOptions): ProductionShellResult {
  const writtenFiles = copyPublicDirectory(options.projectDirectory, options.outputDirectory);
  const importMapEntries: Record<string, string> = { ...options.moduleImportMap };
  // Vendor only the module closure reachable from the exact @dotmix/* specifiers the
  // application imports (static and dynamic). Optional packages such as @dotmix/sync or
  // @dotmix/helpers, and unused subpaths of a package, are not copied when never imported.
  const pendingSpecifiers = collectRuntimeSpecifiers(options.moduleFilePaths);
  const seenSpecifiers = new Set<string>();
  const packageDirectories = new Map<string, string>();
  const packageManifests = new Map<string, RuntimePackageManifest>();
  const reachableFiles = new Map<string, Set<string>>();
  const importedSpecifiers = new Map<string, Set<string>>();

  const packageDirectoryFor = (packageName: string): string => {
    const cached = packageDirectories.get(packageName);
    if (cached) return cached;
    // The project's own install wins; the copy installed next to the CLI is the fallback.
    const packageDirectory = findPackageDirectory(packageName, options.projectDirectory)
      ?? findPackageDirectory(packageName, path.dirname(fileURLToPath(import.meta.url)));
    if (!packageDirectory) {
      throw new Error(`Cannot find package "${packageName}" from ${options.projectDirectory}. Install it before running mix build.`);
    }
    packageDirectories.set(packageName, packageDirectory);
    packageManifests.set(
      packageName,
      JSON.parse(fs.readFileSync(path.join(packageDirectory, "package.json"), "utf-8")) as RuntimePackageManifest
    );
    return packageDirectory;
  };

  while (pendingSpecifiers.length > 0) {
    const specifier = pendingSpecifiers.pop()!;
    if (seenSpecifiers.has(specifier)) continue;
    seenSpecifiers.add(specifier);
    const packageName = specifier.split("/").slice(0, 2).join("/");
    const packageDirectory = packageDirectoryFor(packageName);
    const entryFile = resolvePackageSpecifier(packageName, packageDirectory, packageManifests.get(packageName)!, specifier);
    if (!importedSpecifiers.has(packageName)) importedSpecifiers.set(packageName, new Set());
    importedSpecifiers.get(packageName)!.add(specifier);
    const closure = collectModuleClosure(entryFile, packageDirectory);
    if (!reachableFiles.has(packageName)) reachableFiles.set(packageName, new Set());
    for (const file of closure.files) reachableFiles.get(packageName)!.add(file);
    pendingSpecifiers.push(...closure.runtimeSpecifiers);
  }

  const vendorFiles: string[] = [];
  for (const [packageName, files] of reachableFiles) {
    const packageDirectory = packageDirectories.get(packageName)!;
    const sortedFiles = [...files].sort();
    const packageHash = computePackageModulesHash(packageDirectory, sortedFiles);
    // Flat, host-safe vendor layout: vendor/<hash>/dotmix-runtime/core/index.js.
    // Scoped names ("@dotmix/runtime") and the package's own dist/ segment are not
    // reproduced in the deployed tree: some static hosts/file managers mishandle
    // "@" directories and deep nesting, which made copied files 404 while the
    // import map pointed at vendor/<hash>/@dotmix/runtime/dist/... paths.
    const vendorPackageDirectoryName = packageName.replace(/^@/, "").replace(/\//g, "-");
    const vendorDirectory = path.join(options.outputDirectory, VENDOR_DIRECTORY_NAME, packageHash, vendorPackageDirectoryName);
    const copiedFiles = copyPackageModules(packageDirectory, vendorDirectory, sortedFiles);
    writtenFiles.push(...copiedFiles);
    vendorFiles.push(...copiedFiles);
    const vendorUrl = `${options.basePath}${VENDOR_DIRECTORY_NAME}/${packageHash}/${vendorPackageDirectoryName}/`;
    Object.assign(
      importMapEntries,
      createImportMapEntries(packageName, packageDirectory, packageManifests.get(packageName)!, vendorUrl, importedSpecifiers.get(packageName)!)
    );
  }

  const indexHtmlPath = path.join(options.outputDirectory, "index.html");
  fs.writeFileSync(indexHtmlPath, createIndexHtml(options, importMapEntries), "utf-8");
  writtenFiles.push(indexHtmlPath);
  return { indexHtmlPath, writtenFiles, vendorFiles };
}

function createIndexHtml(options: ProductionShellOptions, importMapEntries: Record<string, string>): string {
  const sourceIndexPath = path.join(options.projectDirectory, "index.html");
  const sourceHtml = fs.existsSync(sourceIndexPath)
    ? fs.readFileSync(sourceIndexPath, "utf-8")
    : [
        "<!DOCTYPE html>",
        "<html lang=\"en\">",
        "<head>",
        "  <meta charset=\"UTF-8\" />",
        "  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />",
        "  <title>Mix App</title>",
        "</head>",
        "<body>",
        "  <div id=\"app\"></div>",
        "</body>",
        "</html>",
      ].join("\n");

  const headTags: string[] = [];
  if (options.stylesheetFile) {
    headTags.push(`<link rel="stylesheet" href="${options.basePath}${options.stylesheetFile}" />`);
  }
  if (Object.keys(importMapEntries).length > 0) {
    headTags.push(`<script type="importmap">${JSON.stringify({ imports: importMapEntries })}</script>`);
  }
  for (const preloadUrl of options.modulePreloadUrls) {
    headTags.push(`<link rel="modulepreload" href="${preloadUrl}">`);
  }
  if (options.entryModuleUrl) {
    headTags.push(`<script type="module" src="${options.entryModuleUrl}"></script>`);
  }

  const htmlWithoutSourceEntry = sourceHtml.replace(SOURCE_ENTRY_SCRIPT_PATTERN, "");
  const injectedTags = headTags.map((tag) => `  ${tag}\n`).join("");
  return htmlWithoutSourceEntry.includes("</head>")
    ? htmlWithoutSourceEntry.replace("</head>", `${injectedTags}</head>`)
    : `${injectedTags}${htmlWithoutSourceEntry}`;
}

function collectRuntimeSpecifiers(moduleFilePaths: readonly string[]): string[] {
  const specifiers = new Set<string>();
  for (const moduleFilePath of moduleFilePaths) {
    if (!moduleFilePath.endsWith(".js") && !moduleFilePath.endsWith(".mjs")) continue;
    const moduleSource = fs.readFileSync(moduleFilePath, "utf-8");
    for (const specifier of [...listStaticImportSpecifiers(moduleSource), ...listDynamicImportSpecifiers(moduleSource)]) {
      if (specifier.startsWith(RUNTIME_PACKAGE_SCOPE) && specifier.split("/").length >= 2) specifiers.add(specifier);
    }
  }
  return [...specifiers];
}

function resolvePackageSpecifier(
  packageName: string,
  packageDirectory: string,
  manifest: RuntimePackageManifest,
  specifier: string
): string {
  const subpath = specifier.slice(packageName.length);
  const exportsField = manifest.exports;
  if (exportsField && typeof exportsField === "object" && Object.keys(exportsField).some((key) => key.startsWith("."))) {
    const exportKey = subpath === "" ? "." : `.${subpath}`;
    let resolvedTarget = resolveExportTarget(exportsField[exportKey]);
    if (!resolvedTarget) {
      const patterns = Object.entries(exportsField)
        .filter(([key]) => key.includes("*") && exportKey.startsWith(key.split("*")[0]!))
        .sort((a, b) => b[0].length - a[0].length);
      for (const [pattern, target] of patterns) {
        const [prefix, suffix = ""] = pattern.split("*");
        if (!exportKey.endsWith(suffix)) continue;
        const captured = exportKey.slice(prefix!.length, suffix ? -suffix.length : undefined);
        const patternTarget = resolveExportTarget(target);
        if (patternTarget?.includes("*")) {
          resolvedTarget = patternTarget.replace("*", captured);
          break;
        }
      }
    }
    if (!resolvedTarget) {
      throw new Error(`Package "${packageName}" does not export "${specifier}".`);
    }
    return path.join(packageDirectory, resolvedTarget);
  }
  if (subpath !== "") {
    const candidate = path.join(packageDirectory, subpath);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    if (fs.existsSync(`${candidate}.js`)) return `${candidate}.js`;
    const indexCandidate = path.join(candidate, "index.js");
    if (fs.existsSync(indexCandidate)) return indexCandidate;
    throw new Error(`Package "${packageName}" does not export "${specifier}".`);
  }
  const rootTarget = resolveExportTarget(exportsField ?? null) ?? manifest.module ?? manifest.main ?? "dist/index.js";
  return path.join(packageDirectory, rootTarget);
}

function collectModuleClosure(
  entryFile: string,
  packageDirectory: string
): { files: Set<string>; runtimeSpecifiers: string[] } {
  const files = new Set<string>();
  const runtimeSpecifiers = new Set<string>();
  const stack = [entryFile];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (files.has(file)) continue;
    if (!fs.existsSync(file)) throw new Error(`Vendored module "${file}" does not exist.`);
    files.add(file);
    const source = fs.readFileSync(file, "utf-8");
    for (const specifier of [...listStaticImportSpecifiers(source), ...listDynamicImportSpecifiers(source)]) {
      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        const resolved = path.resolve(path.dirname(file), specifier);
        if (!resolved.startsWith(packageDirectory + path.sep)) {
          throw new Error(`Vendored module "${file}" imports outside its package: "${specifier}".`);
        }
        stack.push(resolved);
      } else if (specifier.startsWith(RUNTIME_PACKAGE_SCOPE)) {
        runtimeSpecifiers.add(specifier);
      }
    }
  }
  return { files, runtimeSpecifiers: [...runtimeSpecifiers] };
}

function findPackageDirectory(packageName: string, startDirectory: string): string | null {
  let currentDirectory = path.resolve(startDirectory);
  for (;;) {
    const candidateDirectory = path.join(currentDirectory, "node_modules", ...packageName.split("/"));
    if (fs.existsSync(path.join(candidateDirectory, "package.json"))) {
      return fs.realpathSync(candidateDirectory);
    }
    const pkgShort = packageName.split("/")[1];
    if (pkgShort) {
      const workspaceCandidate = path.join(currentDirectory, "packages", pkgShort);
      if (fs.existsSync(path.join(workspaceCandidate, "package.json"))) {
        return fs.realpathSync(workspaceCandidate);
      }
    }
    const parentDirectory = path.dirname(currentDirectory);
    if (parentDirectory === currentDirectory) return null;
    currentDirectory = parentDirectory;
  }
}

function computePackageModulesHash(packageDirectory: string, reachableFiles?: readonly string[]): string {
  const distributionDirectory = path.join(packageDirectory, "dist");
  if (!fs.existsSync(distributionDirectory)) {
    throw new Error(`Package at ${packageDirectory} has no dist/ directory. Build it before running mix build.`);
  }
  const hasher = crypto.createHash("sha256");
  const files = (reachableFiles ? [...reachableFiles] : listFilesRecursively(distributionDirectory))
    .filter((f) => f.endsWith(".js") || f.endsWith(".mjs"))
    .sort();
  for (const file of files) {
    hasher.update(path.relative(distributionDirectory, file).split(path.sep).join("/"));
    hasher.update("\0");
    hasher.update(fs.readFileSync(file));
  }
  return hasher.digest("hex").slice(0, 8);
}

function copyPackageModules(packageDirectory: string, vendorDirectory: string, reachableFiles?: readonly string[]): string[] {
  const distributionDirectory = path.join(packageDirectory, "dist");
  if (!fs.existsSync(distributionDirectory)) {
    throw new Error(`Package at ${packageDirectory} has no dist/ directory. Build it before running mix build.`);
  }
  const copiedFiles: string[] = [];
  for (const sourceFile of reachableFiles ?? listFilesRecursively(distributionDirectory)) {
    if (!sourceFile.endsWith(".js") && !sourceFile.endsWith(".mjs")) continue;
    const targetFile = path.join(vendorDirectory, path.relative(distributionDirectory, sourceFile));
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.copyFileSync(sourceFile, targetFile);
    copiedFiles.push(targetFile);
  }
  return copiedFiles;
}

function createImportMapEntries(
  packageName: string,
  packageDirectory: string,
  manifest: RuntimePackageManifest,
  vendorUrl: string,
  importedSpecifiers: ReadonlySet<string>
): Record<string, string> {
  const importMapEntries: Record<string, string> = {};
  const toVendorUrl = (packageRelativePath: string): string =>
    `${vendorUrl}${packageRelativePath.replace(/^\.?\//, "").replace(/^dist\//, "")}`;
  const exportsField = manifest.exports;
  if (exportsField && typeof exportsField === "object" && Object.keys(exportsField).some((key) => key.startsWith("."))) {
    for (const specifier of importedSpecifiers) {
      const entryFile = resolvePackageSpecifier(packageName, packageDirectory, manifest, specifier);
      importMapEntries[specifier] = toVendorUrl(path.relative(packageDirectory, entryFile).split(path.sep).join("/"));
    }
    return importMapEntries;
  }
  for (const specifier of importedSpecifiers) {
    const subpath = specifier.slice(packageName.length).replace(/^\//, "");
    importMapEntries[specifier] = subpath === ""
      ? toVendorUrl(resolveExportTarget(exportsField ?? null) ?? manifest.module ?? manifest.main ?? "dist/index.js")
      : toVendorUrl(subpath.endsWith(".js") || subpath.endsWith(".mjs") ? subpath : `${subpath}.js`);
  }
  importMapEntries[`${packageName}/`] = vendorUrl;
  return importMapEntries;
}

function resolveExportTarget(exportTarget: ExportTarget | undefined): string | null {
  if (typeof exportTarget === "string") return exportTarget;
  if (!exportTarget) return null;
  for (const condition of ["browser", "import", "default"]) {
    const resolvedTarget = resolveExportTarget(exportTarget[condition]);
    if (resolvedTarget) return resolvedTarget;
  }
  return null;
}
