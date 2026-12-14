# 0005. Error model, process lifecycle and deliberate exclusions

- Status: accepted
- Date: 2026-12-15

## Context

A long-running service must tell expected failures from bugs, survive bad requests, and stop
without dropping work when the orchestrator asks it to. It should also avoid machinery that has
no job to do yet.

## Decision

**Errors.**

- Operational errors are domain classes with a stable `code` (`ValidationError`,
  `UnauthorizedError`, `NotFoundError`, `ConflictError`, `LimitExceededError`); the HTTP layer maps
  them to 4xx problem responses.
- An unexpected error inside a request is logged at `error` level with its `requestId` and answered
  with a generic `500`. The process keeps running: crashing on every unexpected request error would
  let anyone who finds such a bug take the service down repeatedly.
- `uncaughtException` and `unhandledRejection` are different: the process state is unknown. They
  are logged at `fatal` level and trigger the graceful shutdown with exit code `1`.

**Lifecycle.**

- Startup waits for PostgreSQL with retries (exponential backoff, full jitter), cancellable by a
  shutdown signal.
- Shutdown runs ordered hooks under a global deadline: a readiness drain (`/health/ready` answers
  `503` while the server keeps serving, so load balancers deregister the instance), then the HTTP
  server (stops accepting, finishes in-flight requests, ends keep-alive sockets after their last
  response), then the pool. A failing hook does not prevent the next ones and sets exit code `1`.
- Liveness does no I/O, so a database outage never gets healthy processes restarted.

**NDJSON import.** The upload is processed while it arrives and written in short batches, each
committed on its own, so no transaction stays open for the duration of a client upload. The
import is therefore not atomic as a whole. Limits on total bytes and on lines answer `413` with
`importedCount`, the number of tasks already saved; invalid lines are reported individually and
the error list is capped.

**Exclusions**, each to be revisited when its trigger appears:

| Excluded                             | Trigger to reconsider                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `worker_threads`                     | CPU-bound work other than password hashing, which `crypto.scrypt` already runs off the event loop |
| Circuit breaker                      | The first outbound dependency (HTTP API, broker)                                                  |
| Shared rate-limit store              | Running more than one replica                                                                     |
| Outbox, queues                       | Side effects that must survive a crash after commit                                               |
| OpenAPI generation, tracing, metrics | Public consumers of the API, or several services to correlate                                     |

## Consequences

- A bug reachable from a request costs one `500`, visible in the logs with its correlation id, not
  an outage.
- Deployments drop no accepted request as long as it finishes within the shutdown deadline; past
  it, the exit code says so.
- A client resuming an interrupted import must not resend the lines already counted in
  `importedCount`.
