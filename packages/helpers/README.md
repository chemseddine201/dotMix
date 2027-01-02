# @dotmix/helpers

**Classification:** Optional runtime addition.\
**Version:** 1.0.0.\
**Dependencies:** `@dotmix/runtime@1.0.0`.

Standard-library helpers for data, datetime, HTTP, async work, and web utilities.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install @dotmix/helpers@1.0.0
```

## Usage

Use narrow subpaths such as `@dotmix/helpers/http` or `@dotmix/helpers/datetime` so unused helpers stay out of the reachable graph.

## Limits and stability

No external dependencies; depends only on `@dotmix/runtime`. Not included in minimal unless imported.

Documented public entry points follow Semantic Versioning in the 1.x line. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
