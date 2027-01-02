/**
 * @dotmix/cli/dev-errors — Dev server endpoints for source-mapped code frames (`/__mix/frame`)
 * and editor launching (`/__mix/open-in-editor`) per D-189 E1.
 */

import fs from "node:fs";
import path from "node:path";
import type http from "node:http";
import { spawn } from "node:child_process";
import type { URL } from "node:url";
import type { SourceMapV3 } from "@dotmix/compiler-semantic";
import { normalizeDriveLetter } from "./normalize-path.js";
import { isCrossSiteRequest, isTrustedDevHost, safeDecodePathname } from "./request-guard.js";

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeVlqSegment(segment: string): number[] {
  const values: number[] = [];
  let idx = 0;
  while (idx < segment.length) {
    let result = 0;
    let shift = 0;
    let cont = true;
    while (cont && idx < segment.length) {
      const digit = B64_CHARS.indexOf(segment[idx++]!);
      if (digit === -1) return values;
      cont = (digit & 32) !== 0;
      result += (digit & 31) << shift;
      shift += 5;
    }
    const isNeg = (result & 1) === 1;
    const magnitude = result >> 1;
    values.push(isNeg ? -magnitude : magnitude);
  }
  return values;
}

/**
 * Decodes a SourceMapV3 `mappings` string to locate the closest original (1-based) line & column
 * on the EXACT generated (1-based) line. Returns `null` if the exact generated line has no mapped segments.
 */
export function decodeSourceMapPosition(
  map: SourceMapV3,
  genLine: number,
  genCol: number
): { line: number; column: number } | null {
  if (!map.mappings || genLine < 1) return null;
  const groups = map.mappings.split(";");
  const targetLineIdx = genLine - 1;
  if (targetLineIdx >= groups.length) return null;
  const targetColIdx = Math.max(0, genCol - 1);

  let origLine = 0;
  let origCol = 0;
  let bestMatch: { line: number; column: number; dist: number; genCol: number } | null = null;

  for (let lineIdx = 0; lineIdx <= targetLineIdx; lineIdx++) {
    const group = groups[lineIdx]!;
    if (!group) continue;
    let currentGenCol = 0;
    const segments = group.split(",");
    for (const seg of segments) {
      if (!seg) continue;
      const fields = decodeVlqSegment(seg);
      if (fields.length < 1) continue;
      currentGenCol += fields[0]!;
      if (fields.length >= 4) {
        origLine += fields[2]!;
        origCol += fields[3]!;
        if (lineIdx === targetLineIdx) {
          const dist = Math.abs(currentGenCol - targetColIdx);
          const candidate = { line: origLine + 1, column: origCol + 1, dist, genCol: currentGenCol };
          if (
            !bestMatch ||
            dist < bestMatch.dist ||
            (dist === bestMatch.dist && currentGenCol <= targetColIdx && bestMatch.genCol > targetColIdx)
          ) {
            bestMatch = candidate;
          }
        }
      }
    }
  }

  return bestMatch ? { line: bestMatch.line, column: bestMatch.column } : null;
}

type SafeFileResult =
  | { readonly status: "ok"; readonly absPath: string; readonly relPath: string }
  | { readonly status: "forbidden" }
  | { readonly status: "not_found" };

/**
 * Extensions of the files the dev server compiles or serves as modules. The
 * frame endpoint shows source code for error overlays only; it must never
 * become a way to read arbitrary project files such as `.env`.
 */
const FRAME_SOURCE_EXTENSIONS = new Set([
  ".tix", ".mix", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs",
  ".css", ".scss", ".sass", ".less", ".styl", ".stylus"
]);

/**
 * True when the frame endpoint may show this file: a module the dev server
 * compiled (it has a source map), or a source file by extension that sits
 * outside node_modules and outside any dot-folder and is not a dotfile.
 */
function isFrameableSource(relPath: string, absPath: string, sourceMapCache: ReadonlyMap<string, SourceMapV3>): boolean {
  if (sourceMapCache.has(absPath)) return true;
  const segments = relPath.split("/");
  if (segments.some((segment) => segment.startsWith(".") || segment === "node_modules")) return false;
  return FRAME_SOURCE_EXTENSIONS.has(path.extname(relPath).toLowerCase());
}

function resolveSafeProjectFile(rootDir: string, rawFile: string): SafeFileResult {
  if (!rawFile) return { status: "not_found" };
  const cleaned = rawFile
    .split("?")[0]!
    .replace(/\\/g, "/")
    .replace(/^https?:\/\/[^/]+/, "")
    .replace(/^\/+/, "");
  const normRoot = normalizeDriveLetter(path.resolve(rootDir));
  const candidate = normalizeDriveLetter(path.resolve(normRoot, cleaned));
  const rel = path.relative(normRoot, candidate);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return { status: "forbidden" };
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
    return { status: "not_found" };
  }
  return { status: "ok", absPath: candidate, relPath: rel.split(path.sep).join("/") };
}

export interface CodeFrameLine {
  readonly num: number;
  readonly text: string;
  readonly active: boolean;
}

export interface CodeFrameResponse {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly lines: readonly CodeFrameLine[];
}

export function buildSourceCodeFrame(
  filePath: string,
  relPath: string,
  line: number,
  column: number,
  totalWindow: number = 7
): CodeFrameResponse {
  const allLines = fs.readFileSync(filePath, "utf-8").split(/\r?\n/);
  const clamped = Math.max(1, Math.min(allLines.length, line));
  let start = Math.max(1, clamped - Math.floor(totalWindow / 2));
  const end = Math.min(allLines.length, start + totalWindow - 1);
  if (end - start + 1 < totalWindow) start = Math.max(1, end - totalWindow + 1);
  const lines: CodeFrameLine[] = [];
  for (let ln = start; ln <= end; ln++) {
    lines.push({ num: ln, text: allLines[ln - 1] ?? "", active: ln === clamped });
  }
  return { file: relPath, line: clamped, column: Math.max(1, column), lines };
}

function launchEditor(editorSetting: string | undefined, absPath: string, line: number, col: number): { editor: string; target: string } {
  const env = process.env;
  const parts = (editorSetting || env.MIX_EDITOR || env.VISUAL || env.EDITOR || "code")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const bin = parts[0] || "code";
  const baseName = path.basename(bin).toLowerCase().replace(/\.(cmd|exe|bat)$/i, "");
  const target = `${absPath}:${line}:${col}`;
  const isVsCode = ["code", "code-insiders", "cursor", "codium"].includes(baseName);
  const args = [
    ...parts.slice(1),
    ...(isVsCode ? ["-g", target] : ["vim", "nvim", "nano"].includes(baseName) ? [`+${line}`, absPath] : [target]),
  ];

  try {
    const child = spawn(bin, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      shell: process.platform === "win32" && isVsCode && baseName !== "codium"
    });
    child.on("error", () => { /* Ignore missing editor binary */ });
    child.unref();
  } catch {
    // Ignore spawn failure when editor is unavailable
  }
  return { editor: bin, target };
}

export function appendInlineDevSourceMap(
  code: string,
  map: SourceMapV3 | undefined,
  relSourcePath: string,
  sourceText: string
): { readonly code: string; readonly map?: SourceMapV3 | undefined } {
  if (!map) return { code };
  const relOutFile = relSourcePath.endsWith(".js") ? relSourcePath : `${relSourcePath}.js`;
  const enriched: SourceMapV3 = {
    ...map,
    file: relOutFile,
    sources: [relSourcePath],
    sourcesContent: [sourceText]
  };
  const b64 = Buffer.from(JSON.stringify(enriched), "utf-8").toString("base64");
  const cleanCode = code.replace(/\r?\n\/\/# sourceMappingURL=[^\r\n]*\s*$/, "");
  return {
    code: `${cleanCode}\n//# sourceMappingURL=data:application/json;base64,${b64}\n`,
    map: enriched
  };
}

/** Who may use the dev-only `/__mix/*` endpoints. */
export interface DevEndpointGuard {
  /** The host the dev server was started with. */
  readonly host: string;
  /** Random per-server token required by state-changing endpoints. */
  readonly token: string;
}

export const DEV_TOKEN_HEADER = "x-mix-dev-token";

export function handleDevErrorEndpoint(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  urlObj: URL,
  rootDir: string,
  sourceMapCache: ReadonlyMap<string, SourceMapV3>,
  editorSetting: string | undefined,
  guard: DevEndpointGuard
): boolean {
  const pathname = safeDecodePathname(urlObj.pathname);
  if (pathname === null || !pathname.startsWith("/__mix/")) return false;
  const sendJson = (status: number, body: unknown): void => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(body));
  };

  // These endpoints read project sources and start programs, so only the
  // page served by this dev server may use them: never another site, and
  // never a page that reached us through a rebound DNS name.
  if (!isTrustedDevHost(req.headers.host, guard.host) || isCrossSiteRequest(req)) {
    sendJson(403, { error: "Dev endpoints are only available to the page served by this dev server" });
    return true;
  }

  if (pathname === "/__mix/token" && req.method === "GET") {
    sendJson(200, { token: guard.token });
    return true;
  }

  if (pathname === "/__mix/frame" && req.method === "GET") {
    const fileParam = urlObj.searchParams.get("file") ?? "";
    const lineParam = parseInt(urlObj.searchParams.get("line") ?? "1", 10) || 1;
    const colParam = parseInt(urlObj.searchParams.get("col") ?? "1", 10) || 1;
    const isGenerated = urlObj.searchParams.get("generated") === "1";

    const resolved = resolveSafeProjectFile(rootDir, fileParam);
    if (resolved.status !== "ok") {
      const code = resolved.status === "forbidden" ? 403 : 404;
      sendJson(code, { error: code === 403 ? "Path outside project root" : "File not found in project root" });
      return true;
    }
    if (!isFrameableSource(resolved.relPath, resolved.absPath, sourceMapCache)) {
      sendJson(403, { error: "Only module source files can be shown in a code frame" });
      return true;
    }

    let finalLine = lineParam;
    let finalCol = colParam;
    if (isGenerated) {
      const map = sourceMapCache.get(resolved.absPath);
      const mapped = map ? decodeSourceMapPosition(map, lineParam, colParam) : null;
      if (!mapped) {
        sendJson(200, { unavailable: true, file: resolved.relPath, line: lineParam, column: colParam, lines: [] });
        return true;
      }
      finalLine = mapped.line;
      finalCol = mapped.column;
    }

    const frame = buildSourceCodeFrame(resolved.absPath, resolved.relPath, finalLine, finalCol, 7);
    sendJson(200, frame);
    return true;
  }

  if (pathname === "/__mix/open-in-editor") {
    const respond = (fileParam: string, lineParam: number, colParam: number): void => {
      const resolved = resolveSafeProjectFile(rootDir, fileParam);
      if (resolved.status !== "ok") {
        const code = resolved.status === "forbidden" ? 403 : 404;
        sendJson(code, { ok: false, error: code === 403 ? "Path outside project root" : "File not found in project root" });
        return;
      }
      const launched = launchEditor(editorSetting, resolved.absPath, lineParam, colParam);
      sendJson(200, { ok: true, ...launched });
    };

    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      sendJson(405, { ok: false, error: "open-in-editor only accepts POST" });
      return true;
    }
    if (req.headers[DEV_TOKEN_HEADER] !== guard.token) {
      sendJson(403, { ok: false, error: "Missing or wrong dev token" });
      return true;
    }
    let body = "";
    req.on("data", (chunk: Buffer) => { body += chunk.toString(); });
    req.on("end", () => {
      try {
        const parsed = JSON.parse(body) as { file?: string; line?: number; column?: number };
        respond(parsed.file ?? "", Number(parsed.line) || 1, Number(parsed.column) || 1);
      } catch {
        sendJson(400, { ok: false, error: "Invalid JSON payload" });
      }
    });
    return true;
  }

  if (pathname.startsWith("/__mix/")) {
    sendJson(404, { error: "Unknown dev endpoint" });
    return true;
  }

  return false;
}

// --- Dev-overlay error payload normalization (span.file attribution) ---

export interface DevErrorInfo {
  readonly code: string;
  readonly message: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly frame: string;
}

type SpanLike = { file?: unknown; start?: { line?: unknown; column?: unknown } | null };
interface DiagnosticLike {
  code?: unknown;
  message?: unknown;
  span?: SpanLike | null;
  frame?: unknown;
  diagnostic?: DiagnosticLike | null;
}

const isPos = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 1;

function validStart(span: SpanLike | null | undefined): { line: number; column: number } | null {
  const start = span?.start;
  if (!start || !isPos(start.line) || !isPos(start.column)) return null;
  return { line: Math.floor(start.line), column: Math.floor(start.column) };
}

/** Maps a span file to the web path the overlay/frame endpoint understands. */
function resolveSpanFile(spanFile: unknown, fallback: string, rootDir: string): string {
  if (typeof spanFile !== "string" || !spanFile) return fallback;
  const file = spanFile.replace(/\\/g, "/");
  const root = normalizeDriveLetter(path.resolve(rootDir)).replace(/\\/g, "/");
  if (/^[A-Za-z]:\//.test(file) || file.startsWith("/")) {
    // Resolve the span file the same way as the root: on Windows a drive-less "/proj/x" becomes
    // "D:/proj/x" like the root does, and the drive letter gets one casing on both sides.
    const absolute = normalizeDriveLetter(path.resolve(spanFile)).replace(/\\/g, "/");
    if (absolute === root) return fallback;
    if (absolute.startsWith(`${root}/`)) return absolute.slice(root.length);
    return file;
  }
  const rel = file.replace(/^\.\//, "");
  // Basename only: attribute to the boundary's directory (sibling import).
  return rel.includes("/") ? `/${rel}` : fallback.slice(0, fallback.lastIndexOf("/") + 1) + rel;
}

const str = (v: unknown): string => (typeof v === "string" && v ? v : "");

export function toDevErrorPayload(err: unknown, fallback: string, rootDir: string): DevErrorInfo {
  const outer = (err && typeof err === "object" ? err : {}) as DiagnosticLike;
  const diag = outer.diagnostic && typeof outer.diagnostic === "object" ? outer.diagnostic : outer;
  // Partial diagnostic (missing/malformed span) falls back to the outer span.
  const span = validStart(diag.span) ? diag.span : validStart(outer.span) ? outer.span : null;
  const start = validStart(span) ?? { line: 1, column: 1 };
  const code = str(diag.code) || str(outer.code) || "MIX_COMPILE_ERROR";
  const prefix = `[${code}] `;
  let message = str(diag.message) || str(outer.message) || String(err);
  if (message.startsWith(prefix)) message = message.slice(prefix.length);
  const frame = str(outer.frame) || str(diag.frame);
  return {
    code,
    message,
    file: resolveSpanFile(span?.file, fallback, rootDir),
    line: start.line,
    column: start.column,
    frame: frame === message || frame === prefix + message ? "" : frame,
  };
}

export function devErrorKey(info: DevErrorInfo): string {
  return [info.code, info.file, info.line, info.column, info.message].join("|");
}
