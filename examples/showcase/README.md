# dotMix showcase example

A broad showcase application for dotMix 0.7.1. It intentionally exercises optional packages; it is not the minimal starter and should not be used to judge the core entry cost.

## Packages

- Core: `@dotmix/runtime`, `@dotmix/router`
- Optional: `@dotmix/forms`, `@dotmix/helpers`, `@dotmix/interop`, `@dotmix/permissions`, `@dotmix/server-node`, `@dotmix/stream`, `@dotmix/sync`
- Development tool: `@dotmix/cli`

Dependencies are declared in `package.json` at `0.7.1`. In this repository, install from the workspace root so the local packages are linked. Outside the repository, install the published `0.7.1` packages before running the scripts.

## Commands

```bash
npm run dev
npm run check
npm run build
```

For the core-only first experience, scaffold the default minimal template instead:

```bash
npx -p @dotmix/cli@0.7.1 mix create my-app --ts --css
```
