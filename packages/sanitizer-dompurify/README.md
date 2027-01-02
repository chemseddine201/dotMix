# @dotmix/sanitizer-dompurify

**Classification:** Optional runtime addition.\
**Version:** 0.7.0.\
**Dependencies:** `@dotmix/runtime@0.7.0`.\
**Optional peers:** `dompurify@^3.2.4`.

HTML sanitizer adapter for dotMix built on DOMPurify.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install @dotmix/sanitizer-dompurify@0.7.0
```

## Usage

Install only when the application needs DOMPurify-backed sanitization. `dompurify` is an optional peer and must be provided by the application environment.

## Limits and stability

No regex fallback: without a supported DOMPurify instance, sanitizing fails instead of returning partially stripped HTML.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
