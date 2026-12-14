# syntax=docker/dockerfile:1
# Build context: the repository root (workspaces share one lockfile).
#   docker build -f apps/task-api/Dockerfile .

# Node.js 24.24.0 on Debian bookworm, pinned by digest: a tag can be re-pointed, a digest cannot.
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8

# ---- build: full dependency tree, TypeScript compilation --------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc tsconfig.base.json tsconfig.build.json ./
COPY packages/node-kit/package.json packages/node-kit/
COPY apps/task-api/package.json apps/task-api/
RUN npm ci --ignore-scripts
COPY packages/node-kit packages/node-kit
COPY apps/task-api apps/task-api
RUN npm run build

# ---- runtime: production dependencies and compiled output only --------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY packages/node-kit/package.json packages/node-kit/
COPY apps/task-api/package.json apps/task-api/
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/packages/node-kit/dist packages/node-kit/dist
COPY --from=build /app/apps/task-api/dist apps/task-api/dist
COPY apps/task-api/migrations apps/task-api/migrations

# Files stay owned by root and read-only for the process; it runs unprivileged.
USER node
WORKDIR /app/apps/task-api
ENV HOST=0.0.0.0 \
    PORT=3000
EXPOSE 3000

# Native fetch: no curl/wget in the image.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT ?? 3000) + '/health/ready').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# Node runs directly (not through npm) so that it receives SIGTERM; compose adds an init process.
CMD ["node", "dist/main.js"]
