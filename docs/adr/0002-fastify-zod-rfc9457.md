# 0002. Fastify 5, Zod 4 and RFC 9457 errors

- Status: accepted
- Date: 2026-12-15

## Context

The HTTP layer must validate every input strictly, answer errors in one predictable format, log
with a correlation id, and shut down cleanly. It also needs per-route policies (authentication,
rate limits, body parsers) without global side effects.

## Decision

- **Fastify 5.** Its encapsulated plugins scope hooks and parsers to a group of routes, the logger
  is Pino with per-request child loggers, `close()` drains in-flight requests, and `inject()`
  tests the full stack without opening a port.
- **Zod 4 through `fastify-type-provider-zod`.** Route schemas (`strictObject` everywhere) type the
  handlers and reject unknown fields, so mass assignment is impossible. Transport schemas only
  check shape and anti-abuse bounds; business rules stay in the domain.
- **Two kinds of 4xx.** A request that does not match its schema is a `400`; a well-formed request
  that breaks a business rule is a `422`. A malformed UUID or cursor never reaches PostgreSQL.
- **RFC 9457 problem details** from one error handler: `type: about:blank`, the status title, a
  `detail`, a stable `code` for clients, the `requestId`, and `errors` per field when relevant.
  Unknown errors become a generic `500` with no stack and no driver message.
- **Authentication runs in `preParsing`.** `@fastify/rate-limit` appends its `onRequest` hook to
  each route, after hooks declared by the route or its plugin. An authentication hook in
  `onRequest` would reject anonymous requests before they are counted, leaving token guessing
  unlimited; an integration test caught exactly that. `preParsing` runs after the rate limiter
  and still before the body is read.
- Sign-up and login have their own, stricter limit: each attempt costs a scrypt computation.
- Only JSON bodies are accepted (Fastify's default `text/plain` parser is removed); the import
  route adds a streaming `application/x-ndjson` parser.

## Consequences

- Clients can branch on `code` and quote `requestId` to support; logs carry the same id.
- The hook order is a security property; it is covered by a test that fails if anonymous
  requests escape the global limit.
- Rate-limit counters are kept in memory per instance (see Known limitations in the README).
