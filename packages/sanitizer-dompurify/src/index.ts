/**
 * @dotmix/sanitizer-dompurify — Official Production HTML Sanitizer Adapter for Mix & Tix.
 *
 * Bridges the optional `dompurify` peer dependency (lazily resolved, never
 * statically imported; or an explicit instance) plus an inert DOM-tree
 * allowlist pass into `@dotmix/runtime`'s `SanitizerProvider` authority
 * without adding any dependencies to `@dotmix/runtime`. Fails closed when
 * DOMPurify is unavailable.
 */

export * from "./allowlists.js";
export * from "./sanitizer.js";
