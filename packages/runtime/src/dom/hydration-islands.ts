/**
 * @dotmix/runtime/dom/hydration-islands — Partial hydration island bootstrap for static SSG pages.
 */

import { hydrateRoot, type MountedComponent } from "./mount.js";
import type { HydrateOptions } from "./hydration.js";

export type IslandTrigger = "load" | "visible" | "idle" | "media";

export interface IslandBootstrapEntry {
  readonly id: string;
  readonly component: string;
  readonly trigger: IslandTrigger;
  readonly media?: string | undefined;
  readonly moduleUrl: string;
  readonly props: Readonly<Record<string, unknown>>;
}

export type IslandLoader = (
  moduleUrl: string,
  componentName: string
) => Promise<((props: Record<string, unknown>) => Node | readonly Node[]) | null>;

function normalizeAllowOrigins(
  allowOrigins: readonly string[] | undefined
): ReadonlySet<string> {
  const origins = new Set<string>();
  if (!allowOrigins) return origins;
  for (const entry of allowOrigins) {
    try {
      const parsed = new URL(entry);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        origins.add(parsed.origin);
      }
    } catch {
      // A malformed allowOrigins entry simply never matches.
    }
  }
  return origins;
}

function isRelativeSpecifier(specifier: string): boolean {
  let start = 0;
  while (start < specifier.length && specifier.charCodeAt(start) <= 0x20) start++;
  const trimmed = specifier.slice(start);
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return false;
  // Protocol-relative (including backslash spellings browsers normalize).
  if (/^[/\\][/\\]/.test(trimmed)) return false;
  return true;
}

/**
 * Resolves an island `data-island-module` value against the page base URL and
 * returns the absolute URL only when it is a same-origin http(s) URL, or its
 * origin was explicitly allowlisted via `allowOrigins` (CDN islands).
 * Cross-origin, protocol-relative-to-another-host, credential-bearing, and
 * non-http(s) scheme values (javascript:, data:, blob:, file:, ...) return
 * null: island markup must never be able to import arbitrary modules.
 *
 * There is no tautological origin fallback: when no page origin is known
 * (no `expectedOrigin`, no `location.origin`), only relative specifiers
 * (resolved against the supplied base) and allowlisted origins pass — an
 * absolute URL never validates against its own origin.
 */
export function resolveIslandModuleUrl(
  moduleUrl: string,
  baseUrl?: string,
  expectedOrigin?: string,
  allowOrigins?: readonly string[]
): string | null {
  if (typeof moduleUrl !== "string" || moduleUrl.trim().length === 0) {
    return null;
  }
  const base =
    baseUrl ??
    (typeof document !== "undefined" ? document.baseURI : undefined) ??
    (globalThis as { location?: { href?: string } }).location?.href;

  let resolved: URL;
  try {
    resolved = base ? new URL(moduleUrl, base) : new URL(moduleUrl);
  } catch {
    return null;
  }
  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
    return null;
  }
  if (resolved.username || resolved.password) {
    return null;
  }
  if (normalizeAllowOrigins(allowOrigins).has(resolved.origin)) {
    return resolved.href;
  }
  const origin =
    expectedOrigin ??
    (globalThis as { location?: { origin?: string } }).location?.origin;
  if (origin) {
    return origin !== "null" && resolved.origin === origin ? resolved.href : null;
  }
  // No known page origin: relative specifiers inherit the supplied base;
  // absolute/protocol-relative specifiers have nothing trustworthy to
  // compare against and are rejected.
  return isRelativeSpecifier(moduleUrl) ? resolved.href : null;
}

function defaultLoadIslandComponent(
  resolvedModuleUrl: string,
  componentName: string
): Promise<((props: Record<string, unknown>) => Node | readonly Node[]) | null> {
  return import(resolvedModuleUrl).then((mod: Record<string, unknown>) => {
    const fn = mod[componentName] ?? mod.default;
    return typeof fn === "function"
      ? (fn as (props: Record<string, unknown>) => Node | readonly Node[])
      : null;
  });
}

function parseIslandProps(el: Element): Record<string, unknown> {
  const raw = el.getAttribute("data-props");
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function waitForTrigger(
  el: Element,
  trigger: IslandTrigger,
  mediaQuery?: string
): Promise<void> {
  if (trigger === "load") {
    return Promise.resolve();
  }

  if (trigger === "idle") {
    return new Promise((resolve) => {
      const ric = (globalThis as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback;
      if (typeof ric === "function") {
        ric(() => resolve());
      } else {
        setTimeout(resolve, 50);
      }
    });
  }

  if (trigger === "media" && mediaQuery && typeof globalThis.matchMedia === "function") {
    const mql = globalThis.matchMedia(mediaQuery);
    if (mql.matches) return Promise.resolve();
    return new Promise((resolve) => {
      const onChange = (ev: MediaQueryListEvent) => {
        if (ev.matches) {
          mql.removeEventListener("change", onChange);
          resolve();
        }
      };
      mql.addEventListener("change", onChange);
    });
  }

  if (trigger === "visible" && typeof IntersectionObserver === "function") {
    return new Promise((resolve) => {
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          resolve();
        }
      });
      observer.observe(el);
    });
  }

  return Promise.resolve();
}

export interface HydrateIslandsOptions extends HydrateOptions {
  readonly loader?: IslandLoader | undefined;
  /**
   * Additional origins island modules may be loaded from (e.g. a CDN:
   * `["https://cdn.example.com"]`). Opt-in only; by default islands must be
   * same-origin. Entries are matched by exact origin, http(s) only.
   */
  readonly allowOrigins?: readonly string[] | undefined;
}

export async function hydrateIslands(
  root: ParentNode | undefined = typeof document !== "undefined" ? document : undefined,
  options?: HydrateIslandsOptions
): Promise<readonly MountedComponent[]> {
  if (!root) return [];
  const islandElements = Array.from(root.querySelectorAll("mix-island[data-island-module]"));
  if (islandElements.length === 0) return [];

  const customLoader = options?.loader;
  const mounted: MountedComponent[] = [];

  await Promise.all(
    islandElements.map(async (el) => {
      const moduleUrl = el.getAttribute("data-island-module");
      const componentName = el.getAttribute("data-component") ?? "default";
      const triggerAttr = (el.getAttribute("data-hydrate") ?? "idle") as IslandTrigger;
      const media = el.getAttribute("data-media") ?? undefined;
      if (!moduleUrl) return;

      // Same-origin/scheme validation before any loader (custom or default)
      // sees the URL. A rejected island is skipped, never imported, and the
      // rejection is warned about instead of silently not hydrating.
      const ownerDocument = el.ownerDocument;
      const resolvedModuleUrl = resolveIslandModuleUrl(
        moduleUrl,
        ownerDocument?.baseURI,
        ownerDocument?.location?.origin ??
          (globalThis as { location?: { origin?: string } }).location?.origin,
        options?.allowOrigins
      );
      if (!resolvedModuleUrl) {
        console.warn(
          `[dotMix] Island module "${moduleUrl}" was rejected: island modules must be ` +
            "same-origin http(s) URLs (pass allowOrigins to hydrateIslands() to allow a CDN origin). " +
            "The island was not hydrated."
        );
        return;
      }

      await waitForTrigger(el, triggerAttr, media);
      // Custom loaders receive the original specifier as written in markup
      // (import maps / bare specifiers keep working); the default loader
      // imports the validated absolute URL.
      const ComponentFn = customLoader
        ? await customLoader(moduleUrl, componentName)
        : await defaultLoadIslandComponent(resolvedModuleUrl, componentName);
      if (!ComponentFn) return;
      const props = parseIslandProps(el);
      const handle = hydrateRoot(ComponentFn, el, props, options);
      el.setAttribute("data-hydrated", "true");
      mounted.push(handle);
    })
  );

  return mounted;
}
