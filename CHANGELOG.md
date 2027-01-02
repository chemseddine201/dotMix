# Changelog — dotMix Framework

All notable changes to the dotMix compiler-native web framework will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [0.7.3] - 2027-01-02

All `@dotmix/*` packages move to 0.7.3 together. This release fixes the 16
issues found in the dissection of 0.7.2; each fix has a regression test.
Every release before 0.7.2 stays deprecated.

### Fixed
- **Scheduler:** an effect cleanup or error handler that threw during a
  flush froze that effect and every effect queued after it. Cleanup errors
  now go to the owner's error handler, the effect still runs, and effects
  that were not processed stay queued.
- **SSR props:** a child component received every prop of its parent
  (`{ ...props }`), so its `<slot>` rendered the parent's children and parent
  props leaked into the child's markup and island `data-props`. A child now
  gets only the props written on its own call, as on the client.
- **SSR escaping:** non-function children were printed unescaped in a slot
  outlet (an XSS path). They are now HTML-escaped.
- **Trusted Types:** `mix-html` now writes the native TrustedHTML from the
  `mix-html#trusted` policy, so it works under
  `require-trusted-types-for 'script'`.
- **Dev and preview servers:** a malformed percent escape in a URL no longer
  stops the server (400 instead), and a sibling folder sharing the root's
  name (`app-old`, `dist-old`) is no longer readable.
- **Dev endpoints:** `/__mix/frame` shows only module sources (never `.env`
  or other project files), every `/__mix/*` endpoint refuses cross-site
  requests and unknown Host names, `--cors` never applies to `/__mix/*`, and
  open-in-editor is POST-only with a per-server token.
- **Number inputs:** `bind:value` on `type="number"` and `type="range"` can
  be cleared; an empty field writes `null` (it wrote 0), and the field is not
  rewritten while the typed text equals the state.
- **Inline styles:** style strings and values are read with a tokenizer that
  respects quoted strings and `url()`, so `data:...;base64` backgrounds work
  in string and object form and a quoted `;` no longer corrupts neighbouring
  declarations. Real and escaped delimiters are still refused.
- **CSS policy:** validated values are returned as written, not
  escape-decoded (`content: "\22"` stayed broken as `"""`).
- **Spread:** `mix-html` inside an attribute spread is dropped with a
  `MIX_SEC_HTML_CONTEXT` warning instead of throwing and aborting the rest
  of the spread.
- **Allowlists:** security allowlists (`URL_ATTRIBUTES` and the sanitizer
  lists) can no longer be modified through `Set.prototype` methods.
- **Events:** event handlers run inside `batch()`, so effects run once per
  event and never see intermediate states.
- **Dynamic tags:** `<{~tag}>` refuses `script`, `style`, `iframe`, `frame`,
  `frameset`, `object`, `embed`, `applet`, `base`, `meta`, `link` and
  `noscript` on the client and in SSR (`BLOCKED_DYNAMIC_TAGS`).
- **Stream recovery:** `@dotmix/stream` passes recovered chunk HTML through
  the application's SanitizerProvider instead of raw `innerHTML`.
- **Dev server module route:** `/@modules/...` built its file path without a
  containment check, so an encoded `..` (`%2F`) read any file, `.env`
  included, and with `--cors` any website could fetch it. Only files inside a
  package's `dist/` are served now, and every dev-server file route
  (modules, component styles, project sources, `public/`) checks
  containment.
- **Dev server Host check:** every request is checked, not only `/__mix/*`.
  Loopback names and the configured host are accepted; a private-network IP
  is accepted only when the server listens beyond loopback (`--host 0.0.0.0`
  or a LAN address); public IPs and other names are refused.
- **Component style requests** (`?mix-css=1`) are limited to `.mix`/`.tix`
  files inside the project.
- **Apache `.htaccess`:** the base path is validated (letters, digits, `.`,
  `_`, `~`, `-` per segment) and escaped in the cache rule, so a configured
  base can no longer add Apache directives.
- **Allowlists:** dynamic tags also refuse `plaintext`, `xmp`, `noembed`,
  `noframes`, `portal` and `fencedframe`; the DOMPurify sanitizer drops
  `plaintext`, `math`, `portal` and `fencedframe` subtrees and checks every
  URL attribute the runtime checks; server-rendered `<Picture>` applies the
  style and srcset policies (it wrote them unchecked).

### Added
- `signal.set.value(next)` stores a value as is, so a signal can hold a
  function (`set(fn)` still calls `fn` as an updater).
- `@dotmix/runtime/security` exports `BLOCKED_DYNAMIC_TAGS` and
  `isBlockedDynamicTag`.
- `csp: { target: "apache" }` makes a static `mix build` write
  `dist/.htaccess` for Apache hosting: `ErrorDocument 404`, clean URLs for
  prerendered routes, long caching for hashed assets, security headers, and
  the build's Content-Security-Policy with its inline-script and style
  hashes.

### Changed
- An empty number or range input bound with `bind:value` now writes `null`
  instead of `0`. Code that relied on 0 for an empty field must handle
  `null`.
- `resilientHydrate` needs a SanitizerProvider (for example
  `@dotmix/sanitizer-dompurify`) to insert recovered chunks; without one the
  chunk is reported through `onChunkDropped` and the island mounts fresh.
- A dynamic tag that resolves to one of the blocked names now throws
  `MIX_ERR_PARSE_SYNTAX`.
- `mix dev` answers 403 to a Host name it does not serve. Opening it from
  another device on the LAN needs `--host 0.0.0.0` (or the LAN address),
  and a custom host name needs `--host <name>`.

### Migration from 0.7.2
1. Update every `@dotmix/*` dependency to `0.7.3` together.
2. If you use `bind:value` on number inputs, treat `null` as empty.
3. If you use `resilientHydrate` chunk recovery, configure a
   SanitizerProvider.

---

## [0.7.2] - 2027-01-02

All `@dotmix/*` packages move to 0.7.2 together. **Every release before
0.7.2 is deprecated and must not be used.** In particular, 0.7.1 is broken:
its development server generated wrong URLs for deep runtime imports, so
`mix dev` did not render at all. The published 0.7.0 tarballs contained stale
build output from an older release. Use 0.7.2 or newer. No API changes.

### Fixed
- Development server module URLs for compiler-generated deep runtime entry
  points now resolve to the real files (for example
  `@dotmix/runtime/core/primitives` is served as `core/primitives.js`, not
  `core/primitives/index.js`), so every generated import loads in `mix dev`.
  Folder entry points keep their `index.js` URLs, and the dev resolver also
  tolerates the old incorrect deep `.../index.js` URLs.

### Migration from 0.7.1
1. Update every `@dotmix/*` dependency to `0.7.2` together.
2. Reinstall and rerun `npm run dev`; no code changes are required.

---

## [0.7.1] - 2027-01-02

All `@dotmix/*` packages move to 0.7.1 together. This is a corrected rebuild
of 0.7.0: the published 0.7.0 tarballs contained stale build output from an
older release, so do not use 0.7.0. Note: 0.7.1 itself is superseded by 0.7.2 because its
development server broke generated deep runtime imports. No API changes from
the intended 0.7.0.

### Fixed
- Release build cleans every package `dist` before compiling, so removed
  modules (such as permissions and forms inside the runtime) cannot leak
  into published tarballs.
- Production vendor paths are flat and hosting-safe
  (`vendor/<hash>/dotmix-runtime/...`), with no `@` scope folder and no
  repeated `dist` segment.
- One publish command builds first, then publishes only the public
  packages, skipping the private editor package.
- Published tarballs no longer ship source maps or package sources; maps
  are still built locally for debugging. The runtime tarball drops from
  212 files to 108.

### Migration from 0.7.0
1. Update every `@dotmix/*` dependency to `0.7.1` together.
2. Rebuild; no code changes are required.

---

## [0.7.0] - 2027-01-02

All `@dotmix/*` packages move to 0.7.0 together. This is a large pre-1.0
identity release: the core is separated from optional additions before the
first stable line. Breaking changes are documented below with migration
steps. Compiler-generated deep runtime entries and undocumented internals are
not a stable application API.

### Added
- `@dotmix/permissions`: optional RBAC/ABAC package extracted from the runtime.
- `@dotmix/forms`: optional signal-backed forms and validation package extracted
  from the runtime.
- Narrow and deep runtime entry points for generated code, so a minimal counter
  does not vendor permissions, forms, helpers, or CRDT sync.
- Explicit `exports` maps and package `files` lists, including README, LICENSE,
  CLI templates, runtime client declarations, and the language-server binary.

### Changed
- **Breaking:** `mix create` now scaffolds the core-only `minimal` template by
  default. Use `--template standard` for the previous full optional-inclusive
  starter.
- **Breaking:** `@dotmix/runtime/permissions` moved to `@dotmix/permissions`.
  Replace the import specifier and add the optional package to dependencies.
- **Breaking:** `@dotmix/runtime/forms` moved to `@dotmix/forms`. Replace the
  import specifier and add the optional package to dependencies.
- **Breaking:** the runtime root and `@dotmix/runtime/directives` no longer
  re-export permissions or forms symbols, including `Can`. Import those symbols
  from `@dotmix/permissions` or `@dotmix/forms` explicitly.
- Generated code imports the owning runtime entry instead of the runtime root
  when the symbol origin is known. Custom runtime import paths ending in
  `/index.js` derive the corresponding narrow or deep module URL.
- Production vendor copying follows imported specifiers and their reachable
  closure only; the bundle report includes vendored JavaScript.
- The standard template is documented as a full starter that intentionally
  includes optional packages; minimal is the core-first path.

### Migration from 0.6.1
1. Update every `@dotmix/*` dependency to `0.7.0` together.
2. Replace `@dotmix/runtime/permissions` with `@dotmix/permissions` and
   `@dotmix/runtime/forms` with `@dotmix/forms`; install those packages only if
   the application uses them.
3. Move any `Can`, ability, permission, or form imports from the runtime root
   or directives entry to the owning optional package.
4. If scripts relied on the old scaffold default, add `--template standard`.
5. Rebuild and inspect the bundle report: vendor output should contain only
   packages and subpaths reachable from the application.

---

## [0.6.1] - 2026-12-28

### Security
- Server rendering no longer writes an attribute whose name is not a valid
  HTML attribute name (whitespace, control characters, quotes, `<`, `>`,
  `/`, `=` or a backtick). A `{...spread}` or head-attribute object key such
  as `"><img src=x onerror=alert(1)>` could inject markup into server HTML
  (present since 0.5.0). The client runtime drops such a name with a
  `MIX_SEC_HTML_CONTEXT` warning instead of throwing from `setAttribute` and
  aborting the rest of the spread.
- Inline event-handler attributes are blocked fail-closed again: every
  `on` + letters name is dropped in the runtime and in server rendering,
  except the inert `once`, `online` and `onboarding`. The 0.6.0 list of 125
  known handlers let others through (`oncommand`, `onselectstart`,
  `onwebkitanimationend`, `onbeforecopy`, `onfullscreenchange`, …).
- Head attributes (`useHead` meta, link, `htmlAttrs` and `bodyAttrs`, the
  `<head>` directive, the `@dotmix/server-node` head collector and static
  page generation) now go through the same attribute policy as every other
  element. `isForbiddenAttribute` also reports names that are not valid
  HTML attribute names.

### Fixed
- Legacy-engine `syncCollection`: a pending snapshot save is written when
  the page is hidden or closed (`pagehide`, `visibilitychange` to hidden),
  when a Node process is about to exit, and before `close()` resolves, so a
  change made just before is no longer lost. Saves stay coalesced. A failed
  snapshot write no longer escapes as an unhandled rejection.
- `mix dev` error overlay on Windows: a span file under the project root is
  shown relative to the root even when the root or the file has no drive
  letter or a lower-case one.

## [0.6.0] — 2026-12-27

### Changed
- **Breaking:** diagnostic message/hint metadata (`CORE_DIAGNOSTIC_METADATA`,
  `DIRECTIVE_DIAGNOSTIC_METADATA`, `GENERAL_DIAGNOSTIC_METADATA`,
  `getDiagnosticMetadata`, `DiagnosticMetadata`) and `formatCliDiagnostic`
  moved from `@dotmix/diagnostics` to `@dotmix/cli`, their only consumer.
  `@dotmix/diagnostics` now ships codes, severities, spans, error classes and
  the code-frame formatter only, so every toolchain package stays light.
  Diagnostic codes, messages, hints and CLI output are unchanged.

### Removed
- **Breaking:** eight unused public exports were removed from
  `@dotmix/compiler-semantic`: `DIRECTIVE_BY_ID`, `BLOCK_DIRECTIVE_MAP`,
  `COMPONENT_DIRECTIVE_MAP`, `BRANCH_COMPONENT_MAP`, `getDirectiveSpecById`,
  `isDirectiveBlockKeyword`, `isBranchComponentName` and
  `isElseSupportingBlock`. They had no callers anywhere in the repository
  (packages, editors, tools or tests); the supported lookups
  (`getBlockDirectiveSpec`, `getBranchComponentSpecs`,
  `isDirectiveComponentName`, …) are unchanged.

---

## [0.5.0] — 2026-11-27

All `@dotmix/*` packages move to 0.5.0 together.

### Changed
- `@dotmix/compiler-frontend` now uses TypeScript as its only parser. It is the same exact `typescript@6.0.3` that `@dotmix/compiler-semantic` already uses:
  - the TypeScript scanner finds expression boundaries;
  - the TypeScript parser reads expressions and `<script>` blocks;
  - the result is converted to the same ESTree shape as before.
- The public API is unchanged. The compiled output is unchanged (checked on every `.tix`/`.mix` file in the repository and on a real 53-page site).

### Removed
- Removed the dependencies `acorn` and `@sveltejs/acorn-typescript`.

### Fixed
- Valid expressions whose strings, template literals, comments or regex literals contain markup-like text (for example `{flag ? "</b>" : ""}`) no longer fail with `R-SYN-01c`. Markup is now detected on real code tokens only.

### Changes from 0.4.2
- Some syntax-error messages use TypeScript's wording (for example `')' expected.` instead of `Unexpected token`). The dotMix messages are unchanged: closing delimiter, trailing token, unterminated expression, JSX and markup.
- An unterminated string, template, regular expression or comment is reported at its opening character.
- A few other error positions move slightly. Diagnostic codes are unchanged.

### Known issues
- When a `.tix` component body uses `import.meta` or a dynamic `import(...)` and the masked body has no top-level export, `ts.transpileModule` appends `export {};` inside the emitted component function, so SSR and the browser fail with `SyntaxError: Unexpected token 'export'`. Scheduled for the next gate.

---

## [0.4.2] — 2026-11-26

All `@dotmix/*` packages move to 0.4.2 together.

### Fixed
- Type narrowing now works the same in every branching form. `{elseif}`, `{else}`, `{case}` and `{default}` narrow like a TypeScript `if / else if / else` chain, in block mode and in component mode (`<If>/<ElseIf>/<Else>`, `<Switch>/<Case>/<Default>`), so the forms are interchangeable.
- An identical diagnostic (same code, position and message) is reported once.

### Changes from 0.4.1
- A `{case}` value whose type has no overlap with the switch subject now reports `MIX_ERR_INVALID_PROP_TYPE` at the case value. This is the same check `{if s === v}` already does.

### Known issues
- When a `.tix` component body uses `import.meta` or a dynamic `import(...)` and the masked body has no top-level export, `ts.transpileModule` appends `export {};` inside the emitted component function, so SSR and the browser fail with `SyntaxError: Unexpected token 'export'`. Scheduled for the next gate.

---

## [0.4.1] — 2026-11-25

All `@dotmix/*` packages move to 0.4.1 together.

### Fixed
- **Global CSS import order:** global CSS follows import order in `mix build`, `mix build --static`, and `mix dev` (depth-first from the entry; duplicate imports keep their first position).
- **Full `@supports` grammar:** `@dotmix/compiler-css` accepts the full CSS `<supports-condition>` grammar (nested and outer parentheses, `not`/`and`/`or`, `selector()`, `font-tech()`, `font-format()`, and unknown `<general-enclosed>` conditions passed through unchanged).
- **Exact `.tix` script scanner & extractor:** `.tix` script extraction uses an exact TypeScript lexical scanner (distinguishing regex literals from division by previous significant token, template `${...}`, and comments with quotes or brackets), prefers `export default function`, and maps script syntax errors to the original source.
- **Production `import.meta.env.DEV` pruning:** production builds replace `import.meta.env.DEV` with `false` (`PROD` with `true`), drop statically unreachable branches, and emit only reachable modules into `dist/assets/` and the import map.
- **HTML void elements & `<canvas>`:** only the 13 HTML Living Standard void elements (`area`, `base`, `br`, `col`, `embed`, `hr`, `img`, `input`, `link`, `meta`, `source`, `track`, `wbr`) are void; SSR closes non-void elements such as `<canvas>` explicitly.
- **Docs:** removed obsolete `param` from the HTML void-element list in `spec/LANGUAGE.md` §3.

### Changes from 0.4.0
- Stylesheet order in the merged bundle can change for projects that relied on file-name order.
- Unreachable `src/` modules are no longer copied to `dist/assets/`, and are no longer listed in the import map.

### Known issues
- When a `.tix` component body uses `import.meta` or a dynamic `import(...)` and the masked body has no top-level export, `ts.transpileModule` appends `export {};` inside the emitted component function, so SSR and the browser fail with `SyntaxError: Unexpected token 'export'`. Scheduled for the next gate.

---

## [0.4.0] — 2026-11-24

All `@dotmix/*` packages move to 0.4.0 together.

### Added
- **Safe Two-Mode List Keys (`D-188`):**
  - **Implicit mode** (no key written in `{each}` / `<Each>`): uses `item.id`, then `item.key` when a valid primitive (`string | finite number | symbol`), else object/function reference identity, else primitive value (`-0` normalized to `0`). Implicit lists of plain objects without `id` never throw on keys; duplicate implicit keys are disambiguated by occurrence with per-list interned synthetic keys (preserving DOM nodes across updates) and emit a single dev warning per list (`MIX_WARN_IMPLICIT_DUPLICATE_KEY`).
  - **Explicit mode** (`{each (item, i, keyExpr) in list}`, `{each list as (item, i, keyExpr)}`, `{#each list as item (keyExpr)}`, `<Each key={...}>`): strictly validates primitive keys (`MIX_ERR_INVALID_KEY` for objects, `null`, `undefined`, `NaN`, `±Infinity`, booleans, bigints) and rejects duplicates atomically (`MIX_ERR_DUPLICATE_KEY`) with dev source location (`file:line:col`), safe JSON preview (never `[object Object]`), and a fix hint. Production omits dev source text.
  - **Compile-time `.tix` key check:** `mix check`, `typecheckTix`, and `@dotmix/language-server` report `MIX_ERR_INVALID_KEY` at the explicit key expression span when its type is not assignable to `string | number | symbol`, while implicit `{each}` over plain object lists passes cleanly.
  - **Positional SSR hydration:** Implicit-identity lists adopt SSR rows positionally without serializing keys into HTML.
- **Browser-Visible Dev Error Overlay (`D-189`):**
  - Added `setErrorReporter(fn)` in `@dotmix/runtime` hooked into render, reactive effects, event handlers, `onMount`, `createResource`, `mount`, `hydrate`, and reconciler errors plus `window` `error` and `unhandledrejection`.
  - Added `<mix-error-overlay>` (Shadow DOM, `role="alertdialog"`, focus trap, Escape, RTL, light & dark themes, multi-error pager, Copy, Open in editor, Dismiss, auto-clear on HMR) and non-blocking `<mix-warning-badge>` for `MIX_WARN_IMPLICIT_DUPLICATE_KEY` in `mix dev`, backed by `/__mix/frame` (7-line source-mapped `.tix`/`.mix` code frame) and `/__mix/open-in-editor` (`dev.editor` / `MIX_EDITOR`).
- **Dual-Mode Error Boundaries (`{try}` / `<ErrorBoundary>`):**
  - Added `{try}…{catch err, reset}…{endtry}` and `<ErrorBoundary fallback={(err, reset) => …}>` catching render, reactive effect, and event handler errors with `reset()` recovery and SSR fallback rendering.
- **Production Root Safety Net & CLI Code Frames:**
  - `mount()` and `hydrate()`/`hydrateRoot()` accept `{ onError(err, info), fallback }` (with a minimal accessible localized `ar`/`fr`/`en` fallback + reload button by default), also configurable via `mix.config.ts` `errors: { fallback, report }`.
  - `mix build`, `mix build --static`, and `mix check` format errors with 7-line code frames and component stacks and exit non-zero.
  - Zero dev overlay, `/__mix/*` routes, or dev source text are emitted in production `dist/`.

### Changed
- Removed artificial `id` workarounds from `examples/marketing-site/src/i18n/copy.ts` and added a plain-object `{each}` showcase list to the `mix create` starter templates.

### Changes from 0.3.0
- `MIX_ERR_INVALID_KEY` is new for non-primitive or non-finite explicit list keys; `MIX_ERR_DUPLICATE_KEY` now fires only for repeated keys.
- An un-keyed `{each}` over plain objects without `id` now works automatically (implicit object-reference identity + duplicate disambiguation).
- `createKeyedEach` / `renderKeyedList` now accept an options object (with dev location metadata) and `null` key functions for explicit/implicit dual-mode reconciliation.

### Known issues
- `mix build --static` does not drop code behind `import.meta.env.DEV`, so a dev-only module imported inside an `if (import.meta.env.DEV)` branch is still emitted into `dist/`. Scheduled for the next gate.

---

## [0.3.0] — 2026-11-23

All `@dotmix/*` packages move to 0.3.0 together.

### Added
- **Browserless Static Site Generation (`mix build --static`):** Renders static and localized routes directly in Node.js using `@dotmix/compiler-ssr` and `createMemoryRouter` with zero Chromium requirement (legacy CDP prerendering remains available via `--prerender` / `--prerender-browser`).
- **Surgical Hydration, Automatic Islands & `{hydrate}`/`<Hydrate>` Directive:** `mount(..., { hydrate })` and `hydrateRoot()` adopt `data-mix-ssr` DOM nodes without clearing prerendered markup, isolate hydration mismatches to subtrees only (`MIX_SSR_HYDRATION_MISMATCH`), emit **0 bytes of JS** for static-only routes, automatically mark component calls with event handlers, reactive state, or `onMount` as islands (default strategy `idle`), and provide the Gate 38-style dual-mode directive `{hydrate <when>}…{endhydrate}` / `<Hydrate when="…">` (`load | idle | visible | media "<query>" | never`). Astro-style `client:*` attributes are removed with no alias.
- **Content-Hashed Vendor Assets (`_headers`):** `mix build` writes vendored runtime packages under content-hashed `/vendor/<hash>/...` paths so immutable cache headers never serve stale runtime code across updates.
- **Universal SEO Head (`useHead`):** Moved canonical `useHead` into `@dotmix/runtime` (re-exported by `@dotmix/router`) with full SSR/SSG and client DOM parity for `title`, `titleTemplate`, `htmlAttrs` (`lang`, `dir`), `bodyAttrs`, `meta` (`name`, `property`, `http-equiv`, `charset`), `link` (`canonical`, `alternate` `hreflang`, `preload`, `icon`, `fetchpriority`), and XSS-safe `jsonLd` serialization with deepest-wins deduplication and zero duplication after hydration.
- **Locale Routing (`i18n`):** Added `i18n` configuration in `mix.config.ts`, `expandLocalizedRoutes()`, `useLocale()`, and `localePath()` in `@dotmix/router`, automatically setting `<html lang dir>` and reciprocal `hreflang` + `x-default` links.
- **Static SEO Artifacts:** Added `site.url` and `seo` config emitting `dist/sitemap.xml` (Sitemap 0.9 + `xhtml:link` alternates), `dist/robots.txt`, and `dist/404.html`, with `noindex` route opt-out.
- **Optional Image Package (`@dotmix/image`):** Added `<Picture>` component (intrinsic `width`/`height`, safe `srcset`, `fetchpriority`, zero-network `placeholder` mode) and optional `sharp`-backed AVIF/WebP build optimizer (`@dotmix/image/build`), keeping `@dotmix/runtime` and `@dotmix/cli` at zero external dependencies.
- **Hash-Based Static CSP:** Build-time SHA-256 hash collection for inline scripts, `<script type="importmap">`, and inline styles (`dist/mix-csp.json`), plus Cloudflare Pages `dist/_headers` generation without `'unsafe-inline'`.

### Changes from 0.2.0
- `--target static` remains deprecated with exit code 2 as in 0.2.0; use `--static` (`mix build --static`) for browserless Node static site generation.
- The Chromium CDP `--prerender` path is preserved (alongside explicit `--prerender-browser`) for client-only prerendering workflows.

---

## [0.2.0] — 2026-11-18

All `@dotmix/*` packages move to 0.2.0 together.

### Added
- `mix dev` dispatches a `mix:hmr-applied` event on `window` after a hot update has put the new DOM in place; `event.detail.nodes` lists the inserted nodes, so code that enhances the page once (scroll reveals, tooltips) can enhance them too.
- Configuration file loading: `mix.config.ts`, `mix.config.mjs`, and `mix.config.js` with CLI-flag precedence.
- Real source maps support for client and SSR builds via `mix build --sourcemap`.

### Changed
- **Breaking:** `mix build --target` now accepts only `client` or `ssr`. The legacy `static` target was removed (use `--prerender`).
- **Breaking:** The sync engine's public names were renamed from the development codename `d137` to `replicated` / `SYNC_*` / `ReplicationEngine` / `createReplicated*` / `SYNC_PROTOCOL_LIMITS`. Backward-compatible deprecated aliases are preserved for previous export names, and the `"d137"` engine configuration string remains accepted.
- **Breaking:** Local sync storage names for IndexedDB and BroadcastChannel were updated (`dotmix_sync_*` / `dotmix:sync:*`). Existing local sync databases start clean.
- VS Code extension publisher identifier updated to `dotmix` (extension ID `dotmix.vscode-mix`).

### Fixed
- CLI banner and help output branded to "dotMix" without legacy strings.
- Internal planning codes removed from comments, error messages, and documentation.
- Hot module replacement (HMR): fixed issue where edited components could disappear from the DOM on hot update due to detached boundary markers or unhandled swap errors.

## [0.1.1] — 2026-11-16

All `@dotmix/*` packages move to 0.1.1 together.

### Fixed
- `mix dev` styles new projects correctly. A stylesheet that a component imports from another folder (such as `./styles/global.scss` in `main.mix`) is now global instead of scoped, while stylesheets in the component's own folder stay scoped, so its `:root` tokens and `body` rules apply. A stylesheet's own `@import`s (such as `./tokens.scss`) are no longer dropped.
- `mix test` runs tests that import the project's TypeScript modules with `.js` specifiers (`../src/x.js` for `src/x.ts`). The unit test that `mix create` writes now passes.
- `mix doctor` reports no failure on a newly created project. The stylesheet check no longer asks for `sass`, `less` or `postcss`, because the compiler handles those formats itself; it fails only on Stylus files. The TypeScript check accepts the `NodeNext` settings the template writes.
- `@dotmix/cli` no longer declares `sass`, `less` and `postcss` as optional peer dependencies.
- A Stylus stylesheet reports that the format is unsupported, instead of suggesting an install that would not help.
- `mix --version`, `mix info` and the dependency versions of new projects come from the installed CLI instead of a hard-coded number.

## [0.1.0] — 2026-11-16

### Added
- **Compiler Core (`@dotmix/compiler-frontend`, `@dotmix/compiler-semantic`, `@dotmix/compiler-codegen`):**
  - Compiler-native ahead-of-time (AOT) pipeline compiling declarative `.mix` (JavaScript) and `.tix` (TypeScript) templates to JavaScript that creates and updates real DOM nodes directly.
  - No virtual DOM and no runtime tree diffing.
  - Strict static verification for `.tix` components via official TypeScript 6 Compiler API (`typecheckTix`) resolving against real package `.d.ts` declarations.
  - AST construction with accurate source spans, expression boundary extraction, and deterministic code generation.

- **Reactive Runtime (`@dotmix/runtime`):**
  - Push-Pull fine-grained reactivity kernel featuring signals (`signal` / `createSignal`), computeds (`computed` / `createMemo`), and effects (`createEffect`).
  - Explicit ownership tree and deterministic disposal lifecycles (`createRoot`, `onCleanup`, owner hierarchy).
  - DOM adapter that keeps persistent text nodes and attribute bindings, with no runtime dependencies.
  - Atomic keyed collection reconciler rejecting duplicate keys upfront without DOM corruption.
  - Component lifecycle and placement primitives (`onMount`, `onCleanup`, `KeepAlive`, `createPortal` / `Teleport`).
  - `onMount(callback)` runs once in a microtask after synchronous node insertion, registers any returned function with `onCleanup`, skips if the owner is disposed beforehand, and is a no-op under SSR.
  - Isomorphic RBAC/ABAC permissions engine (`<Can>`, `defineAbility`, `createAbility`, reactive capability checks, asynchronous permission cancellation).

- **Radix-Trie Router (`@dotmix/router`):**
  - Zero-dependency client-side router with radix-trie route matching and nested layout support (`<Outlet />`).
  - Pre-loader security guards checking route-level permissions prior to data loading.
  - Parallel route data loaders, actions, and declarative navigation primitives (`<Link>`, `<NavLink>`).

- **Multi-Preprocessor Scoped Stylesheets (`@dotmix/compiler-css`):**
  - First-class compilation for `.scss`, `.sass`, `.less`, `.pcss` (PostCSS), and standard `.css`.
  - Compile-time CSS property validation, AST-level parent selector resolution, and deterministic component attribute scoping.
  - Strict security validation rejecting unsafe expressions, property injections, and unverified at-rules.

- **Zero-Dependency Standard Library (`@dotmix/helpers`):**
  - `@dotmix/helpers/datetime`: IANA timezone conversions and humanized date formatting using native browser `Intl` APIs without external tzdata bundles.
  - `@dotmix/helpers/http`: Resilient HTTP client with automatic retries, exponential backoff, request deduplication, cache controls, and reactive `useHttp` signal hook.
  - `@dotmix/helpers/data`: Immutable nested object utilities (`dot.get`, `dot.set`), deep equality, and data transforms.
  - `@dotmix/helpers/async`: Promise pooling, debouncing, throttling, and concurrency queues.
  - `@dotmix/helpers/web`: Zero-dependency web browser utilities (clipboard, storage, intersection observers).

- **Distributed CRDT Synchronization Engine (`@dotmix/sync`):**
  - Local-first synchronization engine with Lamport timestamps, fractional indexing, vector clocks, and cryptographic signing.
  - Durable persistence adapters for IndexedDB and Origin Private File System (OPFS).
  - Multi-tab lease coordination via BroadcastChannel and automated lease failover.
  - Storage bounds enforcement and incremental checkpointing.

- **Server-Side Rendering & Edge Streams (`@dotmix/compiler-ssr`, `@dotmix/stream`, `@dotmix/server-node`):**
  - Ahead-of-time SSR code generation with automated signal evaluation.
  - Streaming SSR adapter supporting WinterCG Web Streams (`ReadableStream`, `Response`) for edge runtimes (Cloudflare Workers, Deno, Bun).
  - Node.js streaming HTTP server (`@dotmix/server-node`) with per-request cryptographic Content Security Policy (CSP) nonces.

- **Developer Tooling & CLI (`@dotmix/cli`, `@dotmix/vite-plugin`):**
  - CLI (`mix` / `dotmix`) built on native Node.js 22+ modules; the compiler packages it uses depend only on `typescript`, `css-tree` and `acorn` (with `@sveltejs/acorn-typescript`).
  - `mix create`: Project scaffolding supporting TypeScript (`.tix`) and JavaScript (`.mix`), stylesheet preprocessors (`scss`, `sass`, `less`, `pcss`, `css`), and modular templates (`minimal`, `standard`, `sync-crdt`, `showcase`).
  - `mix dev`: Development server with Server-Sent Events (SSE) HMR transport, stable CSS scoping, state-retaining re-instantiation, and `.env*` loading (`import.meta.env` with `MIX_PUBLIC_*`).
  - `mix build`: Production build with one content-hashed ES module per source module, an import map with modulepreload, one merged stylesheet, `.env*` (`import.meta.env` / `MIX_PUBLIC_*`) replacement before hashing, `--prerender <routes>` static HTML generation via CDP, and a bundle report.
  - `mix check` & `mix lint`: Static typechecking of `.tix` components and `.ts` modules, with stylish error formatting; `mix lint --fix` applies automatic fixes.
  - `mix doctor` & `mix info`: Diagnostic utilities running automated configuration checks.
  - `mix upgrade`: Safe dependency lifecycle manager with automated codemod migrations.
  - `mix test`: Native test runner utilizing `node:test` and zero-dependency Chrome DevTools Protocol (CDP) client.
  - `@dotmix/vite-plugin`: Vite integration plugin with HMR and bare workspace resolution.

- **Developer Experience & Editor Support (`@dotmix/language-server`, `vscode-mix`):**
  - Language Server Protocol implementation providing syntax highlighting, hover documentation, completions, and live diagnostics.
  - Official Visual Studio Code extension (`vscode-mix`) supporting `.mix` and `.tix` files.

- **Verification & Test Harnesses (`tools/browser-matrix`):**
  - Real headless browser matrix runner executing zero-dependency test scenarios across Google Chrome, Microsoft Edge, and Mozilla Firefox.
  - Automated bundle size measurement and budget enforcement (`tools/release/measure-size.mjs`).

### Changed
- npm packages are published under the `@dotmix` scope (`@dotmix/runtime`, `@dotmix/cli`, `@dotmix/helpers` ...). The `mix` command and the `.mix` / `.tix` extensions keep their names.
- `mix build` emits one ES module per source module (`dist/assets/<path>-<hash>.js`), maps the specifiers to the hashed files with an import map, and preloads the entry graph with `modulepreload`. Shared modules exist once, so a store imported by two lazy pages has one state.
- `mix build` writes a deployable `dist/`: `index.html` with the import map, the runtime packages under `vendor/`, and the files of `public/`.
- `mix create` and `mix add` generate a sibling stylesheet imported by the component instead of a `<style>` block.
- `mix check` also type-checks the project's `.ts` files with its `tsconfig.json`.
- Scoped packages declare `publishConfig.access: public`.
- `createAuth` is typed per guard. The `user` of `{auth}`, `<Auth>` and `useAuth()` is resolved from an annotated callback parameter, then the same-file `<AuthProvider>`, then the application's `Register.auth` (module augmentation), otherwise `unknown` with a hint. New exported types: `Register`, `RegisteredAuth`, `AuthInstanceOf`, `GuardUser`, `AuthGuards`.

### Fixed
- The production build no longer strips comments, imports or line content with regular expressions; string literals, template literals and regular expressions are emitted unchanged.
- The standard `mix create` template includes `index.html` with the `#root` mount point and, for TypeScript, `src/env.d.ts`; the published `@dotmix/cli` package includes its templates.
- VS Code extension: a packager builds a self-contained `.vsix` (language server and TypeScript plugin included); the TypeScript plugin resolves `.tix` / `.mix` imports in `.ts` files; Ctrl+click opens imported paths.
- HMR: a hot-swapped component keeps the contexts provided above the replaced instance (for example the router context).
- Every runtime primitive that components import automatically (including `onCleanup`, `batch`, `createRoot`, `createResource`) now type-checks in `.tix` files without an explicit import; their types come from `@dotmix/runtime` itself.
- `createForm` reads `initialValues` for field names; `typecheckTix` no longer duplicates diagnostics when given a descriptor.
- Imports of `createAuth`, `AuthProvider`, `useAuth` and `createKeepAlive` from `@dotmix/runtime/directives` are kept in compiled output.
- Loop variables of `{each}` with `{continue if}`, `{break if}` or `{empty}` are typed from the collection.
- `{keepalive ... as key}` and `{isset ... as value}` bindings are typed; `PermissionProvider` children are optional; `useLoaderData()` returns the data of routes with parameters.
- Valueless HTML boolean attributes (`checked`, `disabled`, `hidden`, `readonly`, `open`, and all `BOOLEAN_ATTRIBUTES`) remain present when compiled as empty strings (`""`).
- Comments in markup (`{/* ... */}` and `{// ...}`) report `MIX_ERR_PARSE_SYNTAX` with a clear message directing authors to the component script above `return`.
