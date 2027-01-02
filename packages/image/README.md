# @dotmix/image

**Classification:** Optional runtime addition.\
**Version:** 1.0.0.\
**Dependencies:** `@dotmix/runtime@1.0.0`.\
**Optional peers:** `sharp@^0.33.0`.

Responsive `<Picture>` component and build-time AVIF/WebP optimizer for dotMix.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install @dotmix/image@1.0.0
```

## Usage

Install only for responsive-image components or build optimization. `sharp` is an optional peer for build-time optimization.

## Limits and stability

Without the optional peer, do not assume AVIF/WebP generation is available.

Documented public entry points follow Semantic Versioning in the 1.x line. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
