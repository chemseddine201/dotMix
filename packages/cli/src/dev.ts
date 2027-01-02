/**
 * @dotmix/cli — `mix dev` Development Server with @dotmix/vite-plugin Pipeline, HMR, Bare-Specifier Resolution & SPA Fallback
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { URL } from "node:url";
import { mix } from "@dotmix/vite-plugin";
import {
  applyTextEdits,
  computeImportMetaEnvEdits,
  shiftMapThroughEdits,
  transpileSourceModule,
  type SourceMapV3
} from "@dotmix/compiler-semantic";
import { compileCss, preprocessCss } from "@dotmix/compiler-css";
import { STYLE_FILE_REGEX } from "./scanner.js";
import { createFileWatcher } from "./watcher.js";
import { ModuleGraph } from "./module-graph.js";
import {
  HMR_CLIENT_SOURCE, rewriteModuleImportsForDev, rewriteModuleImportsForDevWithMap, resolveDevSourceFile,
  resolveMixModuleFile, resolveMixPackageRequest, getOrSynthesizeIndexHtml, createStyleInjectorJs
} from "./specifier-rewriter.js";
import { servePublicFile } from "./public-files.js";
import { normalizeDriveLetter } from "./normalize-path.js";
import { buildImportMetaEnvValues } from "./env-files.js";
import { createDevToken, isPathInside, isTrustedDevHost, safeDecodePathname, sendBadRequest } from "./request-guard.js";
import { appendInlineDevSourceMap, handleDevErrorEndpoint, toDevErrorPayload, devErrorKey, type DevErrorInfo } from "./dev-errors.js";

export { toDevErrorPayload, type DevErrorInfo };

export { HMR_CLIENT_SOURCE, rewriteModuleImportsForDev, resolveMixModuleFile, resolveMixPackageRequest };

export interface DevServerOptions {
  rootDir?: string;
  port?: number;
  host?: string;
  silent?: boolean;
  mode?: string;
  cors?: boolean;
  editor?: string;
}

export interface HmrUpdatePayload {
  readonly type: "update";
  readonly file: string;
  readonly timestamp: number;
  readonly cssUpdated: boolean;
  readonly kind?: "js" | "css";
  readonly cssContent?: string;
  readonly seq?: number;
}

export interface DevServerHandle {
  readonly port: number;
  readonly host: string;
  readonly url: string;
  readonly hmrUpdates: HmrUpdatePayload[];
  notifyFileChange(filePath: string): HmrUpdatePayload;
  waitForHmrUpdate(timeoutMs?: number): Promise<HmrUpdatePayload>;
  waitForClientAck(timeoutMs?: number): Promise<{ seq: number; ok: boolean; durationMs: number }>;
  close(): Promise<void>;
}

export async function createDevServer(options: DevServerOptions = {}): Promise<DevServerHandle> {
  const rootDir = normalizeDriveLetter(path.resolve(options.rootDir ?? process.cwd()));
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 3000;

  const devMode = options.mode ?? "development";
  const plugin = mix({ hmr: true, mode: devMode });
  const envValues = buildImportMetaEnvValues(rootDir, devMode);
  const sourceMapCache = new Map<string, SourceMapV3>();
  const finalizeDevModule = (filePath: string, sourceText: string, rawCode: string, rawMap?: SourceMapV3): string => {
    let code = rawCode;
    let map = rawMap;
    const envEdits = computeImportMetaEnvEdits(code, envValues);
    if (envEdits.length > 0) {
      if (map) map = shiftMapThroughEdits(map, code, envEdits);
      code = applyTextEdits(code, envEdits);
    }
    const rewritten = rewriteModuleImportsForDevWithMap(code, map, filePath, rootDir, moduleGraph);
    const normAbs = normalizeDriveLetter(path.resolve(filePath));
    const relPath = path.relative(rootDir, normAbs).split(path.sep).join("/");
    const withMap = appendInlineDevSourceMap(rewritten.code, rewritten.map, relPath, sourceText);
    if (withMap.map) sourceMapCache.set(normAbs, withMap.map);
    return withMap.code;
  };
  const compileComponentModule = (filePath: string, sourceText: string): string => {
    const transformed = plugin.transform(sourceText, filePath);
    return finalizeDevModule(filePath, sourceText, transformed ? transformed.code : "", transformed?.map);
  };
  const compileScriptModule = (filePath: string, sourceText: string): string => {
    const transpiled = transpileSourceModule(sourceText, filePath.endsWith(".ts"), { sourceMap: true, filename: filePath });
    return finalizeDevModule(filePath, sourceText, transpiled.code, transpiled.map);
  };
  const moduleCache = new Map<string, string>();
  const moduleGraph = new ModuleGraph(rootDir);
  const serverId = crypto.randomUUID();
  let serverSeq = 0;
  const hmrUpdates: HmrUpdatePayload[] = [];
  const sseClients = new Set<http.ServerResponse>();
  const hmrWaiters = new Set<(payload: HmrUpdatePayload) => void>();
  const ackWaiters = new Set<(ack: { seq: number; ok: boolean; durationMs: number }) => void>();
  const lastJsHashes = new Map<string, string>();
  const lastCssHashes = new Map<string, string>();
  const activeErrors = new Set<string>();
  const lastErrorKeyByBoundary = new Map<string, string>();
  const broadcast = (payload: unknown): void => {
    const serialized = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try { client.write(serialized); } catch { sseClients.delete(client); }
    }
  };
  const broadcastError = (info: DevErrorInfo, boundaryKey: string): void => {
    const key = devErrorKey(info);
    if (lastErrorKeyByBoundary.get(boundaryKey) === key) return; // dedupe identical pushes
    lastErrorKeyByBoundary.set(boundaryKey, key);
    broadcast({ type: "error", error: info, seq: serverSeq });
  };

  const heartbeatTimer = setInterval(() => {
    for (const client of sseClients) {
      try { client.write(": heartbeat\n\n"); } catch { sseClients.delete(client); }
    }
  }, 15000);
  heartbeatTimer.unref();

  const notifyFileChange = (filePath: string, fileContent?: string): HmrUpdatePayload => {
    const absPath = normalizeDriveLetter(path.normalize(path.resolve(rootDir, filePath)));
    moduleCache.delete(absPath);
    plugin.invalidate(absPath);

    serverSeq++;
    moduleGraph.incrementVersion(absPath);
    moduleCache.clear();
    const decision = moduleGraph.computePropagation(absPath);

    if (decision.type === "full-reload") {
      const relWebPath = "/" + path.relative(rootDir, absPath).split(path.sep).join("/");
      const payload: HmrUpdatePayload = { type: "update", file: relWebPath, timestamp: Date.now(), cssUpdated: false, seq: serverSeq };
      const reloadPayload = { type: "full-reload", reason: decision.reason ?? "Module propagation requires full reload", timestamp: Date.now(), seq: serverSeq };
      broadcast(reloadPayload);
      return payload;
    }

    let lastPayload: HmrUpdatePayload | null = null;
    for (const boundaryId of decision.boundaries) {
      const boundaryAbs = moduleGraph.toAbsolutePath(boundaryId);
      moduleCache.delete(boundaryAbs);
      plugin.invalidate(boundaryAbs);

      let updateKind: "js" | "css" | undefined;
      let currentCss = "";
      if (fs.existsSync(boundaryAbs)) {
        try {
          if (boundaryAbs.endsWith(".mix") || boundaryAbs.endsWith(".tix")) {
            const rawSource = (fileContent !== undefined && absPath === boundaryAbs)
              ? fileContent
              : fs.readFileSync(boundaryAbs, "utf-8");
            const jsCode = compileComponentModule(boundaryAbs, rawSource);
            moduleCache.set(boundaryAbs, jsCode);

            const resolvedCssId = plugin.resolveId(`${boundaryAbs}?mix-css=1&scoped=1`);
            currentCss = resolvedCssId ? (plugin.load(resolvedCssId) ?? "") : "";
            const prevJs = lastJsHashes.get(boundaryAbs);
            const prevCss = lastCssHashes.get(boundaryAbs);

            lastJsHashes.set(boundaryAbs, jsCode);
            lastCssHashes.set(boundaryAbs, currentCss);

            if (prevJs !== undefined && prevJs === jsCode && prevCss !== currentCss) {
              updateKind = "css";
            }

            lastErrorKeyByBoundary.delete(boundaryAbs);
            if (activeErrors.has(boundaryAbs)) {
              activeErrors.delete(boundaryAbs);
              broadcast({ type: "error-cleared", file: boundaryId, seq: serverSeq });
            }
          } else if (boundaryAbs.endsWith(".ts") || boundaryAbs.endsWith(".js")) {
            const rawSource = (fileContent !== undefined && absPath === boundaryAbs)
              ? fileContent
              : fs.readFileSync(boundaryAbs, "utf-8");
            moduleCache.set(boundaryAbs, compileScriptModule(boundaryAbs, rawSource));
          }
        } catch (err: unknown) {
          activeErrors.add(boundaryAbs);
          broadcastError(toDevErrorPayload(err, boundaryId, rootDir), boundaryAbs);
          continue;
        }
      }

      const relWebPath = boundaryId;
      const payload: HmrUpdatePayload = {
        type: "update",
        file: relWebPath,
        timestamp: Date.now(),
        cssUpdated: STYLE_FILE_REGEX.test(boundaryAbs) || boundaryAbs.endsWith(".mix") || boundaryAbs.endsWith(".tix"),
        ...(updateKind ? { kind: updateKind } : {}),
        ...(updateKind === "css" ? { cssContent: currentCss } : {}),
        seq: serverSeq
      };
      hmrUpdates.push(payload);
      lastPayload = payload;

      broadcast(payload);

      for (const waiter of hmrWaiters) {
        hmrWaiters.delete(waiter);
        waiter(payload);
      }
    }

    if (lastPayload) {
      return lastPayload;
    }

    const fallbackRel = "/" + path.relative(rootDir, absPath).split(path.sep).join("/");
    const fallbackPayload: HmrUpdatePayload = {
      type: "update",
      file: fallbackRel,
      timestamp: Date.now(),
      cssUpdated: false
    };
    return fallbackPayload;
  };

  // Set up event-driven coalescing watcher with zero idle reads
  const watcher = createFileWatcher(rootDir, (event) => {
    if (event.type === "delete") {
      moduleCache.delete(event.path);
      plugin.invalidate(event.path);
      moduleGraph.removeNode(event.path);
    } else {
      notifyFileChange(event.path, event.content);
    }
  }, { coalesceMs: 50, maxCoalesceMs: 300 });

  const devToken = createDevToken();
  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url ?? "/", `http://${host}`);
    const decodedPath = safeDecodePathname(urlObj.pathname);
    if (decodedPath === null) {
      sendBadRequest(res);
      return;
    }
    const pathname: string = decodedPath;
    // Every route reads project files, so the whole dev server answers only
    // to Host names that reach this machine directly (no DNS rebinding).
    if (!isTrustedDevHost(req.headers.host, host)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("403 Forbidden: this Host name is not served by the dev server");
      return;
    }
    // --cors opens the module graph to other origins; it must never open the
    // dev-only endpoints, which read sources and launch the editor.
    if (options.cors && !pathname.startsWith("/__mix/")) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "*");
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }
    }

    const send = (status: number, type: string, body: string): void => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
      res.end(body);
    };
    const sendJs = (body: string): void => send(200, "application/javascript; charset=utf-8", body);
    if (handleDevErrorEndpoint(req, res, urlObj, rootDir, sourceMapCache, options.editor, { host, token: devToken })) return;

    // 1. SSE HMR stream
    if (pathname === "/__mix_hmr") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      const initialPayload = JSON.stringify({ type: "connected", serverId, seq: serverSeq });
      res.write(`: connected\ndata: ${initialPayload}\n\n`);
      sseClients.add(res);
      req.on("close", () => { sseClients.delete(res); });
      return;
    }

    // 1b. HMR confirmation ack (POST /__mix_hmr/ack)
    if (pathname === "/__mix_hmr/ack" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk: Buffer) => { body += chunk.toString(); });
      req.on("end", () => {
        try {
          const parsed = JSON.parse(body) as { seq: number; ok: boolean; durationMs: number };
          for (const waiter of Array.from(ackWaiters)) {
            ackWaiters.delete(waiter);
            waiter(parsed);
          }
        } catch { /* ignore malformed ack */ }
        res.writeHead(204);
        res.end();
      });
      return;
    }

    // 2. HMR client runtime script
    if (pathname === "/@dotmix/hmr-client.js") {
      sendJs(HMR_CLIENT_SOURCE);
      return;
    }

    // 3. Bare @dotmix/* module resolution (/@modules/@dotmix/...)
    if (pathname.startsWith("/@modules/")) {
      const sub = pathname.slice("/@modules/".length);
      const resolvedFile = resolveMixModuleFile(sub, rootDir);
      if (resolvedFile && /\.m?js$/i.test(resolvedFile) && fs.existsSync(resolvedFile)) {
        const rawJs = fs.readFileSync(resolvedFile, "utf-8");
        const rewrittenJs = rewriteModuleImportsForDev(rawJs, null, rootDir, moduleGraph);
        sendJs(rewrittenJs);
        return;
      }
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`Module not found: ${pathname}`);
      return;
    }

    // 4. Virtual CSS modules (?mix-css=1 or ?mix-css=1&scoped=1) loaded via @dotmix/vite-plugin
    if (urlObj.searchParams.has("mix-css")) {
      const targetAbs = normalizeDriveLetter(path.normalize(path.resolve(rootDir, pathname.replace(/^\/+/, ""))));
      if (!isPathInside(rootDir, targetAbs) || !/\.(mix|tix)$/i.test(targetAbs)) {
        send(403, "text/plain; charset=utf-8", "403 Forbidden");
        return;
      }
      const wantScoped = urlObj.searchParams.get("scoped") === "1";
      const resolvedId = plugin.resolveId(`${targetAbs}?mix-css=1${wantScoped ? "&scoped=1" : ""}`);
      let css: string | null = null;
      let cssError: DevErrorInfo | null = null;
      try {
        try {
          css = resolvedId ? plugin.load(resolvedId) : null;
        } catch {
          // Not transformed yet: compile on demand below instead of
          // surfacing the plugin's not-yet-transformed error.
          css = null;
        }
        if (css === null && fs.existsSync(targetAbs)) {
          const src = fs.readFileSync(targetAbs, "utf-8");
          plugin.transform(src, targetAbs);
          css = resolvedId ? plugin.load(resolvedId) : "";
        }
      } catch (err: unknown) {
        // Surface virtual-CSS compile errors via the overlay instead of
        // silently serving empty CSS.
        css = "";
        cssError = toDevErrorPayload(err, pathname, rootDir);
        broadcastError(cssError, targetAbs);
      }
      let jsPayload = createStyleInjectorJs(pathname, css ?? "");
      if (cssError) {
        jsPayload += `if (typeof window !== "undefined" && typeof window.__mix_show_error === "function") window.__mix_show_error(${JSON.stringify(cssError)});\n`;
      }
      sendJs(jsPayload);
      return;
    }

    // 5. Project source / static files
    if (pathname !== "/" && pathname !== "/index.html") {
      const candidateBase = normalizeDriveLetter(path.normalize(path.resolve(rootDir, pathname.replace(/^\/+/, ""))));
      if (isPathInside(rootDir, candidateBase)) {
        const resolvedFile = resolveDevSourceFile(candidateBase);

        if (resolvedFile && isPathInside(rootDir, resolvedFile)) {
          try {
            if (resolvedFile.endsWith(".mix") || resolvedFile.endsWith(".tix")) {
              let jsCode = moduleCache.get(resolvedFile);
              if (jsCode === undefined) {
                jsCode = compileComponentModule(resolvedFile, fs.readFileSync(resolvedFile, "utf-8"));
                moduleCache.set(resolvedFile, jsCode);
                lastJsHashes.set(resolvedFile, jsCode);
                const resolvedCssId = plugin.resolveId(`${resolvedFile}?mix-css=1`);
                const initialCss = resolvedCssId ? (plugin.load(resolvedCssId) ?? "") : "";
                lastCssHashes.set(resolvedFile, initialCss);
              }
              sendJs(jsCode);
              return;
            }

            if (resolvedFile.endsWith(".ts") || resolvedFile.endsWith(".js")) {
              let jsCode = moduleCache.get(resolvedFile);
              if (jsCode === undefined) {
                jsCode = compileScriptModule(resolvedFile, fs.readFileSync(resolvedFile, "utf-8"));
                moduleCache.set(resolvedFile, jsCode);
              }
              sendJs(jsCode);
              return;
            }

            if (STYLE_FILE_REGEX.test(resolvedFile)) {
              const rawStyle = fs.readFileSync(resolvedFile, "utf-8");
              const pre = preprocessCss(rawStyle, { filename: resolvedFile });
              const compiled = compileCss(pre.code, {
                filename: path.basename(resolvedFile),
                scoped: false
              });
              if (urlObj.searchParams.has("import")) {
                sendJs(createStyleInjectorJs(pathname, compiled.code));
              } else {
                send(200, "text/css; charset=utf-8", compiled.code);
              }
              return;
            }
          } catch (err: unknown) {
            const info = toDevErrorPayload(err, pathname, rootDir);
            broadcastError(info, resolvedFile);
            send(500, "application/json; charset=utf-8", JSON.stringify({ error: info }));
            return;
          }
        }
      }
    }
    if (servePublicFile(res, rootDir, pathname)) return; // 5b. public/ files are served at the site root, as in mix build
    // 6. SPA Fallback: Serve index.html for root or any client route (including splat/param routes with dots like /reports/2026/perf.log or .json/.md)
    const acceptHeader = req.headers.accept ?? "";
    const isBrowserHtmlRefresh = acceptHeader.includes("text/html");
    const isDirectAssetExt = /\.(js|mjs|cjs|css|map|ico|png|jpg|jpeg|gif|webp|svg|woff|woff2|ttf|eot|wasm)$/i.test(pathname);
    if (pathname === "/" || pathname === "/index.html" || isBrowserHtmlRefresh || !isDirectAssetExt) {
      send(200, "text/html; charset=utf-8", getOrSynthesizeIndexHtml(rootDir));
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("404 Not Found");
  });

  let actualPort = requestedPort;
  await new Promise<void>((resolve, reject) => {
    function tryBind(p: number, tries: number): void {
      server.once("error", (e: NodeJS.ErrnoException) => {
        if (e.code === "EADDRINUSE" && tries > 0 && requestedPort !== 0) tryBind(p + 1, tries - 1);
        else reject(e);
      });
      actualPort = p;
      server.listen(p, host, () => resolve());
    }
    tryBind(requestedPort, 10);
  });

  const addr = server.address();
  if (typeof addr === "object" && addr) actualPort = addr.port;
  const serverUrl = `http://${host}:${actualPort}`;

  if (!options.silent) {
    console.log(`\n⚡ dotMix Dev Server at ${serverUrl} (HMR enabled)`);
  }

  const waitFor = <T,>(waiters: Set<(v: T) => void>, timeoutMs: number, label: string): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const onValue = (v: T): void => { clearTimeout(timer); waiters.delete(onValue); resolve(v); };
      const timer = setTimeout(() => {
        waiters.delete(onValue);
        reject(new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`));
      }, timeoutMs);
      waiters.add(onValue);
    });

  return {
    port: actualPort,
    host,
    url: serverUrl,
    hmrUpdates,
    notifyFileChange,
    waitForHmrUpdate: (timeoutMs = 5000) => waitFor(hmrWaiters, timeoutMs, "HMR update"),
    waitForClientAck: (timeoutMs = 5000) => waitFor(ackWaiters, timeoutMs, "client ACK"),
    async close(): Promise<void> {
      clearInterval(heartbeatTimer);
      watcher.close();
      for (const client of sseClients) { try { client.end(); } catch { /* ignore */ } }
      sseClients.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

export const startDevServer = createDevServer;
