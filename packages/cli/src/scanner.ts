/**
 * @dotmix/cli — Directory Scanning & Content Hashing Utilities
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const STYLE_FILE_REGEX = /\.(css|scss|sass|less|styl|stylus|pcss|postcss)$/i;

export interface ScannedSources {
  mixFiles: string[];
  scriptFiles: string[];
  styleFiles: string[];
}

const IGNORED_DIRS = new Set(["node_modules", "dist", ".git"]);

function walkDirectory(dir: string, onFile: (fullPath: string, name: string) => void): void {
  if (!fs.existsSync(dir)) return;

  // Real paths of visited directories, so symlinked dirs are followed
  // without looping forever on cycles.
  const visitedDirs = new Set<string>();

  function walk(current: string): void {
    let real = current;
    try { real = fs.realpathSync(current); } catch { /* keep path */ }
    if (visitedDirs.has(real)) return;
    visitedDirs.add(real);
    // Unreadable directories throw here; callers that must not false-green
    // (e.g. `mix check`) surface that as an error diagnostic.
    const entries = fs.readdirSync(current, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (entry.isFile()) onFile(fullPath, entry.name);
      else if (entry.isSymbolicLink()) {
        let stat: fs.Stats | null = null;
        try { stat = fs.statSync(fullPath); } catch { /* broken symlink */ }
        if (stat?.isDirectory()) walk(fullPath);
        // Broken symlinks included: consumers surface a read error
        // instead of silently skipping the component.
        else if (stat?.isFile() || stat === null) onFile(fullPath, entry.name);
      }
    }
  }

  walk(dir);
}

export function scanInputDirectory(dir: string): ScannedSources {
  const mixFiles: string[] = [];
  const scriptFiles: string[] = [];
  const styleFiles: string[] = [];

  walkDirectory(dir, (fullPath, name) => {
    if (/\.(mix|tix)$/.test(name)) mixFiles.push(fullPath);
    else if (/\.(ts|js)$/.test(name) && !name.endsWith(".d.ts")) scriptFiles.push(fullPath);
    else if (STYLE_FILE_REGEX.test(name)) styleFiles.push(fullPath);
  });

  // Stable order regardless of filesystem enumeration order.
  for (const list of [mixFiles, scriptFiles, styleFiles]) list.sort();
  return { mixFiles, scriptFiles, styleFiles };
}

export function shortHash(content: string): string {
  return crypto.createHash("sha256").update(content).digest("hex").slice(0, 8);
}
