# @dotmix/router

**Classification:** Core.\
**Version:** 0.7.0.\
**Dependencies:** `@dotmix/runtime@0.7.0`.

Client router for dotMix with Radix-Trie matching, loaders, actions, cancellation, locale routing, and reactive permission guards.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install @dotmix/router@0.7.0
```

## Usage

Install when the application has routes. It depends only on `@dotmix/runtime` and has no external dependencies.

## Route permission guards

Routes may declare a `permissions` guard (`{ action, subject, field?, redirectTo? }`). Guards are evaluated on initial load, programmatic navigation, browser history navigation, and reactive ability changes before loaders run.

> **Security warning:** client-side route guards and `<Can>` boundaries are for user experience and UI consistency only. They are not an authorization boundary. Always enforce authentication, RBAC/ABAC permissions, and field-level filtering on the server.

## Limits and stability

Client route guards are not an authorization boundary; enforce permissions on the server.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
