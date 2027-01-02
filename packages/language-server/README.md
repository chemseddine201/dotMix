# @dotmix/language-server

**Classification:** Development tool.\
**Version:** 0.7.1.\
**Dependencies:** `@dotmix/compiler-frontend@0.7.1`, `@dotmix/compiler-semantic@0.7.1`, `@dotmix/diagnostics@0.7.1`, `@dotmix/ast@0.7.1`.

Language Server Protocol implementation for dotMix `.mix` and `.tix` files.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install -D @dotmix/language-server@0.7.1
```

## Usage

Normally consumed by the editor extension. The package provides `dotmix-lsp` and `mix-lsp` binaries for LSP clients.

## Limits and stability

Editor support is separate from the browser runtime. The VS Code extension is not on the Marketplace yet.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
