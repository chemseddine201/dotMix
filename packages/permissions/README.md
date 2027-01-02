# @dotmix/permissions

**Classification:** Optional runtime addition.\
**Version:** 0.7.1.\
**Dependencies:** `@dotmix/runtime@0.7.1`.

RBAC/ABAC abilities, permission context, gates, and the `<Can>` component for dotMix.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install @dotmix/permissions@0.7.1
```

## Usage

Install only when the application uses client-side permission presentation. Import `Can` and ability APIs from `@dotmix/permissions`.

## Limits and stability

Client guards are user-experience controls, not authorization. Enforce authentication and permissions on the server. Not included in minimal unless imported.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
