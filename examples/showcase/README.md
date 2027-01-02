# dotMix showcase example

A broad showcase application for dotMix 1.0.0. It intentionally exercises optional packages; it is not the minimal starter and should not be used to judge the core entry cost.

## Packages

- Core: `@dotmix/runtime`, `@dotmix/router`
- Optional: `@dotmix/forms`, `@dotmix/helpers`, `@dotmix/interop`, `@dotmix/permissions`, `@dotmix/server-node`, `@dotmix/stream`, `@dotmix/sync`
- Development tool: `@dotmix/cli`

Dependencies are declared in `package.json` at `1.0.0`. In this repository, install from the workspace root so the local packages are linked. Outside the repository, install the published `1.0.0` packages before running the scripts.

## Commands

```bash
npm run dev
npm run check
npm run build
```

For the core-only first experience, scaffold the default minimal template instead:

```bash
npx -p @dotmix/cli@1.0.0 mix create my-app --ts --css
```
