# @dotmix/compiler-ssr

**Classification:** Core SSR/SSG development tool.\
**Version:** 1.0.0.\
**Dependencies:** `@dotmix/ast@1.0.0`, `@dotmix/compiler-semantic@1.0.0`, `@dotmix/compiler-css@1.0.0`, `@dotmix/diagnostics@1.0.0`, `typescript@6.0.3`.

Ahead-of-time server-side rendering compiler for dotMix.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install -D @dotmix/compiler-ssr@1.0.0
```

## Usage

Normally consumed through `@dotmix/cli` static/SSR builds; install directly only for custom rendering tooling.

## Limits and stability

Static-only routes can emit no JavaScript; interactive islands still ship the JavaScript they need.

Documented public entry points follow Semantic Versioning in the 1.x line. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
