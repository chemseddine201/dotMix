# dotMix marketing-site example

A static marketing-site example built with dotMix 0.7.0 core packages plus the optional `@dotmix/image` package.

## Packages

- Core: `@dotmix/runtime`, `@dotmix/router`
- Optional: `@dotmix/image`
- Development tool: `@dotmix/cli`

Dependencies are declared in `package.json` at `0.7.0`. In this repository, install from the workspace root so the local packages are linked. Outside the repository, install the published `0.7.0` packages before running the scripts.

## Commands

```bash
npm run dev
npm run check
npm run build
npm run preview
```

`npm run build` uses `mix build src dist --static --clean`, so static routes are prerendered as HTML. Interactive islands still ship the JavaScript they need.
