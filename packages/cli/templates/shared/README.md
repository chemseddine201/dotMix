# {{projectName}}

Built with **dotMix** using the **standard** template. This full template intentionally includes optional packages for routing, permissions, forms, helpers, and offline CRDT state; they are not part of the minimal core starter. Remove any optional package and its generated code if your application does not need it.

## Architecture Layout

```text
src/
├── layouts/          # Persistent shell layouts (<Outlet /> retains state across routes)
├── pages/            # Target page views bound to declarative routes
├── components/       # Reusable UI primitives
│   ├── common/       # Design system primitives (Button, Input)
│   └── domain/       # Feature components (TaskItem, SyncStatusPill)
├── permissions/      # Optional @dotmix/permissions capability rules
├── stores/           # Reactive signals and optional offline CRDT sync collections
├── styles/           # Global tokens, resets, and typography
├── routes.ts         # Declarative route configuration with pre-loader security
└── main.mix          # Application bootstrap and optional permission provider
```

## Getting Started

```bash
# 1. Install dependencies
npm install

# 2. Start the development server (hot updates)
npm run dev

# 3. Typecheck .tix and analyze .mix components
npm run check

# 4. Production build
npm run build
```

