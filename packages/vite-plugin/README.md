# @dotmix/vite-plugin

**Classification:** Development tool.\
**Version:** 0.7.1.\
**Dependencies:** `@dotmix/compiler-frontend@0.7.1`, `@dotmix/compiler-semantic@0.7.1`, `@dotmix/compiler-codegen@0.7.1`.

Vite and Rollup plugin for the dotMix compiler with HMR and scoped CSS extraction.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install -D @dotmix/vite-plugin@0.7.1
```

## Usage

Install as a development dependency in Vite/Rollup projects. Most applications can use `@dotmix/cli` instead.

## Limits and stability

Build-time only; it is not shipped as browser runtime code.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
