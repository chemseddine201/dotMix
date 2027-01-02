# @dotmix/compiler-semantic

**Classification:** Development tool / published compiler internal.\
**Version:** 1.0.0.\
**Dependencies:** `@dotmix/diagnostics@1.0.0`, `@dotmix/ast@1.0.0`, `typescript@6.0.3`.

Scope resolution and TypeScript type checking for dotMix components.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install -D @dotmix/compiler-semantic@1.0.0
```

## Usage

Normally consumed through `@dotmix/cli` or `@dotmix/language-server`; install directly only for compiler tooling.

## Limits and stability

Uses the TypeScript compiler API at build/check time.

Documented public entry points follow Semantic Versioning in the 1.x line. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
