# @dotmix/ast

**Classification:** Development tool / published compiler internal.\
**Version:** 1.0.0.\
**Dependencies:** `@dotmix/diagnostics@1.0.0`.

AST node types, spans, and template definitions used by the dotMix compiler.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install -D @dotmix/ast@1.0.0
```

## Usage

Normally consumed through `@dotmix/cli` or another compiler package; install directly only when building compiler tooling.

## Limits and stability

The documented root entry point is versioned with dotMix 1.0.0. Undocumented deep files are not a stable application API.

Documented public entry points follow Semantic Versioning in the 1.x line. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
