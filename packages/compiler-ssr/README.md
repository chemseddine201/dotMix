# @dotmix/compiler-ssr

**Classification:** Core SSR/SSG development tool.\
**Version:** 0.7.1.\
**Dependencies:** `@dotmix/ast@0.7.1`, `@dotmix/compiler-semantic@0.7.1`, `@dotmix/compiler-css@0.7.1`, `@dotmix/diagnostics@0.7.1`, `typescript@6.0.3`.

Ahead-of-time server-side rendering compiler for dotMix.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install -D @dotmix/compiler-ssr@0.7.1
```

## Usage

Normally consumed through `@dotmix/cli` static/SSR builds; install directly only for custom rendering tooling.

## Limits and stability

Static-only routes can emit no JavaScript; interactive islands still ship the JavaScript they need.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
