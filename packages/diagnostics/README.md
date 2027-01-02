# @dotmix/diagnostics

**Classification:** Development tool / published compiler internal.\
**Version:** 0.7.2.\
**Dependencies:** none.

Shared diagnostic classes, codes, severities, source spans, and code-frame formatting for the dotMix toolchain.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install -D @dotmix/diagnostics@0.7.2
```

## Usage

Normally consumed through compiler packages and the CLI; install directly only for tooling.

## Limits and stability

Message/hint metadata and CLI formatting live in `@dotmix/cli`; this package is the shared diagnostic boundary.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
