/**
 * @dotmix/compiler-css/partial-lookup — Filesystem/custom-reader lookup for
 * preprocessor partials: `_partial`, extension, and `index` candidate forms,
 * `~`/bare package resolution through `node_modules`, and load paths. An
 * empty file is distinguished from a missing one.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { PreprocessorLang, PreprocessCssOptions } from "./preprocess.js";

const STYLE_EXTENSIONS = [".css", ".scss", ".sass", ".less", ".pcss", ".postcss"];

function candidateForms(specifier: string, lang: PreprocessorLang): string[] {
  const ext = `.${lang === "postcss" ? "pcss" : lang}`;
  const dirName = path.posix.dirname(specifier);
  const baseName = path.posix.basename(specifier);
  const hasStyleExt = STYLE_EXTENSIONS.some((known) => baseName.toLowerCase().endsWith(known));
  const forms = hasStyleExt
    ? [specifier, `${dirName}/_${baseName}`]
    : [
        specifier,
        `${specifier}${ext}`,
        `${dirName}/_${baseName}`,
        `${dirName}/_${baseName}${ext}`,
        `${specifier}/index${ext}`,
        `${specifier}/_index${ext}`,
        `${specifier}/index.css`
      ];
  return [...new Set(forms)];
}

export function tryReadPartial(
  specifier: string,
  fromFile: string,
  lang: PreprocessorLang,
  options?: PreprocessCssOptions
): { resolvedPath: string; content: string } | null {
  const isPackage = specifier.startsWith("~") || (!specifier.startsWith(".") && !path.isAbsolute(specifier));
  const bare = specifier.replace(/^~/, "");
  const posixFromDir = path.posix.dirname(fromFile.replace(/\\/g, "/"));
  const nativeFromDir = path.dirname(fromFile);
  // An empty-string answer means "found, and empty"; keep looking for a
  // non-empty candidate form first (legacy resolvers return "" for missing),
  // then honour the empty file instead of reporting it missing.
  let emptyHit: { resolvedPath: string; content: string } | null = null;

  for (const rel of candidateForms(bare, lang)) {
    const posixResolved = isPackage ? rel : path.posix.resolve(posixFromDir, rel);
    if (options?.readFile) {
      for (const probe of [posixResolved, rel]) {
        let customContent: string | null | undefined;
        try {
          customContent = options.readFile(probe, fromFile);
        } catch {
          customContent = null; // a throwing host means "not this candidate form"
        }
        if (typeof customContent === "string" && customContent.length > 0) {
          return { resolvedPath: posixResolved, content: customContent };
        }
        if (customContent === "" && emptyHit === null) {
          emptyHit = { resolvedPath: posixResolved, content: "" };
        }
      }
    }

    const searchDirs = isPackage
      ? packageSearchDirs(nativeFromDir, options)
      : [nativeFromDir, ...(options?.loadPaths ?? [])];
    for (const dir of searchDirs) {
      const absCandidate = path.resolve(dir, rel);
      try {
        if (fs.statSync(absCandidate).isFile()) {
          return { resolvedPath: absCandidate, content: fs.readFileSync(absCandidate, "utf-8") };
        }
      } catch {
        // not present under this search dir; try the next
      }
    }
  }
  return emptyHit;
}

function packageSearchDirs(fromDir: string, options?: PreprocessCssOptions): string[] {
  const dirs: string[] = [];
  let current = path.resolve(fromDir);
  for (;;) {
    dirs.push(path.join(current, "node_modules"));
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  for (const loadPath of options?.loadPaths ?? []) {
    dirs.push(loadPath, path.join(loadPath, "node_modules"));
  }
  return dirs;
}

