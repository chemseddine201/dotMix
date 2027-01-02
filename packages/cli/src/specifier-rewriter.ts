/**
 * @dotmix/cli — Dev Server Specifier Rewriter, Module Resolution & HTML/CSS Injection
 */

import fs from "node:fs";
import path from "node:path";
import { isPathInside } from "./request-guard.js";
import { fileURLToPath } from "node:url";
import {
  applyTextEdits,
  computeJsModuleSpecifierEdits,
  shiftMapThroughEdits,
  type SourceMapV3
} from "@dotmix/compiler-semantic";
import { STYLE_FILE_REGEX } from "./scanner.js";
import type { ModuleGraph } from "./module-graph.js";
import { HMR_CLIENT_SCRIPT } from "./hmr-client/client.js";
import { normalizeDriveLetter } from "./normalize-path.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MONOREPO_PACKAGES_DIR = normalizeDriveLetter(path.resolve(__dirname, "../.."));

export const HMR_CLIENT_SOURCE = HMR_CLIENT_SCRIPT;

export function createHotMetaShim(fileId: string): string {
  return `if (typeof import.meta !== "undefined" && !import.meta.hot) {
  import.meta.hot = {
    data: {},
    accept(cb) {
      if (typeof window !== "undefined") {
        window.__mix_hot_boundaries = window.__mix_hot_boundaries || new Map();
        window.__mix_hot_boundaries.set(${JSON.stringify(fileId)}, cb);
      }
    },
    dispose(cb) {
      if (typeof window !== "undefined") {
        window.__mix_hot_disposers = window.__mix_hot_disposers || new Map();
        window.__mix_hot_disposers.set(${JSON.stringify(fileId)}, cb);
      }
    },
    invalidate() {
      if (typeof window !== "undefined") {
        window.location.reload();
      }
    }
  };
}\n`;
}

/**
 * Resolves a project-relative candidate module path to its backing source file on disk,
 * including `.js` -> `.ts`/`.tix`/`.mix` mapping for NodeNext imports and transpiled modules.
 */
export function resolveDevSourceFile(candidateBase: string): string | null {
  const normalizedBase = normalizeDriveLetter(candidateBase);
  const candidates = [normalizedBase];
  if (/\.js$/i.test(normalizedBase)) {
    const stem = normalizedBase.slice(0, -3);
    candidates.push(`${stem}.ts`, `${stem}.tix`, `${stem}.mix`);
  }
  candidates.push(
    `${normalizedBase}.ts`,
    `${normalizedBase}.js`,
    `${normalizedBase}.tix`,
    `${normalizedBase}.mix`,
    path.join(normalizedBase, "index.ts"),
    path.join(normalizedBase, "index.js"),
    path.join(normalizedBase, "index.tix"),
    path.join(normalizedBase, "index.mix")
  );
  for (const candRaw of candidates) {
    const cand = normalizeDriveLetter(candRaw);
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      return cand;
    }
  }
  return null;
}

/**
 * Maps a bare `@dotmix/<pkg>/<subpath>` specifier to the dev-server URL of the
 * real emitted file. Entry points (`@dotmix/runtime/core`) are folders with an
 * `index.js`, but the deep entry points generated code imports
 * (`@dotmix/runtime/core/primitives`, per the runtime `exports` map
 * `./core/*` -> `./dist/core/*.js`) are files: appending `/index.js` to those
 * 404s in the browser and the app never renders. Resolve against the files on
 * disk when they are present; otherwise fall back to the same rule the
 * compiler uses (deep subpath = file, single segment = folder entry point).
 */
export function dotmixDevModuleUrl(spec: string, rootDir: string): string {
  const sub = spec.slice("@dotmix/".length);
  if (sub.endsWith(".js")) {
    return `/@modules/@dotmix/${sub}`;
  }
  const [pkgFolder, ...restParts] = sub.split("/");
  const rest = restParts.join("/");
  if (!pkgFolder || !rest) {
    return `/@modules/@dotmix/${sub}/index.js`;
  }
  const normRootDir = normalizeDriveLetter(path.resolve(rootDir));
  const candidatePkgDirs = [
    path.join(normRootDir, "node_modules", "@dotmix", pkgFolder),
    path.join(MONOREPO_PACKAGES_DIR, pkgFolder)
  ];
  for (const pkgDir of candidatePkgDirs) {
    const distBase = normalizeDriveLetter(path.resolve(pkgDir, "dist", rest));
    if (fs.existsSync(`${distBase}.js`) && fs.statSync(`${distBase}.js`).isFile()) {
      return `/@modules/@dotmix/${sub}.js`;
    }
    const indexCandidate = normalizeDriveLetter(path.join(distBase, "index.js"));
    if (fs.existsSync(indexCandidate) && fs.statSync(indexCandidate).isFile()) {
      return `/@modules/@dotmix/${sub}/index.js`;
    }
  }
  return rest.includes("/")
    ? `/@modules/@dotmix/${sub}.js`
    : `/@modules/@dotmix/${sub}/index.js`;
}

/**
 * Rewrites bare `@dotmix/*` specifiers and relative imports in served JS modules for direct browser ES module execution.
 */
export function rewriteModuleImportsForDev(
  code: string,
  fromFileAbs: string | null,
  rootDir: string,
  moduleGraph?: ModuleGraph
): string {
  const normRootDir = normalizeDriveLetter(path.resolve(rootDir));
  const normFromFileAbs = fromFileAbs ? normalizeDriveLetter(path.resolve(fromFileAbs)) : null;

  const rewriteSpec = (spec: string): string => {
    // 1. Virtual ?mix-css module emitted by @dotmix/vite-plugin with an absolute path
    if (spec.includes("?mix-css")) {
      const [filePart, queryPart] = spec.split("?");
      if (filePart && path.isAbsolute(filePart)) {
        const normFilePart = normalizeDriveLetter(filePart);
        const rel = path.relative(normRootDir, normFilePart).split(path.sep).join("/");
        if (moduleGraph && normFromFileAbs) {
          moduleGraph.addEdge(normFromFileAbs, normFilePart);
        }
        return `/${rel}?${queryPart ?? "mix-css=1"}`;
      }
      return spec;
    }

    // 2. Bare @dotmix/<pkg>/<subpath> specifier
    if (spec.startsWith("@dotmix/")) {
      return dotmixDevModuleUrl(spec, normRootDir);
    }

    // 3. Relative imports inside project source files
    if ((spec.startsWith("./") || spec.startsWith("../")) && normFromFileAbs) {
      // Normalize compiled .tix.js / .mix.js back to source .tix / .mix in dev server
      const cleanSpec = spec.replace(/\.(tix|mix)\.js$/i, ".$1");
      const baseDir = path.dirname(normFromFileAbs);
      const candidateBase = normalizeDriveLetter(path.resolve(baseDir, cleanSpec));

      if (STYLE_FILE_REGEX.test(cleanSpec)) {
        const rel = path.relative(normRootDir, candidateBase).split(path.sep).join("/");
        if (moduleGraph && normFromFileAbs) {
          moduleGraph.addEdge(normFromFileAbs, candidateBase);
        }
        return `/${rel}?import`;
      }

      const resolvedTarget = resolveDevSourceFile(candidateBase);
      if (resolvedTarget && resolvedTarget.startsWith(normRootDir)) {
        const rel = path.relative(normRootDir, resolvedTarget).split(path.sep).join("/");
        if (moduleGraph && normFromFileAbs) {
          moduleGraph.addEdge(normFromFileAbs, resolvedTarget);
          const node = moduleGraph.getNode(resolvedTarget);
          if (node && node.version > 0) {
            return `/${rel}?v=${node.version}`;
          }
        }
        return `/${rel}`;
      }
    }

    return spec;
  };

  const edits = computeJsModuleSpecifierEdits(code, rewriteSpec);
  const rewritten = applyTextEdits(code, edits);

  if (normFromFileAbs) {
    const relId = "/" + path.relative(normRootDir, normFromFileAbs).split(path.sep).join("/");
    return `${createHotMetaShim(relId)}${rewritten}`;
  }
  return rewritten;
}

/**
 * Rewrites dev module imports and prepends the `import.meta.hot` shim while composing the SourceMapV3 (F1).
 */
export function rewriteModuleImportsForDevWithMap(
  code: string,
  map: SourceMapV3 | undefined,
  fromFileAbs: string | null,
  rootDir: string,
  moduleGraph?: ModuleGraph
): { readonly code: string; readonly map?: SourceMapV3 | undefined } {
  const normRootDir = normalizeDriveLetter(path.resolve(rootDir));
  const normFromFileAbs = fromFileAbs ? normalizeDriveLetter(path.resolve(fromFileAbs)) : null;

  const rewriteSpec = (spec: string): string => {
    if (spec.includes("?mix-css")) {
      const [filePart, queryPart] = spec.split("?");
      if (filePart && path.isAbsolute(filePart)) {
        const normFilePart = normalizeDriveLetter(filePart);
        const rel = path.relative(normRootDir, normFilePart).split(path.sep).join("/");
        if (moduleGraph && normFromFileAbs) moduleGraph.addEdge(normFromFileAbs, normFilePart);
        return `/${rel}?${queryPart ?? "mix-css=1"}`;
      }
      return spec;
    }
    if (spec.startsWith("@dotmix/")) {
      return dotmixDevModuleUrl(spec, normRootDir);
    }
    if ((spec.startsWith("./") || spec.startsWith("../")) && normFromFileAbs) {
      const cleanSpec = spec.replace(/\.(tix|mix)\.js$/i, ".$1");
      const candidateBase = normalizeDriveLetter(path.resolve(path.dirname(normFromFileAbs), cleanSpec));
      if (STYLE_FILE_REGEX.test(cleanSpec)) {
        const rel = path.relative(normRootDir, candidateBase).split(path.sep).join("/");
        if (moduleGraph) moduleGraph.addEdge(normFromFileAbs, candidateBase);
        return `/${rel}?import`;
      }
      const resolvedTarget = resolveDevSourceFile(candidateBase);
      if (resolvedTarget && resolvedTarget.startsWith(normRootDir)) {
        const rel = path.relative(normRootDir, resolvedTarget).split(path.sep).join("/");
        if (moduleGraph) {
          moduleGraph.addEdge(normFromFileAbs, resolvedTarget);
          const node = moduleGraph.getNode(resolvedTarget);
          if (node && node.version > 0) return `/${rel}?v=${node.version}`;
        }
        return `/${rel}`;
      }
    }
    return spec;
  };

  let curCode = code;
  let curMap = map;
  const specEdits = computeJsModuleSpecifierEdits(curCode, rewriteSpec);
  if (specEdits.length > 0) {
    if (curMap) curMap = shiftMapThroughEdits(curMap, curCode, specEdits);
    curCode = applyTextEdits(curCode, specEdits);
  }
  if (normFromFileAbs) {
    const relId = "/" + path.relative(normRootDir, normFromFileAbs).split(path.sep).join("/");
    const shim = createHotMetaShim(relId);
    if (curMap) curMap = shiftMapThroughEdits(curMap, curCode, [{ start: 0, end: 0, text: shim }]);
    curCode = `${shim}${curCode}`;
  }
  return { code: curCode, map: curMap };
}

/**
 * Resolves a `/@modules/@dotmix/<pkg>/<rest>` request path to the real emitted `.js` file on disk.
 */
export function resolveMixModuleFile(moduleSubpath: string, rootDir: string): string | null {
  const normRootDir = normalizeDriveLetter(path.resolve(rootDir));
  const parts = moduleSubpath.replace(/^\/+/, "").split("/");
  if (parts[0] === "@dotmix") {
    parts.shift();
  }
  const pkgFolder = parts.shift();
  // A package folder is a plain npm name part; "..", "." or anything with a
  // separator would walk out of node_modules/@dotmix.
  if (!pkgFolder || !/^[a-z0-9][a-z0-9._-]*$/.test(pkgFolder) || pkgFolder.includes("..")) return null;
  if (parts.some((part) => part === ".." || part === "." || part.includes("\\"))) return null;
  const rest = parts.join("/") || "index.js";

  const candidatePkgDirs = [
    path.join(normRootDir, "node_modules", "@dotmix", pkgFolder),
    path.join(MONOREPO_PACKAGES_DIR, pkgFolder)
  ];

  for (const pkgDir of candidatePkgDirs) {
    const distDir = path.resolve(pkgDir, "dist");
    const distCandidate = normalizeDriveLetter(path.resolve(distDir, rest));
    // Whatever the request says, only files inside the package's dist/ are served.
    if (!isPathInside(distDir, distCandidate)) continue;
    if (fs.existsSync(distCandidate) && fs.statSync(distCandidate).isFile()) {
      return distCandidate;
    }
    const distJs = `${distCandidate}.js`;
    if (fs.existsSync(distJs) && fs.statSync(distJs).isFile()) {
      return distJs;
    }
    const indexCandidate = normalizeDriveLetter(path.join(distCandidate, "index.js"));
    if (fs.existsSync(indexCandidate) && fs.statSync(indexCandidate).isFile()) {
      return indexCandidate;
    }
    // Tolerate `<deep-file>/index.js` URLs (older generated imports): the deep
    // entry points are files (`core/primitives.js`), not folders.
    if (rest.endsWith("/index.js")) {
      const deepFile = normalizeDriveLetter(
        path.resolve(pkgDir, "dist", `${rest.slice(0, -"/index.js".length)}.js`)
      );
      if (fs.existsSync(deepFile) && fs.statSync(deepFile).isFile()) {
        return deepFile;
      }
    }
  }

  return null;
}

export const resolveMixPackageRequest = resolveMixModuleFile;

export function getOrSynthesizeIndexHtml(rootDir: string): string {
  const indexHtmlPath = path.join(rootDir, "index.html");
  let html: string;
  if (fs.existsSync(indexHtmlPath)) {
    html = fs.readFileSync(indexHtmlPath, "utf-8");
  } else {
    html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Mix App</title>
</head>
<body>
  <div id="app"></div>
  <script type="module" src="/src/main.mix"></script>
</body>
</html>`;
  }

  if (!html.includes("/@dotmix/hmr-client.js")) {
    if (html.includes("</head>")) {
      html = html.replace("</head>", `  <script type="module" src="/@dotmix/hmr-client.js"></script>\n</head>`);
    } else {
      html = `<script type="module" src="/@dotmix/hmr-client.js"></script>\n` + html;
    }
  }

  return html;
}

export function createStyleInjectorJs(id: string, cssCode: string): string {
  return `const __id = ${JSON.stringify(id)};
const __css = ${JSON.stringify(cssCode)};
if (typeof document !== "undefined" && document.head) {
  let el = document.head.querySelector('style[data-mix-file="' + __id + '"]') ||
           document.head.querySelector('style[data-mix-dev-id="' + __id + '"]');
  if (!el) {
    el = document.createElement("style");
    el.setAttribute("data-mix-file", __id);
    el.setAttribute("data-mix-dev-id", __id);
    document.head.appendChild(el);
  }
  el.textContent = __css;
}
export default __css;
`;
}
