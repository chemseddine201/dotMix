/**
 * @dotmix/runtime/security/dynamic-tag-policy — tag names a dynamic element
 * (`<{~tag}>`) may not resolve to. A tag that comes from data must never turn
 * into an element that runs code, loads a document, or changes how the rest
 * of the page is parsed or resolved. The SSR preamble in
 * @dotmix/compiler-ssr carries the same list; tests/ssr/ssr-security-parity
 * checks the two against each other.
 */

import { frozenSet } from "./url-policy.js";

export const BLOCKED_DYNAMIC_TAGS: ReadonlySet<string> = frozenSet([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "base",
  "meta",
  "link",
  "noscript",
  "noembed",
  "noframes",
  "plaintext",
  "xmp",
  "portal",
  "fencedframe"
]);

/** True when a dynamic element may not be created with this tag name. */
export function isBlockedDynamicTag(tagName: string): boolean {
  return BLOCKED_DYNAMIC_TAGS.has(tagName.toLowerCase());
}
