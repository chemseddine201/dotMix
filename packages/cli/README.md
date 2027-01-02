# @dotmix/cli

**Classification:** Development tool.\
**Version:** 0.7.3.\
**Dependencies:** `@dotmix/compiler-frontend@0.7.3`, `@dotmix/compiler-semantic@0.7.3`, `@dotmix/compiler-codegen@0.7.3`, `@dotmix/compiler-css@0.7.3`, `@dotmix/compiler-ssr@0.7.3`, `@dotmix/diagnostics@0.7.3`, `@dotmix/router@0.7.3`, `@dotmix/runtime@0.7.3`, `@dotmix/vite-plugin@0.7.3`, `@dotmix/ast@0.7.3`.

The `mix` and `dotmix` commands for creating, developing, checking, building, previewing, and testing dotMix projects.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

> **Deprecated:** every release before 0.7.2 is deprecated and must not be used. 0.7.1 in particular is broken: `mix dev` generated wrong deep-import URLs and did not render. 0.7.0 shipped stale build output. Use 0.7.2 or newer.

## Install

```bash
npm install -D @dotmix/cli@0.7.3
```

## Usage

`npx -p @dotmix/cli@0.7.3 mix create my-app --ts --css` creates the default core-only minimal counter. Use `--template standard` for the full optional-inclusive starter.

## Limits and stability

The CLI is a development dependency. Generated projects pin the same dotMix version for runtime and CLI packages.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
