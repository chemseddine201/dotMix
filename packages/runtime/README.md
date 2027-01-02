# @dotmix/runtime

**Classification:** Core.\
**Version:** 0.7.2.\
**Dependencies:** none.

Zero-dependency reactive runtime for compiled dotMix components: signals, direct DOM updates, control flow, hydration, platform helpers, security helpers, and directive contracts.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install @dotmix/runtime@0.7.2
```

## Usage

Prefer narrow public entries in hand-written code: `@dotmix/runtime/core`, `@dotmix/runtime/dom`, `@dotmix/runtime/platform`, `@dotmix/runtime/security`, `@dotmix/runtime/directives`, `@dotmix/runtime/typecheck`, and `@dotmix/runtime/client` for types. The root entry remains available for convenience.

`signal.set(fn)` treats a function argument as an updater (`count.set(n => n + 1)`). To store a function itself, use `signal.set.value(fn)`.

`bind:value` on `<input type="number">` and `type="range"` writes `null` when the field is empty.

## Public entry points

- `@dotmix/runtime` — convenience root entry.
- `@dotmix/runtime/core` — signals, effects, owners, resources, and context.
- `@dotmix/runtime/dom` — mounting, DOM nodes, attributes, control flow, hydration, and head helpers.
- `@dotmix/runtime/platform` — platform-facing helpers.
- `@dotmix/runtime/security` — trusted HTML and URL/CSS policy helpers.
- `@dotmix/runtime/directives` — directive component contracts such as auth, await, each, and hydration helpers. `Can` is in `@dotmix/permissions`.
- `@dotmix/runtime/typecheck` — type-checking helpers used by tooling and generated code.
- `@dotmix/runtime/client` — ambient client types for `.mix`/`.tix` and stylesheet imports.

Deep pattern entries (`@dotmix/runtime/core/*`, `@dotmix/runtime/dom/*`, `@dotmix/runtime/security/*`) exist so generated code can import the owning module directly. Prefer the public entries above in hand-written application code.

## Limits and stability

Permissions and forms are separate optional packages and are not re-exported from the runtime root. Deep entries such as `@dotmix/runtime/core/primitives` are emitted for generated code and tree-shaking; they are not the primary hand-written API. Measured 0.7.2 minimal counter: 27 reachable JavaScript files, 127,538 raw bytes, 33,890 per-file gzip sum, 29,660 per-file brotli sum.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
