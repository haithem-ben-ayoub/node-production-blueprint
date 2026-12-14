# node-production-blueprint

[![CI](https://github.com/haithem-ben-ayoub/node-production-blueprint/actions/workflows/ci.yml/badge.svg)](https://github.com/haithem-ben-ayoub/node-production-blueprint/actions/workflows/ci.yml)

A production-grade Node.js 24 reference service, and the runtime patterns it depends on, each one
exercised by tests rather than described in prose.

`apps/task-api` is a task-management HTTP API (accounts, revocable sessions, tasks, streaming
NDJSON import/export) built on Fastify 5, PostgreSQL 17 and strict TypeScript.
`packages/node-kit` holds the framework-agnostic primitives it uses: graceful shutdown,
abortable retry with jittered backoff, deadlines, and NDJSON streams with backpressure.

## Quick start

```sh
docker compose up --build
```

This starts PostgreSQL, applies the migrations once, then serves the API on
`http://127.0.0.1:3000`. Try it:

```sh
curl -s -X POST localhost:3000/v1/users -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","name":"Ada","password":"correct horse battery staple"}'
# -> {"user":{...},"session":{"token":"<token>","tokenType":"Bearer",...}}

curl -s -X POST localhost:3000/v1/tasks -H 'authorization: Bearer <token>' \
  -H 'content-type: application/json' -d '{"title":"Read the ADRs"}'

curl -s localhost:3000/v1/tasks/export -H 'authorization: Bearer <token>'   # NDJSON stream
```

## Architecture

```mermaid
flowchart TB
  subgraph api["apps/task-api"]
    main["main.ts · composition.ts<br/>lifecycle and wiring"]
    http["infrastructure/http<br/>Fastify routes · Zod schemas · RFC 9457 errors"]
    app["application<br/>use cases · ports"]
    domain["domain<br/>entities · invariants · errors"]
    adapters["infrastructure<br/>pg repositories · scrypt · config · logger"]
  end
  kit["packages/node-kit<br/>lifecycle · resilience · streams"]
  db[("PostgreSQL 17")]

  main --> http
  main --> adapters
  http --> app
  app --> domain
  adapters -. implements ports .-> app
  adapters --> db
  main --> kit
  http --> kit
  adapters --> kit
```

Dependencies point inwards: `domain` imports nothing outside itself, `application` only `domain`
and its own ports, and every concrete adapter is wired in a single
[composition root](apps/task-api/src/composition.ts). `node-kit` never imports the application.

### Graceful shutdown

```mermaid
sequenceDiagram
  participant O as Orchestrator
  participant P as Process (main.ts)
  participant H as HTTP server
  participant D as pg pool
  O->>P: SIGTERM
  P->>H: /health/ready answers 503
  Note over P,H: readiness-drain: still serving for SHUTDOWN_DRAIN_DELAY_MS
  P->>H: close(): stop accepting, finish in-flight requests
  H-->>P: closed (keep-alive sockets ended after their last response)
  P->>D: end()
  D-->>P: closed
  P->>O: exit 0 (1 if a hook failed or the deadline passed)
```

Hooks run in order, a failing hook does not stop the next ones, and a global deadline bounds the
whole sequence. A repeated signal is ignored instead of killing the process mid-shutdown.

## Patterns, and where to find them

| Concern                                                | Implementation                                                                                                                                                                               | Evidence                                                                                                                               |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Graceful shutdown, ordered hooks, global deadline      | [graceful-shutdown.ts](packages/node-kit/src/lifecycle/graceful-shutdown.ts), [main.ts](apps/task-api/src/main.ts)                                                                           | [unit tests](packages/node-kit/test/lifecycle/graceful-shutdown.test.ts) (real `SIGTERM` in a child process on Linux)                  |
| Retry: exponential backoff, full jitter, `AbortSignal` | [retry.ts](packages/node-kit/src/resilience/retry.ts), used by [`waitForDatabase`](apps/task-api/src/infrastructure/db/pool.ts)                                                              | [retry.test.ts](packages/node-kit/test/resilience/retry.test.ts)                                                                       |
| Deadlines with `AbortSignal.any`                       | [timeout.ts](packages/node-kit/src/resilience/timeout.ts), [health routes](apps/task-api/src/infrastructure/http/routes/health.ts)                                                           | [timeout.test.ts](packages/node-kit/test/resilience/timeout.test.ts)                                                                   |
| Streams and backpressure (NDJSON)                      | [ndjson.ts](packages/node-kit/src/streams/ndjson.ts), [task routes](apps/task-api/src/infrastructure/http/routes/tasks.ts)                                                                   | [ndjson.test.ts](packages/node-kit/test/streams/ndjson.test.ts), [integration](apps/task-api/test/integration/ndjson.test.ts)          |
| Server-side cursor released on client disconnect       | [`streamByOwner`](apps/task-api/src/infrastructure/db/task-repository.ts)                                                                                                                    | [integration](apps/task-api/test/integration/ndjson.test.ts) (pool checked-out count back to 0)                                        |
| Operational vs programmer errors, RFC 9457             | [errors.ts](apps/task-api/src/domain/errors.ts), [problem.ts](apps/task-api/src/infrastructure/http/problem.ts)                                                                              | [platform tests](apps/task-api/test/integration/platform.test.ts)                                                                      |
| Fail-fast configuration                                | [config.ts](apps/task-api/src/infrastructure/config.ts), [.env.example](apps/task-api/.env.example)                                                                                          | [config.test.ts](apps/task-api/test/unit/infrastructure/config.test.ts)                                                                |
| Structured logs, correlation id, redaction             | [logger.ts](apps/task-api/src/infrastructure/logger.ts), [request-id.ts](apps/task-api/src/infrastructure/http/request-id.ts)                                                                | [platform tests](apps/task-api/test/integration/platform.test.ts)                                                                      |
| Opaque revocable sessions, scrypt, anti-enumeration    | [auth-service.ts](apps/task-api/src/application/auth-service.ts), [scrypt-hasher.ts](apps/task-api/src/infrastructure/crypto/scrypt-hasher.ts)                                               | [unit](apps/task-api/test/unit/application/auth-service.test.ts), [integration](apps/task-api/test/integration/users-sessions.test.ts) |
| Rate limiting that also counts anonymous requests      | [app.ts](apps/task-api/src/infrastructure/http/app.ts), [auth.ts](apps/task-api/src/infrastructure/http/auth.ts)                                                                             | [platform tests](apps/task-api/test/integration/platform.test.ts)                                                                      |
| Keyset pagination, opaque cursors                      | [pagination.ts](apps/task-api/src/application/pagination.ts), [`listByOwner`](apps/task-api/src/infrastructure/db/task-repository.ts), [001_init.sql](apps/task-api/migrations/001_init.sql) | [unit](apps/task-api/test/unit/application/task-service.test.ts), [integration](apps/task-api/test/integration/tasks.test.ts)          |
| Migrations under an advisory lock, checksummed         | [migrate.ts](apps/task-api/src/infrastructure/db/migrate.ts), [cli/migrate.ts](apps/task-api/src/cli/migrate.ts)                                                                             | [db.test.ts](apps/task-api/test/unit/infrastructure/db.test.ts)                                                                        |
| Hardened container                                     | [Dockerfile](apps/task-api/Dockerfile), [compose.yaml](compose.yaml)                                                                                                                         | `docker build` job in [CI](.github/workflows/ci.yml)                                                                                   |

## API

| Method and path                                      | Purpose                                                 |
| ---------------------------------------------------- | ------------------------------------------------------- |
| `POST /v1/users`                                     | Sign up; returns the user and a session token           |
| `GET`, `PATCH`, `DELETE /v1/users/me`                | Profile; deleting cascades to sessions and tasks        |
| `PUT /v1/users/me/password`                          | Change password; revokes every other session            |
| `POST /v1/sessions`                                  | Log in                                                  |
| `DELETE /v1/sessions/current`, `DELETE /v1/sessions` | Log out this session, or all of them                    |
| `POST`, `GET /v1/tasks`                              | Create; list with `limit`, `cursor`, `completed`        |
| `GET`, `PATCH`, `DELETE /v1/tasks/:id`               | Read, update, delete one task                           |
| `GET /v1/tasks/export`                               | Every task as `application/x-ndjson`, streamed          |
| `POST /v1/tasks/import`                              | Import `application/x-ndjson`; per-line report          |
| `GET /health/live`, `GET /health/ready`              | Liveness (no I/O); readiness (database, shutdown state) |

Errors are `application/problem+json` (RFC 9457) with a stable `code` and the `requestId`.

## Development

Requirements: Node.js 24 (see [.nvmrc](.nvmrc)) and Docker for the database.

```sh
npm ci
cp apps/task-api/.env.example apps/task-api/.env
docker compose up -d db                       # PostgreSQL on 127.0.0.1:5432
npm run db:migrate -w @blueprint/task-api     # reads apps/task-api/.env
npm run dev -w @blueprint/task-api            # node --watch, TypeScript run natively
```

| Script                     | What it does                                                                 |
| -------------------------- | ---------------------------------------------------------------------------- |
| `npm run lint`             | ESLint (strict, type-aware) and Prettier check                               |
| `npm run typecheck`        | `tsc` on sources and tests of every workspace                                |
| `npm test`                 | Unit tests (`node:test`), no database or network needed                      |
| `npm run test:integration` | HTTP and SQL tests against PostgreSQL (`TEST_DATABASE_URL` or local compose) |
| `npm run build`            | `tsc --build` to `dist/` for every workspace                                 |

Configuration is read from the environment and validated at startup; every variable is documented
in [apps/task-api/.env.example](apps/task-api/.env.example).

## Deliberately excluded

| Not here                   | Why                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `worker_threads`           | The only CPU-heavy work is password hashing, and `crypto.scrypt` already runs on the libuv thread pool.                   |
| Circuit breaker            | The service makes no outbound calls; the database gets startup retries and per-statement timeouts instead.                |
| ORM                        | A handful of explicit SQL statements, reviewed with their indexes ([ADR 0003](docs/adr/0003-postgresql-explicit-sql.md)). |
| JWT                        | Sessions must be revocable on logout and password change ([ADR 0004](docs/adr/0004-opaque-sessions-scrypt.md)).           |
| `nodemon`, `tsx`, `dotenv` | `node --watch`, native type stripping and `--env-file` cover them.                                                        |
| OpenAPI, tracing, metrics  | Out of scope for now; every request log line carries a correlation id.                                                    |

## Known limitations

- Rate limits live in each instance's memory; several replicas would need a shared store.
- Imports commit batch by batch and are not atomic as a whole ([ADR 0005](docs/adr/0005-error-model-lifecycle-and-exclusions.md)).
- Expired session rows stop authenticating immediately but are not purged by a scheduled job.

## Architecture decision records

1. [Monorepo and workspace boundaries](docs/adr/0001-monorepo-workspace-boundaries.md)
2. [Fastify, Zod and RFC 9457](docs/adr/0002-fastify-zod-rfc9457.md)
3. [PostgreSQL with explicit SQL](docs/adr/0003-postgresql-explicit-sql.md)
4. [Opaque sessions and scrypt](docs/adr/0004-opaque-sessions-scrypt.md)
5. [Error model, process lifecycle and exclusions](docs/adr/0005-error-model-lifecycle-and-exclusions.md)

## License

[MIT](LICENSE)
