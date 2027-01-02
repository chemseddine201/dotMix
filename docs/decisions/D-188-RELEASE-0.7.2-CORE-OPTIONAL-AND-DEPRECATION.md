# D-188 — Release 0.7.2: Core/Optional Identity, Flat Vendor, Dev Fix, Deprecation

> **Status:** Accepted, 2027-01-02. Applies from release 0.7.2.

---

## Context

An external review of the published 0.6.1 line found the project's identity
unclear: a UI framework shipping a compiler, router, SSR, a permissions
engine, CRDT sync, and a standard library as one undifferentiated offer; a
large npm package next to a small browser-size claim with no stated
measurement boundary; stale version pins in onboarding docs; and the project
site showing "This site needs JavaScript" despite an SSR package existing.
Two release accidents followed: 0.7.0 was published with stale build output
(the build had not been run before publishing, so old `dist` files shipped),
and 0.7.1 shipped a development server that generated wrong URLs for
compiler-generated deep runtime imports (`core/primitives/index.js` instead of
`core/primitives.js`), so `mix dev` did not render at all.

## Decisions

1. **Core first, optional separate.** The core offer is the compiler,
   `@dotmix/runtime`, `@dotmix/router`, and SSR/SSG. Permissions
   (`@dotmix/permissions`), forms (`@dotmix/forms`), helpers, CRDT sync, and
   the other additions are optional packages, extracted from the runtime where
   they previously lived inside it, and are not re-exported from the runtime
   root. The default scaffold is the core-only `minimal` counter. Reason: a
   new developer must be able to judge dotMix against other UI frameworks
   without adopting a permissions engine or a sync model, and unused optional
   code must not enter a minimal application's vendor output.
2. **Reachable-only, flat vendor output.** Production builds copy only the
   package modules the application actually imports, into a flat hosting-safe
   layout (`vendor/<hash>/dotmix-runtime/...`, no `@` scope folder, no
   repeated `dist` segment), and the bundle report counts that vendored
   JavaScript. Reason: the previous layout was fragile on real hosting, and a
   size report that ignores vendor files is not honest.
3. **Static/SSR proof over claims.** `--static --prerender` emits route
   content in the HTML itself, visible before and without JavaScript, with
   interactive parts hydrating as islands. Reason: an SSR package existing is
   not evidence; the shipped HTML is.
4. **Honest size statements.** Documentation states the npm package size
   (unpacked bytes and file count) separately from measured reachable
   JavaScript for the minimal counter, with the measurement boundary named.
   Published tarballs do not ship source maps. Reason: comparing an unpacked
   package against a bundled browser figure misleads in both directions.
5. **Dev deep-import URLs resolve against real files.** Generated deep entry
   points are served as the files they are (`core/primitives.js`); folder
   entries keep `index.js`; the dev resolver also tolerates the old incorrect
   deep `.../index.js` URLs. A regression test fetches every generated
   `/@modules` import from the dev server. Reason: the old test checked that
   import text existed, never that the URLs loaded, so a completely broken
   `mix dev` passed verification.
6. **Every release before 0.7.2 is deprecated.** 0.7.0 shipped stale build
   output; 0.7.1 broke `mix dev`. Both are declared deprecated in the README
   and changelog, with 0.7.1 called out explicitly. This is a documentation
   declaration; deprecating versions on npm itself is a separate registry
   action. Reason: leaving broken releases presented as usable costs more
   trust than admitting the accidents plainly.
7. **One publish command that builds first.** `npm run publish:packages`
   cleans every `dist`, builds, then publishes only the public packages.
   Reason: publishing from a stale `dist` is exactly how 0.7.0 happened; the
   safe path must also be the simple path.

## Consequences

- Breaking changes from 0.6.1 (permissions/forms import paths, scaffold
  default) are documented with migration steps in the changelog; pre-1.0
  compatibility is not preserved where it blocks the correct architecture.
- Directive components stay at `@dotmix/runtime/directives`, recognized at
  compile time only from that entry; `<Can>` lives in `@dotmix/permissions`.
  No claim is made about directive support inside `.jsx`/`.tsx` files.
- Market readiness is not claimed from this release alone: the next gate is
  outside developers scaffolding, running `mix dev`, building, and reporting
  where they get stuck.
