# @dotmix/compiler-frontend

**Classification:** Development tool / published compiler internal.\
**Version:** 0.7.0.\
**Dependencies:** `@dotmix/diagnostics@0.7.0`, `@dotmix/ast@0.7.0`, `typescript@6.0.3`.

Lexer and template parser for dotMix `.mix` and `.tix` components.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install -D @dotmix/compiler-frontend@0.7.0
```

## Usage

Normally consumed through `@dotmix/cli` or `@dotmix/language-server`; install directly only for compiler tooling.

## Limits and stability

DotMix directives are `.mix`/`.tix` syntax, not JSX/TSX syntax inside `.jsx`/`.tsx` files.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
