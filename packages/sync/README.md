# @dotmix/sync

**Classification:** Optional runtime addition.\
**Version:** 0.7.0.\
**Dependencies:** `@dotmix/runtime@0.7.0`.

Local-first reactive CRDT state sync engine for dotMix.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install @dotmix/sync@0.7.0
```

## Usage

Install only when the application needs offline-first replicated state. The `sync-crdt` template and `mix add sync` generate code against this package.

## Limits and stability

Not included in minimal unless imported. Replication, storage, transport, and conflict behavior must be tested against the application data model and backend.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
