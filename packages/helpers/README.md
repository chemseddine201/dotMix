# @dotmix/helpers

**Classification:** Optional runtime addition.\
**Version:** 0.7.2.\
**Dependencies:** `@dotmix/runtime@0.7.2`.

Standard-library helpers for data, datetime, HTTP, async work, and web utilities.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install @dotmix/helpers@0.7.2
```

## Usage

Use narrow subpaths such as `@dotmix/helpers/http` or `@dotmix/helpers/datetime` so unused helpers stay out of the reachable graph.

## Limits and stability

No external dependencies; depends only on `@dotmix/runtime`. Not included in minimal unless imported.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
