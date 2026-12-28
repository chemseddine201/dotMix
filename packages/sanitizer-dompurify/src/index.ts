/**
 * @dotmix/sanitizer-dompurify — Official Production HTML Sanitizer Adapter for Mix & Tix.
 *
 * Bridges the imported `dompurify` peer dependency (plus an inert DOM-tree
 * allowlist pass when a document is available) into `@dotmix/runtime`'s
 * `SanitizerProvider` authority without adding any dependencies to
 * `@dotmix/runtime`. Fails closed when DOMPurify is unavailable.
 */

export * from "./allowlists.js";
export * from "./sanitizer.js";
