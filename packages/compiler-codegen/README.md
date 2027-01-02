# @dotmix/compiler-codegen

**Classification:** Development tool / published compiler internal.\
**Version:** 0.7.0.\
**Dependencies:** `@dotmix/diagnostics@0.7.0`, `@dotmix/ast@0.7.0`, `@dotmix/compiler-semantic@0.7.0`, `@dotmix/compiler-css@0.7.0`, `typescript@6.0.3`.

Ahead-of-time code generator that compiles dotMix components to direct DOM operations.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install -D @dotmix/compiler-codegen@0.7.0
```

## Usage

Normally consumed through `@dotmix/cli` or `@dotmix/vite-plugin`; install directly only for compiler tooling.

## Limits and stability

Generated import specifiers may use narrow or deep runtime entries. Those generated entries are not a hand-written application API.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
