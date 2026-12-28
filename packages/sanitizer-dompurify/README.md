# @dotmix/sanitizer-dompurify

HTML sanitizer adapter for dotMix built on DOMPurify.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM.

## Install

```bash
npm install @dotmix/sanitizer-dompurify dompurify
```

`createDomPurifySanitizer()` returns a `SanitizerProvider` for `setSanitizerProvider()`. It imports the `dompurify` peer dependency (required, not optional) and applies a DOM allowlist pass on top. There is no regex fallback: without a supported DOMPurify instance, sanitizing throws instead of returning partially stripped HTML. For SSR, pass an instance backed by a real DOM window, e.g. `createDomPurifySanitizer({ dompurify: createDOMPurify(jsdomWindow) })`.

See the [main README](https://github.com/chemseddine201/dotMix#readme) for documentation.

## License

MIT
