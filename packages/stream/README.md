# @dotmix/stream

**Classification:** Optional runtime addition.\
**Version:** 0.7.2.\
**Dependencies:** `@dotmix/runtime@0.7.2`.

Resumable island streaming and progressive hydration for dotMix SSR.

Part of [dotMix](https://github.com/chemseddine201/dotMix), a compiler-native web framework with no virtual DOM. The core is the compiler, runtime, router, and SSR/SSG; optional packages are added only when an application needs them.

## Install

```bash
npm install @dotmix/stream@0.7.2
```

## Usage

Install only when using streaming SSR or progressive hydration.

## Limits and stability

Web Streams/WinterCG runtimes are targeted but not yet tested; do not treat Cloudflare Workers, Deno, or Bun support as verified yet.

This is a pre-1.0 package. Breaking changes are documented in the changelog with migration steps. Undocumented internals and compiler-generated deep entries are not a stable hand-written application API.

See the [main README](https://github.com/chemseddine201/dotMix#readme) and [CHANGELOG](https://github.com/chemseddine201/dotMix/blob/master/CHANGELOG.md).

## License

MIT
