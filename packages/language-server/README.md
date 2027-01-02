# @dotmix/language-server

**Classification:** Development tool.\
**Version:** 1.0.0.\
**Dependencies:** `@dotmix/compiler-frontend@1.0.0`, `@dotmix/compiler-semantic@1.0.0`, `@dotmix/diagnostics@1.0.0`, `@dotmix/ast@1.0.0`.

Language Server Protocol implementation for dotMix `.mix` and `.tix` files.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install -D @dotmix/language-server@1.0.0
```

## Usage

Normally consumed by the editor extension. The package provides `dotmix-lsp` and `mix-lsp` binaries for LSP clients.

## Limits and stability

Editor support is separate from the browser runtime. The VS Code extension is not on the Marketplace yet.

Documented public entry points follow Semantic Versioning in the 1.x line. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
