/**
 * @dotmix/cli/request-guard — request checks shared by the dev and preview
 * servers: safe percent-decoding of the request path, containment of a
 * resolved file inside a root folder, and the origin checks for the dev-only
 * `/__mix/*` endpoints.
 */

import path from "node:path";
import { randomBytes } from "node:crypto";
import type http from "node:http";

/**
 * Percent-decodes a URL path. Returns `null` for a malformed escape such as
 * `/%E0%A4%A` instead of throwing: an uncaught URIError inside a request
 * handler would bring the whole server process down.
 */
export function safeDecodePathname(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/** Answers a request whose path could not be decoded. */
export function sendBadRequest(res: http.ServerResponse): void {
  res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end("400 Bad Request");
}

/**
 * True when `candidate` is `root` itself or lies inside it. A plain
 * `startsWith(root)` would also accept a sibling such as `/srv/app-old` for
 * the root `/srv/app`.
 */
export function isPathInside(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  if (rel === "") return true;
  return !rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel);
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

function hostnameOf(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end === -1 ? trimmed : trimmed.slice(0, end + 1);
  }
  const colon = trimmed.lastIndexOf(":");
  return colon === -1 ? trimmed : trimmed.slice(0, colon);
}

/**
 * Accepts a Host header that names the machine directly: a loopback name,
 * an IP literal, or the host the server was started with. Any other name is
 * refused, which stops a DNS-rebinding page (attacker.example resolving to
 * 127.0.0.1) from reading the dev-only endpoints.
 */
export function isTrustedDevHost(hostHeader: string | undefined, configuredHost: string): boolean {
  if (!hostHeader) return false;
  const name = hostnameOf(hostHeader);
  if (LOOPBACK_HOSTS.has(name)) return true;
  if (IPV4_RE.test(name) || name.startsWith("[")) return true;
  const configured = configuredHost.trim().toLowerCase();
  return configured !== "" && name === configured;
}

/**
 * True when the browser reports that another site sent the request. Old
 * clients send no Sec-Fetch-Site header; they are still held to the Host and
 * token checks.
 */
export function isCrossSiteRequest(req: http.IncomingMessage): boolean {
  const site = req.headers["sec-fetch-site"];
  return site === "cross-site" || site === "same-site";
}

/** A random per-server token for state-changing dev endpoints. */
export function createDevToken(): string {
  return randomBytes(24).toString("hex");
}
