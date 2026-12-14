# 0001. Monorepo with two workspaces, compiled to `dist/`

- Status: accepted
- Date: 2026-12-15

## Context

The repository holds a deployable service and a set of runtime primitives (shutdown, retry,
deadlines, NDJSON streams) that do not depend on that service. Two risks drive the layout:

- primitives that quietly start importing application code stop being reusable or testable alone;
- Node.js 24 runs TypeScript by stripping types, but refuses to do so for files under
  `node_modules/`, which is exactly where npm workspaces link sibling packages.

## Decision

- npm workspaces with two packages:
  - `packages/node-kit`: framework-agnostic primitives, no dependency on the application;
  - `apps/task-api`: the service, which depends on `@blueprint/node-kit` like any other package.
- Each workspace has a `tsconfig.build.json` (composite, `rootDir: src`, `outDir: dist`) and the
  root builds them with `tsc --build`, in dependency order, incrementally.
- `node-kit` exposes only compiled output: its `exports` map points to `dist/index.js` and
  `dist/index.d.ts`. A test in `task-api` asserts that the package resolves to `dist/`.
- Inside a workspace, sources import each other with `.ts` extensions
  (`allowImportingTsExtensions` + `rewriteRelativeImportExtensions`): the same files run directly
  with `node` during development and tests, and compile to `.js` imports for production.
- The TypeScript surface is limited to erasable syntax (`erasableSyntaxOnly`): no enums,
  namespaces or parameter properties, which type stripping cannot run.
- npm, not pnpm: two packages do not justify another tool; `engine-strict` enforces Node 24.

## Consequences

- The direction of dependencies is enforced by the package boundary, not by convention.
- `lint`, `typecheck` and `test` run `tsc --build` first, because the application type-checks
  against `node-kit`'s emitted declarations. It is incremental, so the cost is small.
- Development needs no transpiler, watcher or loader: `node --watch src/main.ts`.
- Publishing `node-kit` to a registry would only need a version and dropping `private`.
