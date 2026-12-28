/**
 * @dotmix/sanitizer-dompurify/sanitizer — Production HTML SanitizerProvider implementation.
 */

import DOMPurify from "dompurify";
import {
  parseSrcsetCandidates,
  formatSrcsetCandidates,
  type SanitizerProvider,
  type SanitizerContext
} from "@dotmix/runtime";
import {
  DEFAULT_ALLOWED_TAGS,
  DROP_SUBTREE_TAGS,
  DEFAULT_ALLOWED_ATTRS,
  URL_ATTRS,
  decodeHtmlEntitiesForUrlCheck,
  isSafeSanitizedUrl,
  sanitizeStyleAttribute
} from "./allowlists.js";

export interface DomPurifyLike {
  sanitize(
    dirty: string,
    config?: Record<string, unknown>
  ): string | { toString(): string };
}

export interface DomPurifySanitizerOptions {
  /**
   * Optional explicit DOMPurify instance. Defaults to the imported `dompurify`
   * peer dependency, bound to the current window. A global lookalike is never
   * trusted, and there is no regex fallback: without a supported DOMPurify
   * instance, sanitizing throws (fail-closed). For SSR, pass an instance
   * backed by a real DOM (for example `createDOMPurify(jsdomWindow)`).
   */
  dompurify?: DomPurifyLike | undefined;
  /**
   * Optional additional tags to permit beyond the default safe HTML allowlist.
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

function assertUsablePurifier(
  purifier: PurifierInstance | null | undefined
): PurifierInstance {
  if (
    !purifier ||
    typeof purifier.sanitize !== "function" ||
    purifier.isSupported === false
  ) {
    throw new Error(
      "DOMPurify sanitizer is unavailable or unsupported in this environment; " +
        "refusing to sanitize HTML without DOMPurify (fail-closed). " +
        "Install the dompurify peer dependency, or for SSR pass { dompurify } " +
        "with an instance backed by a real DOM window."
    );
  }
  return purifier;
}

function resolvePurifier(options: DomPurifySanitizerOptions): PurifierInstance {
  if (options.dompurify !== undefined) {
    return assertUsablePurifier(options.dompurify);
  }

  // The imported peer: in a browser it is already bound to the window; in
  // Node/SSR it is a factory that must be bound to a DOM window explicitly.
  const imported = DOMPurify as unknown as PurifierFactory;
  if (typeof imported.sanitize === "function" && imported.isSupported !== false) {
    return imported as PurifierInstance;
  }

  const win: unknown =
    (globalThis as { window?: unknown }).window ??
    (typeof document !== "undefined" ? document.defaultView : undefined);
  if (win && (typeof win === "object" || typeof win === "function")) {
    const cached = purifiersByWindow.get(win as object);
    if (cached) return cached;
    if (typeof imported === "function") {
      const instance = assertUsablePurifier(imported(win));
      purifiersByWindow.set(win as object, instance);
      return instance;
    }
  }

  return assertUsablePurifier(null);
}

/**
 * Creates a production `SanitizerProvider` backed by the imported DOMPurify
 * peer dependency plus an inert DOM-tree structural allowlist pass when a
 * document is available. Fails closed (throws) when no supported DOMPurify
 * instance can be obtained; there is no regex fallback.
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

  return Object.freeze({
    sanitizeHtml(raw: string, _context?: SanitizerContext): string {
      if (typeof raw !== "string" || raw.length === 0) {
        return "";
      }

      // 1. DOMPurify (imported peer or explicit instance) — throws if unavailable.
      const purifier = resolvePurifier(options);
      const purified: unknown = purifier.sanitize(raw, {
        RETURN_TRUSTED_TYPE: false,
        // Fragment input: without FORCE_BODY, DOMPurify's body parsing can
        // unwrap the first top-level element (e.g. a leading <p> or <table>).
        FORCE_BODY: true,
        ALLOWED_TAGS: [...allowedTags],
        ALLOWED_ATTR: [...allowedAttrs]
      });
      if (purified === null || purified === undefined) {
        throw new Error("DOMPurify sanitize() returned no output; refusing HTML.");
      }
      const current = String(purified);

      // 2. Parse into an inert <template> container and enforce strict DOM-tree + URL/CSS allowlists
      if (
        typeof document !== "undefined" &&
        typeof document.createElement === "function"
      ) {
        const template = document.createElement("template") as HTMLTemplateElement;
        template.innerHTML = current;
        const rootNode: Node = template.content ?? template;
        sanitizeDomTree(rootNode, allowedTags, allowedAttrs);
        return template.innerHTML;
      }

      // No document (SSR with an explicit DOM-backed purifier): the DOMPurify
      // output above, already restricted to the allowlists, is the result.
      return current;
    }
  });
}

export const domPurifySanitizer: SanitizerProvider = createDomPurifySanitizer();

export function sanitizeHtml(raw: string, context?: SanitizerContext): string {
  return domPurifySanitizer.sanitizeHtml(raw, context);
}
