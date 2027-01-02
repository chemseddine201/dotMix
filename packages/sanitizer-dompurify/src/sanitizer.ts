/**
 * @dotmix/sanitizer-dompurify/sanitizer — Production HTML SanitizerProvider implementation.
 *
 * `dompurify` is an OPTIONAL peer dependency and is never statically
 * imported: importing this package (allowlist-only use, or with an explicit
 * `{ dompurify }` instance) must not fail module resolution when dompurify
 * is not installed. Without an explicit instance, the peer is resolved
 * lazily at sanitize time (Node `createRequire`); in browser/bundler
 * setups, pass an explicit instance (`import DOMPurify from "dompurify"`).
 * There is no regex fallback: without a usable purifier, sanitizing throws
 * (fail-closed).
 */

import { parseSrcsetCandidates, formatSrcsetCandidates, type SanitizerProvider } from "@dotmix/runtime/security";
import { type SanitizerContext } from "@dotmix/runtime";
import {
  DEFAULT_ALLOWED_TAGS,
  DROP_SUBTREE_TAGS,
  DEFAULT_ALLOWED_ATTRS,
  URL_ATTRS,
  decodeHtmlEntitiesForUrlCheck,
  isSafeSanitizedUrl,
  sanitizeStyleAttribute
} from "./allowlists.js";

/** Minimal structural view of a DOM node returned by DOMPurify. */
export interface SanitizedDomNode {
  readonly nodeType: number;
  readonly ownerDocument?: {
    createElement(tag: string): {
      appendChild(node: unknown): unknown;
      innerHTML: string;
    };
  } | null;
  readonly innerHTML?: string;
}

export interface DomPurifyLike {
  sanitize(
    dirty: string,
    config?: Record<string, unknown>
  ): string | { toString(): string } | SanitizedDomNode;
}

export interface DomPurifySanitizerOptions {
  /**
   * Optional explicit DOMPurify instance, e.g.
   * `createDomPurifySanitizer({ dompurify: DOMPurify })` in a browser
   * bundle, or `createDOMPurify(jsdomWindow)` for SSR. When omitted, the
   * optional `dompurify` peer is resolved lazily in Node and bound to the
   * current window. A global lookalike is never trusted, and there is no
   * regex fallback: without a supported DOMPurify instance, sanitizing
   * throws (fail-closed).
   */
  dompurify?: DomPurifyLike | undefined;
  /**
   * Optional additional tags to permit beyond the default safe HTML allowlist.
   * Active-content tags (iframe/object/embed/script/...) are still dropped
   * by the second-pass tree filter even when listed here.
   */
  allowedTags?: readonly string[] | undefined;
  /**
   * Optional additional attributes to permit beyond the default safe attribute allowlist.
   */
  allowedAttributes?: readonly string[] | undefined;
}

export type DomPurifyOptions = DomPurifySanitizerOptions;

export function sanitizeDomTree(
  root: Node,
  allowedTags: ReadonlySet<string>,
  allowedAttrs: ReadonlySet<string>
): void {
  const children = Array.from(root.childNodes);
  for (const child of children) {
    if (child.nodeType === 8 /* Comment */) {
      root.removeChild(child);
      continue;
    }

    if (child.nodeType === 1 /* Element */) {
      const el = child as Element;
      const tag = el.tagName.toLowerCase();

      if (DROP_SUBTREE_TAGS.has(tag)) {
        root.removeChild(el);
        continue;
      }

      if (!allowedTags.has(tag)) {
        // Unwrap disallowed non-active container tags after sanitizing their children
        sanitizeDomTree(el, allowedTags, allowedAttrs);
        while (el.firstChild) {
          root.insertBefore(el.firstChild, el);
        }
        root.removeChild(el);
        continue;
      }

      // Sanitize attributes on allowed element
      const attrNames = el.getAttributeNames
        ? el.getAttributeNames()
        : Array.from(el.attributes).map((a) => a.name);
      for (const rawAttrName of attrNames) {
        const attrName = rawAttrName.toLowerCase();
        const attrVal = el.getAttribute(rawAttrName) ?? "";

        // Unconditionally strip all event handler attributes (`on*`)
        if (attrName.startsWith("on") || attrName === "srcdoc") {
          el.removeAttribute(rawAttrName);
          continue;
        }

        const isDataOrAria =
          attrName.startsWith("data-") || attrName.startsWith("aria-");
        if (!isDataOrAria && !allowedAttrs.has(attrName)) {
          el.removeAttribute(rawAttrName);
          continue;
        }

        if (URL_ATTRS.has(attrName)) {
          if (!isSafeSanitizedUrl(attrVal)) {
            el.removeAttribute(rawAttrName);
            continue;
          }
        } else if (attrName === "srcset") {
          try {
            const candidates = parseSrcsetCandidates(
              decodeHtmlEntitiesForUrlCheck(attrVal)
            ).filter((c) => isSafeSanitizedUrl(c.url));
            if (candidates.length === 0) {
              el.removeAttribute(rawAttrName);
            } else {
              el.setAttribute(rawAttrName, formatSrcsetCandidates(candidates));
            }
          } catch {
            el.removeAttribute(rawAttrName);
          }
          continue;
        } else if (attrName === "style") {
          const cleanStyle = sanitizeStyleAttribute(attrVal);
          if (cleanStyle === null) {
            el.removeAttribute(rawAttrName);
          } else {
            el.setAttribute(rawAttrName, cleanStyle);
          }
          continue;
        }
      }

      // target=_blank must not get window.opener access (reverse tabnabbing).
      if (el.getAttribute("target")?.trim().toLowerCase() === "_blank") {
        const rel = new Set((el.getAttribute("rel") ?? "").split(/\s+/).filter(Boolean));
        rel.add("noopener");
        rel.add("noreferrer");
        el.setAttribute("rel", [...rel].join(" "));
      }

      sanitizeDomTree(el, allowedTags, allowedAttrs);
    }
  }
}

type PurifierInstance = DomPurifyLike & { readonly isSupported?: boolean };

interface PurifierFactory {
  (window: unknown): PurifierInstance;
  readonly sanitize?: DomPurifyLike["sanitize"];
  readonly isSupported?: boolean;
}

const purifiersByWindow = new WeakMap<object, PurifierInstance>();

function failClosed(reason: string): Error {
  return new Error(
    `DOMPurify sanitizer unavailable (${reason}); refusing to sanitize ` +
      "without DOMPurify (fail-closed). Install the optional dompurify peer " +
      "or pass { dompurify } backed by a real DOM window."
  );
}

function assertUsablePurifier(
  purifier: PurifierInstance | null | undefined
): PurifierInstance {
  if (
    !purifier ||
    typeof purifier.sanitize !== "function" ||
    purifier.isSupported === false
  ) {
    throw failClosed("no supported DOMPurify instance");
  }
  return purifier;
}

let cachedPeer: PurifierFactory | null | undefined;

/**
 * Lazily resolves the optional `dompurify` peer in Node without a static
 * import, so module resolution never breaks for allowlist-only or
 * explicit-instance users when the peer is absent. Null when unloadable
 * (not installed, or a non-Node runtime).
 */
function loadPeer(): PurifierFactory | null {
  if (cachedPeer !== undefined) return cachedPeer;
  cachedPeer = null;
  try {
    const proc = globalThis as {
      process?: {
        getBuiltinModule?: (id: string) => {
          createRequire?: (url: string) => (id: string) => unknown;
        };
      };
    };
    const createRequire = proc.process?.getBuiltinModule?.("node:module")?.createRequire;
    if (!createRequire) return null;
    const require = createRequire(import.meta.url);
    const loaded: unknown = require("dompurify");
    const factory = ((loaded as { default?: unknown })?.default ??
      loaded) as PurifierFactory;
    if (
      typeof factory === "function" ||
      typeof (factory as PurifierInstance | null)?.sanitize === "function"
    ) {
      cachedPeer = factory;
    }
  } catch {
    // Unloadable peer: cachedPeer stays null and sanitizing fails closed.
  }
  return cachedPeer;
}

function resolvePeerPurifier(): PurifierInstance {
  const peer = loadPeer();
  if (!peer) throw failClosed("optional dompurify peer not installed");
  // Already bound to a window (browser-style instance).
  if (typeof peer.sanitize === "function" && peer.isSupported !== false) {
    return peer as PurifierInstance;
  }
  // Node/SSR factory: bind to the current window (cached per window, so a
  // swapped global window never silently keeps the old realm).
  const win: unknown =
    (globalThis as { window?: unknown }).window ??
    (typeof document !== "undefined" ? document.defaultView : undefined);
  if (win && typeof peer === "function") {
    let instance = purifiersByWindow.get(win as object);
    if (!instance) {
      instance = assertUsablePurifier(peer(win));
      purifiersByWindow.set(win as object, instance);
    }
    return instance;
  }
  throw failClosed("no DOM window to bind DOMPurify to");
}

/**
 * Creates a production `SanitizerProvider` backed by DOMPurify plus an
 * inert DOM-tree structural allowlist pass. The second pass runs on the
 * DOM fragment DOMPurify returns, so SSR (explicit DOM-backed instance, no
 * global `document`) filters tags/attributes/styles/URLs exactly like the
 * browser. Fails closed (throws) when no supported DOMPurify instance can
 * be obtained; there is no regex fallback.
 */
export function createDomPurifySanitizer(
  options: DomPurifySanitizerOptions = {}
): SanitizerProvider {
  const allowedTags = new Set(DEFAULT_ALLOWED_TAGS);
  if (options.allowedTags) {
    for (const t of options.allowedTags) allowedTags.add(t.toLowerCase());
  }

  const allowedAttrs = new Set(DEFAULT_ALLOWED_ATTRS);
  if (options.allowedAttributes) {
    for (const a of options.allowedAttributes) allowedAttrs.add(a.toLowerCase());
  }

  // Cache allowlist arrays + config at creation: no per-call spreads of
  // ~200 entries on attacker-sized input.
  const config: Record<string, unknown> = {
    RETURN_TRUSTED_TYPE: false,
    // Fragment input: without FORCE_BODY, DOMPurify's body parsing can
    // unwrap the first top-level element (e.g. a leading <p> or <table>).
    FORCE_BODY: true,
    // Return a DOM fragment so the second-pass tree filter always runs,
    // including SSR without a global document (parity with the browser).
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [...allowedTags],
    ALLOWED_ATTR: [...allowedAttrs]
  };

  const explicitPurifier =
    options.dompurify !== undefined
      ? assertUsablePurifier(options.dompurify)
      : undefined;

  return Object.freeze({
    sanitizeHtml(raw: string, _context?: SanitizerContext): string {
      if (typeof raw !== "string" || raw.length === 0) {
        return "";
      }

      // 1. DOMPurify (explicit instance or lazily resolved peer) — throws
      //    fail-closed if unavailable.
      const purified: unknown = (explicitPurifier ?? resolvePeerPurifier()).sanitize(
        raw,
        config
      );
      if (purified === null || purified === undefined) {
        throw new Error("DOMPurify sanitize() returned no output; refusing HTML.");
      }

      // 2. Second-pass structural allowlist on the returned DOM. This is
      //    what makes SSR output identical to browser output, and it also
      //    verifies explicit-purifier output instead of trusting it.
      if (
        typeof purified === "object" &&
        typeof (purified as SanitizedDomNode).nodeType === "number"
      ) {
        const node = purified as SanitizedDomNode;
        sanitizeDomTree(node as unknown as Node, allowedTags, allowedAttrs);
        if (node.nodeType === 1 && typeof node.innerHTML === "string") {
          return node.innerHTML;
        }
        const ownerDocument = node.ownerDocument;
        if (ownerDocument && typeof ownerDocument.createElement === "function") {
          const holder = ownerDocument.createElement("div");
          holder.appendChild(node);
          return holder.innerHTML;
        }
        throw failClosed("DOM node without owner document");
      }

      // String-returning purifier (does not honor RETURN_DOM_FRAGMENT):
      // second-pass via an inert <template> when a document exists. Without
      // a document the output cannot be verified: refuse it (fail-closed).
      if (
        typeof document !== "undefined" &&
        typeof document.createElement === "function"
      ) {
        const template = document.createElement("template") as HTMLTemplateElement;
        template.innerHTML = String(purified);
        sanitizeDomTree(template.content ?? template, allowedTags, allowedAttrs);
        return template.innerHTML;
      }
      throw failClosed("string output with no document for second-pass filtering");
    }
  });
}

export const domPurifySanitizer: SanitizerProvider = createDomPurifySanitizer();

export function sanitizeHtml(raw: string, context?: SanitizerContext): string {
  return domPurifySanitizer.sanitizeHtml(raw, context);
}
