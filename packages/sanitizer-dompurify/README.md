# @dotmix/sanitizer-dompurify

HTML sanitizer adapter for dotMix built on DOMPurify.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM.

## Install

```bash
npm install @dotmix/sanitizer-dompurify dompurify
```

`createDomPurifySanitizer()` returns a `SanitizerProvider` for `setSanitizerProvider()`. The `dompurify` peer dependency is optional and is never statically imported, so importing this package (allowlist-only use, or with an explicit instance) works without it installed. In Node, an installed peer is resolved lazily and bound to the current window. In a browser bundle, pass your instance explicitly: `createDomPurifySanitizer({ dompurify: DOMPurify })` with `import DOMPurify from "dompurify"`. For SSR, pass an instance backed by a real DOM window, e.g. `createDomPurifySanitizer({ dompurify: createDOMPurify(jsdomWindow) })`; output is filtered identically with and without a global `document`. There is no regex fallback: without a supported DOMPurify instance, sanitizing throws instead of returning partially stripped HTML.

See the [main README](https://github.com/chemseddine201/dotMix#readme) for documentation.

## License

MIT
