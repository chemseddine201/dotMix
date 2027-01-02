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

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** The host name of a Host header: `[::1]:5173` -> `::1`, `Example.test:80` -> `example.test`. */
export function hostnameOf(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end === -1 ? trimmed : trimmed.slice(1, end);
  }
  // A bare IPv6 literal (a configured host such as "::") has several colons
  // and no port; a Host header always brackets IPv6.
  if ((trimmed.match(/:/g) ?? []).length > 1) return trimmed;
  const colon = trimmed.lastIndexOf(":");
  const name = colon === -1 ? trimmed : trimmed.slice(0, colon);
  return name.endsWith(".") ? name.slice(0, -1) : name;
}

function ipv4Octets(name: string): number[] | null {
  const match = IPV4_RE.exec(name);
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  return octets.every((o) => o <= 255) ? octets : null;
}

/** 127.0.0.0/8, ::1, localhost and *.localhost. */
export function isLoopbackHost(name: string): boolean {
  if (name === "localhost" || name.endsWith(".localhost") || name === "::1") return true;
  const v4 = ipv4Octets(name);
  return v4 !== null && v4[0] === 127;
}

/** RFC 1918, link-local and IPv6 unique-local / link-local addresses. */
export function isPrivateNetworkHost(name: string): boolean {
  const v4 = ipv4Octets(name);
  if (v4 !== null) {
    const [a, b] = v4 as [number, number, number, number];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return /^f[cd][0-9a-f]{2}:/.test(name) || /^fe[89ab][0-9a-f]:/.test(name);
}

function isWildcardBind(name: string): boolean {
  return name === "0.0.0.0" || name === "::" || name === "";
}

/**
 * Accepts a Host header only for names that reach this machine directly:
 *
 * - loopback names and addresses, always;
 * - the exact host the server was started with (`--host dev.box`);
 * - a private-network IP (10/8, 172.16/12, 192.168/16, link-local, IPv6
 *   ULA) when the server listens beyond loopback (`--host 0.0.0.0` or a
 *   private address), so a phone on the same LAN can open it.
 *
 * Any other name, and any public IP, is refused. That stops DNS rebinding
 * (attacker.example resolving to 127.0.0.1) from reading the dev server.
 */
export function isTrustedDevHost(hostHeader: string | undefined, configuredHost: string): boolean {
  if (!hostHeader) return false;
  const name = hostnameOf(hostHeader);
  if (name === "") return false;
  if (isLoopbackHost(name)) return true;
  const configured = hostnameOf(configuredHost);
  if (configured !== "" && name === configured) return true;
  const listensOnLan = isWildcardBind(configured) || isPrivateNetworkHost(configured);
  return listensOnLan && isPrivateNetworkHost(name);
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
