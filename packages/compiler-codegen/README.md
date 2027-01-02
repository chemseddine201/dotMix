# @dotmix/compiler-codegen

**Classification:** Development tool / published compiler internal.\
**Version:** 1.0.0.\
**Dependencies:** `@dotmix/diagnostics@1.0.0`, `@dotmix/ast@1.0.0`, `@dotmix/compiler-semantic@1.0.0`, `@dotmix/compiler-css@1.0.0`, `typescript@6.0.3`.

Ahead-of-time code generator that compiles dotMix components to direct DOM operations.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install -D @dotmix/compiler-codegen@1.0.0
```

## Usage

Normally consumed through `@dotmix/cli` or `@dotmix/vite-plugin`; install directly only for compiler tooling.

## Limits and stability

Generated import specifiers may use narrow or deep runtime entries. Those generated entries are not a hand-written application API.

Documented public entry points follow Semantic Versioning in the 1.x line. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
