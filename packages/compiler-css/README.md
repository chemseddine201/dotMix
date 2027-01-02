# @dotmix/compiler-css

**Classification:** Development tool / published compiler internal.\
**Version:** 1.0.0.\
**Dependencies:** `@dotmix/diagnostics@1.0.0`, `@dotmix/ast@1.0.0`, `css-tree@3.1.0`.

Scoped CSS compiler for dotMix components, including preprocessor inputs and security checks.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install -D @dotmix/compiler-css@1.0.0
```

## Usage

Normally consumed through `@dotmix/cli`; install directly only for compiler tooling.

## Limits and stability

Depends on `css-tree` at build time. It is not a browser runtime package.

Documented public entry points follow Semantic Versioning in the 1.x line. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
