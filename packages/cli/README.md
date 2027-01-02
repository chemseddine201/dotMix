# @dotmix/cli

**Classification:** Development tool.\
**Version:** 1.0.0.\
**Dependencies:** `@dotmix/compiler-frontend@1.0.0`, `@dotmix/compiler-semantic@1.0.0`, `@dotmix/compiler-codegen@1.0.0`, `@dotmix/compiler-css@1.0.0`, `@dotmix/compiler-ssr@1.0.0`, `@dotmix/diagnostics@1.0.0`, `@dotmix/router@1.0.0`, `@dotmix/runtime@1.0.0`, `@dotmix/vite-plugin@1.0.0`, `@dotmix/ast@1.0.0`.

The `mix` and `dotmix` commands for creating, developing, checking, building, previewing, and testing dotMix projects.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install -D @dotmix/cli@1.0.0
```

## Usage

`npx -p @dotmix/cli@1.0.0 mix create my-app --ts --css` creates the default core-only minimal counter. Use `--template standard` for the full optional-inclusive starter.

## Limits and stability

The CLI is a development dependency. Generated projects pin the same dotMix version for runtime and CLI packages.

Documented public entry points follow Semantic Versioning in the 1.x line. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
