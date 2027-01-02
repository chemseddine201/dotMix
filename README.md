# dotMix — Compiler-Native Web Framework

<p align="center">
  <b>AOT Templates · Direct DOM Updates · Fine-Grained Signals · Zero Virtual DOM</b>
</p>

<p align="center">
  <a href="README.ar.md"><b>العربية</b></a> | <b>English</b> | <a href="FEATURES.md"><b>Features</b></a>
</p>

---

## What is dotMix?

**dotMix** (`.mix` and `.tix`) is an independent, compiler-native ahead-of-time (AOT) UI framework.

Instead of diffing a virtual DOM or interpreting templates at runtime, **dotMix** compiles your templates ahead of time into JavaScript that updates the real DOM directly: only the text node or attribute that depends on a changed signal is touched.

The core is the compiler, `@dotmix/runtime`, router, and SSR/SSG. Permissions, CRDT sync, helpers, and other advanced pieces are optional packages you add only when your app needs them.

### Core and optional packages

| Layer | Packages |
| :--- | :--- |
| **Core** | Compiler packages, `@dotmix/runtime`, `@dotmix/router`, and SSR/SSG tooling |
| **Optional runtime additions** | `@dotmix/permissions`, `@dotmix/forms`, `@dotmix/helpers`, `@dotmix/sync`, `@dotmix/stream`, `@dotmix/interop`, `@dotmix/image`, `@dotmix/sanitizer-dompurify` |
| **Development tools** | `@dotmix/cli`, `@dotmix/vite-plugin`, `@dotmix/language-server`, and the compiler packages |

Optional packages are not part of the minimal starter and should not enter a minimal production vendor output unless the application imports them.

---

## Start with the core

dotMix compiles templates ahead of time into direct DOM updates, so a signal change touches only the dependent text or attribute instead of diffing a virtual DOM.

```bash
npx -p @dotmix/cli@0.7.2 mix create my-app --template minimal --ts --css
```

The default template is already this core-only counter. Its `src/App.tix` is:

```text
import { signal } from "@dotmix/runtime/core";

export default function App() {
  const count = signal<number>(0);
  return (
    <button type="button" onClick={() => count.set(count() + 1)}>
      Count: {count()}
    </button>
  );
}
```

Run `cd my-app && npm install && npm run dev`.

**Size, stated plainly:** the packed `@dotmix/runtime@0.7.2` tarball contains 325,948 unpacked bytes across 108 files; that is the published package (JavaScript and declarations; source maps are built locally but not shipped), not what a browser downloads. In the measured default minimal counter build for 0.7.2, reachable JavaScript was 27 files, 127,538 raw bytes, 33,890 bytes as a per-file gzip sum, and 29,660 bytes as a per-file brotli sum. Permissions, forms, helpers, and CRDT sync were not in that vendor output. Treat any smaller runtime figure as a different measurement boundary, not as this app's entry cost.

---

## Key Features

| Feature | How dotMix delivers it |
| :--- | :--- |
| **No virtual DOM** | Compiled instructions update only the text node or attribute that changed; there is no tree diffing or reconciliation pass. |
| **No third-party runtime dependencies in core/optional runtime packages** | `@dotmix/runtime` has no dependencies. Router, permissions, forms, helpers, sync, stream, interop, and server-node depend only on `@dotmix/runtime`; image and sanitizer adapters use optional peers. Compiler packages are development tools and use TypeScript/css-tree where listed in the package table. |
| **Optional RBAC/ABAC permissions** | `@dotmix/permissions` provides the `<Can>` component, fine-grained reactive signal subjects, async permission cancellation, and pre-loader router guards. (UI visibility guard; pair with server-side authorization). |
| **Optional timezones without tzdata** | IANA timezone conversion in `@dotmix/helpers/datetime` uses the platform `Intl` API, so no timezone database is bundled. |
| **Optional HTTP client** | `@dotmix/helpers/http`: interceptors, retries with backoff, request deduplication, caching, and a reactive `useHttp` hook. |
| **Optional offline-first CRDT state** | `@dotmix/sync`: local-first collections with Lamport clocks, fractional indexing, signed operations and durable IndexedDB storage. |
| **Safe two-mode list keys** | Implicit `{each}` works on plain objects without `id` (object identity + occurrence disambiguation); explicit keys (`{each (x, i, key) in list}` / `<Each key={...}>`) enforce primitive uniqueness atomically and are checked at compile time in `.tix`. |
| **Dev overlay & error boundaries** | Browser error overlay in `mix dev` with source-mapped `.tix`/`.mix` code frames, component stack, and open-in-editor; dual-mode `{try}`/`<ErrorBoundary>` and production root safety net; the dev overlay is not emitted in production `dist/`. |
| **Multi-Preprocessor Scoped CSS** | Build-time compilation for `.scss`, `.sass`, `.less`, `.pcss`, and `.css` with strict AST-level scoping and security checks. |
| **TypeScript checking** | `.tix` components are type-checked (props, generics, imports) with the TypeScript compiler against real `.d.ts` files. |
| **Static Site Generation & SEO** | Browserless `mix build --static`; static-only routes can emit no JavaScript, interactive routes use automatic `idle` islands, dual-mode `{hydrate}` / `<Hydrate>`, `i18n` `hreflang`, universal `useHead`, `sitemap.xml`, and hash-based CSP (`_headers`). |

See [FEATURES.md](FEATURES.md) for details.

---

## Quick Start

> **Status: release 0.7.2.** This is a large pre-1.0 identity release. Breaking changes from 0.6.1 are documented in the migration section; compiler-generated deep runtime entries and undocumented internals are not a stable application API. To work on the framework itself, build and test it from this repository (`npm install`, then `npm run build`, then `npm test`).

> **Deprecated:** every release before 0.7.2 is deprecated and must not be used. In particular, 0.7.1 is broken: its development server generated wrong URLs for deep runtime imports, so `mix dev` did not render at all. 0.7.0 was published with stale build output. Use 0.7.2 or newer.

### 1. Scaffold a New Project

```bash
# Core-only minimal counter (the default), TypeScript with CSS
npx -p @dotmix/cli@0.7.2 mix create my-app --ts --css

# Full standard starter with optional packages, TypeScript with SCSS
npx -p @dotmix/cli@0.7.2 mix create my-app --template standard --ts --scss
```

### 2. Standard-template directory structure

The structure below is the optional-inclusive `standard` template, not the default minimal counter.

```text
my-app/
├── src/
│   ├── layouts/          # Persistent layouts (<Outlet /> retains child state)
│   ├── pages/            # Page components bound to declarative routes
│   ├── components/       # Design system primitives & domain widgets
│   ├── permissions/      # Optional @dotmix/permissions capability rules
│   ├── stores/           # Reactive signals & optional offline CRDT collections
│   ├── styles/           # Global tokens, resets, and preprocessor styles
│   ├── routes.ts         # Declarative routes with pre-loader security guards
│   └── main.mix          # Bootstrap and optional permission provider
├── index.html            # HTML shell with the #root mount point
├── mix.config.ts         # Project configuration (folders, base path, dev/build options)
├── package.json
└── tsconfig.json
```

### 3. Development & Production Commands

```bash
cd my-app

# Development server with hot module replacement
npm run dev

# Static typechecking and semantic diagnostics
npm run check

# Production build: one hashed ES module per source module, an import map, and a size report
npm run build

# Preview production build locally with SPA routing fallback & compression
npx mix preview

# Execute project tests (logic, SSR, real-browser CDP where configured)
npx mix test

# Audit and automatically fix syntax
npx mix lint --fix

# Check the project setup for common problems
npx mix doctor

# Check and update dependencies safely with automated codemods
npx mix upgrade --dry-run
```

All commands and flags: [docs/CLI.md](docs/CLI.md).

**Production output:** `mix build` copies only the package modules your application actually imports into a flat, hosting-safe `vendor/<hash>/dotmix-runtime/...` layout (no `@` scope folder, no repeated `dist` segment), and the size report counts that vendored JavaScript. With `--static --prerender`, prerendered routes ship their content in the HTML itself, visible before and without JavaScript; interactive parts hydrate as islands.

### 4. Editor Support (VS Code)

The `vscode-mix` extension adds syntax highlighting, live diagnostics, completions, hover and go-to-definition (Ctrl+click) for `.mix` and `.tix` files. Its TypeScript plugin also handles component imports in `.ts` files: `import App from "./App.tix"` type-checks, and Ctrl+click on the path or on the imported name opens the component.

The extension is not on the Marketplace yet. Build and install it from this repository:

```bash
# At the repository root
npm install
npm run build

# Package the extension (the .vsix includes the language server and the TypeScript plugin)
cd editors/vscode-mix
npm run package

# Install it, replacing any older version
code --install-extension vscode-mix-*.vsix --force
```

`vscode-mix-*.vsix` stands for the file that `npm run package` just wrote (its name carries the extension's version). Remove older `.vsix` files from the folder first; in Windows PowerShell, type the file name instead.

Then run **Developer: Reload Window** (Ctrl+Shift+P, or Cmd+Shift+P on macOS).

**TypeScript projects.** `mix create --ts` adds `src/env.d.ts`. In an existing project, create it:

```ts
// src/env.d.ts
/// <reference types="@dotmix/runtime/client" />
```

It declares `.tix` and `.mix` components and stylesheet imports (`import "./App.css";`), so `tsc` and editors without the extension accept them too.

**If something does not work:**

| Problem | Fix |
| :--- | :--- |
| `Cannot find module './App.tix'` in a `.ts` file | Check that `src/env.d.ts` exists and that `tsconfig.json` includes it, then run **TypeScript: Restart TS Server**. |
| Ctrl+click does nothing in a `.tix` file | Check in the Extensions view that **Mix / Tix Language Support** is installed and enabled, then run **dotMix: Restart Language Server**. |
| Errors or logs from the extension | Run **dotMix: Show Output Channel**. |

Full guide: [docs/VSCODE_EXTENSION_GUIDE.md](docs/VSCODE_EXTENSION_GUIDE.md).

---

## Syntax & Component Model

dotMix supports both **JavaScript** (`.mix`) and **strict TypeScript** (`.tix`) with a modern, functional component syntax:

DotMix directives such as `{if}`, `{elseif}`, `{else}`, `{endif}`, and `{each}` are `.mix`/`.tix` syntax. They are not valid JSX/TSX syntax inside `.jsx`/`.tsx` files, and this release does not claim directive support inside JSX/TSX.

Directive components (`<If>`, `<Each>`, `<Switch>`, …) are imported from `@dotmix/runtime/directives` and recognized at compile time only from that entry; the permission component `<Can>` lives in the optional `@dotmix/permissions` package, not in the runtime. Full reference: [docs/DIRECTIVES.md](docs/DIRECTIVES.md).

`src/UserProfile.tix`:

```text
import "./UserProfile.scss";
import { signal } from "@dotmix/runtime/core";
import { Can } from "@dotmix/permissions";
import { useHttp } from "@dotmix/helpers/http";
import { dateTime } from "@dotmix/helpers/datetime";
import { dot } from "@dotmix/helpers/data";

export interface UserProps {
  userId: string;
  initialRole?: string;
}

export default function UserProfile(props: UserProps) {
  const user = signal({ name: "Alex", role: props.initialRole ?? "viewer" });

  // Reactive HTTP hook with automatic cancellation
  const { data: stats, loading } = useHttp(`/api/users/${props.userId}/stats`);

  return (
    <div class="user-profile-card">
      <header>
        <h2>{user().name}</h2>
        <span class="updated-time">Joined {dateTime().fromNow()}</span>
      </header>

      {if loading()}
        <p class="skeleton">Loading analytics...</p>
      {elseif stats()}
        <div class="metrics">
          <span>Views: {dot.get(stats(), "metrics.views", 0)}</span>
          <span>Score: {dot.get(stats(), "metrics.score", 0)}</span>
        </div>
      {else}
        <p>No analytics available.</p>
      {endif}

      <Can I="edit" this={user()} fallback={<span class="badge">Read Only</span>}>
        <button class="btn-primary" onClick={() => console.log("Edit user")}>
          Edit Profile
        </button>
      </Can>
    </div>
  );
}
```

---

## Packages

| Package | Purpose | Dependencies |
| :--- | :--- | :---: |
| [`@dotmix/runtime`](packages/runtime) | Core reactivity kernel, direct DOM adapter, keyed reconciler | **0 dependencies** |
| [`@dotmix/permissions`](packages/permissions) | Optional RBAC/ABAC abilities, `<Can>`, and permission context | `@dotmix/runtime` only |
| [`@dotmix/forms`](packages/forms) | Optional signal-backed forms and validation | `@dotmix/runtime` only |
| [`@dotmix/router`](packages/router) | Radix-Trie data router, loaders, actions, pre-loader security guards | `@dotmix/runtime` only |
| [`@dotmix/helpers`](packages/helpers) | Optional standard-library helpers (`data`, `datetime`, `http`, `async`, `web`); no external dependencies | `@dotmix/runtime` only |
| [`@dotmix/sync`](packages/sync) | Optional offline-first CRDT distributed state synchronization engine | `@dotmix/runtime` only |
| [`@dotmix/compiler-frontend`](packages/compiler-frontend) | `.mix` / `.tix` parser and expression boundary extraction | `@dotmix/ast`, `@dotmix/diagnostics`, `typescript` |
| [`@dotmix/compiler-semantic`](packages/compiler-semantic) | Scope analyzer, TypeScript Compiler API checker, virtual projection | `@dotmix/ast`, `@dotmix/diagnostics`, `typescript` |
| [`@dotmix/compiler-css`](packages/compiler-css) | Multi-preprocessor scoper (`.scss`, `.sass`, `.less`, `.pcss`) & AST security | `@dotmix/ast`, `@dotmix/diagnostics`, `css-tree` |
| [`@dotmix/compiler-codegen`](packages/compiler-codegen) | Ahead-of-time direct DOM code & SourceMap generator | `@dotmix/ast`, `@dotmix/compiler-css`, `@dotmix/compiler-semantic`, `@dotmix/diagnostics`, `typescript` |
| [`@dotmix/compiler-ssr`](packages/compiler-ssr) | Server-side rendering generator | `@dotmix/ast`, `@dotmix/compiler-css`, `@dotmix/compiler-semantic`, `@dotmix/diagnostics`, `typescript` |
| [`@dotmix/stream`](packages/stream) | Optional Web Streams SSR and partial hydration; WinterCG runtimes are targeted, not yet tested | `@dotmix/runtime` only |
| [`@dotmix/server-node`](packages/server-node) | Node streaming SSR HTTP server with per-request CSP nonces | `@dotmix/runtime` only |
| [`@dotmix/vite-plugin`](packages/vite-plugin) | Vite & Rollup compiler plugin with HMR | `@dotmix/compiler-codegen`, `@dotmix/compiler-frontend`, `@dotmix/compiler-semantic` |
| [`@dotmix/cli`](packages/cli) | CLI tool (`mix` / `dotmix`: `dev`, `build`, `check`, `create`) | Compiler packages, `@dotmix/router`, `@dotmix/runtime`, `@dotmix/vite-plugin` |
| [`@dotmix/language-server`](packages/language-server) | Language Server Protocol (LSP) for editors | `@dotmix/ast`, `@dotmix/compiler-frontend`, `@dotmix/compiler-semantic`, `@dotmix/diagnostics` |
| [`@dotmix/diagnostics`](packages/diagnostics) | Shared diagnostic classes, codes and source spans | **0 dependencies** |
| [`@dotmix/ast`](packages/ast) | AST node types and source spans for the compiler | `@dotmix/diagnostics` |
| [`@dotmix/interop`](packages/interop) | Optional bridges for dotMix components and signals in other frameworks | `@dotmix/runtime` only |
| [`@dotmix/sanitizer-dompurify`](packages/sanitizer-dompurify) | Optional HTML sanitizer adapter built on DOMPurify | `@dotmix/runtime`; optional peer `dompurify` |
| [`@dotmix/image`](packages/image) | Optional responsive `<Picture>` component, placeholder mode & AVIF/WebP optimizer | `@dotmix/runtime`; optional peer `sharp` |
| [`vscode-mix`](editors/vscode-mix) | VS Code extension for `.mix` and `.tix` (not on the Marketplace yet; [install guide](#4-editor-support-vs-code)) | VS Code / IDE |

## Migrating from 0.6.1

- Update every `@dotmix/*` dependency to `0.7.2` together.
- Replace `@dotmix/runtime/permissions` with `@dotmix/permissions` and `@dotmix/runtime/forms` with `@dotmix/forms`; install those optional packages only when used.
- Import `Can` and other permission/form symbols from their owning optional package, not from the runtime root or `@dotmix/runtime/directives`.
- `mix create` now defaults to `minimal`; add `--template standard` for the previous full starter.
- Rebuild and inspect the bundle report. Vendor output follows reachable imports only.

See [CHANGELOG.md](CHANGELOG.md) for the complete 0.7.2 migration notes.

---

## Browser & Runtime Support

dotMix targets modern web platforms and evergreen runtimes:
- **Browsers:** Chrome 100+, Edge 100+ and Firefox 100+ (tested); Safari 15.4+ (expected to work, not yet tested). ES2023 baseline.
- **Web Standards:** Native `BroadcastChannel`, Web Crypto (`crypto.getRandomValues`), IndexedDB, OPFS, and `AbortSignal`.
- **Server & edge:** Node.js 22+ (tested in CI on 22, 24 and 26). `@dotmix/stream` uses standard Web Streams, so WinterCG runtimes (Cloudflare Workers, Deno, Bun) are targeted but not yet tested.
- **Security Note:** Client-side RBAC/ABAC rules (`@dotmix/permissions`) govern UI presentation and interactive workflows; backend APIs must independently enforce authoritative authorization.

---

## Testing

The checks the repository runs:

```bash
# Compile all workspace packages
npm run build

# Run architecture guardrails & ESLint
npm run lint

# Full test suite (no mocks)
npm test

# Golden-path check of all 10 scaffold variants (TypeScript and JavaScript × 5 stylesheet formats)
npm run test:golden

# Real-browser tests (Chrome, Edge, Firefox)
npm run test:browser
npm run test:e2e
```

---

## Publishing

Publish every public `@dotmix/*` package with one command from the repository root:

```bash
npm run publish:packages
```

It builds fresh output first — the build cleans every `dist/` before compiling, so stale files from moved sources can never ship — then publishes only the public packages under `packages/` (the private editor extension is skipped). Rehearse a release without publishing with `npm run publish:packages -- --dry-run`.

---

## Contributors

<table>
  <tr>
    <td align="center">
      <a href="https://github.com/chemseddine201">
        <img src="https://github.com/chemseddine201.png" width="100" alt="Chemseddine" /><br />
        <sub><b>Chemseddine</b></sub>
      </a><br />
      <sub>Creator & maintainer</sub>
    </td>
    <td align="center">
      <img src="assets/romanov.webp" width="100" alt="Romanov" /><br />
      <sub><b>Romanov</b></sub><br />
      <sub>Review, verification & release</sub>
    </td>
  </tr>
</table>

## License

**dotMix** is released under the [MIT License](LICENSE). © 2026–2027 [Chemseddine](https://github.com/chemseddine201) and dotMix contributors.
An Arabic translation is provided for reference in [LICENSE.ar.md](LICENSE.ar.md); the English text is the legal version.

