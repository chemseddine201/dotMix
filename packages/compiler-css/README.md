# @dotmix/compiler-css

**Classification:** Development tool / published compiler internal.\
**Version:** 0.7.1.\
**Dependencies:** `@dotmix/diagnostics@0.7.1`, `@dotmix/ast@0.7.1`, `css-tree@3.1.0`.

Scoped CSS compiler for dotMix components, including preprocessor inputs and security checks.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install -D @dotmix/compiler-css@0.7.1
```

## Usage

Normally consumed through `@dotmix/cli`; install directly only for compiler tooling.

## Limits and stability

Depends on `css-tree` at build time. It is not a browser runtime package.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
