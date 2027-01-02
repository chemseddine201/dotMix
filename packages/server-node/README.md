# @dotmix/server-node

**Classification:** Core SSR adapter.\
**Version:** 1.0.0.\
**Dependencies:** `@dotmix/runtime@1.0.0`.

Node.js HTTP streaming SSR adapter with error-recovery boundaries and CSP nonce support.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install @dotmix/server-node@1.0.0
```

## Usage

Install for Node SSR serving. It depends only on `@dotmix/runtime`.

## Limits and stability

Server authorization remains the application backend responsibility.

Documented public entry points follow Semantic Versioning in the 1.x line. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
