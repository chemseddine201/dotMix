# @dotmix/image

**Classification:** Optional runtime addition.\
**Version:** 0.7.2.\
**Dependencies:** `@dotmix/runtime@0.7.2`.\
**Optional peers:** `sharp@^0.33.0`.

Responsive `<Picture>` component and build-time AVIF/WebP optimizer for dotMix.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install @dotmix/image@0.7.2
```

## Usage

Install only for responsive-image components or build optimization. `sharp` is an optional peer for build-time optimization.

## Limits and stability

Without the optional peer, do not assume AVIF/WebP generation is available.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
