# 0003. PostgreSQL with explicit SQL, no ORM

- Status: accepted
- Date: 2026-12-15

## Context

The data model is small and relational: users own sessions and tasks, and deleting a user must
remove both. Queries that matter for performance (pagination, export, bulk import) need to be
written and reviewed together with their indexes.

## Decision

- **PostgreSQL 17 through `pg`**, with hand-written, parameterised SQL in repositories that
  implement the application's ports. No ORM, no query builder. Dynamic `UPDATE` statements only
  use a whitelist of columns.
- **Integrity in the schema**: foreign keys with `ON DELETE CASCADE`, `CHECK` constraints that
  mirror the domain rules, and a unique index on `lower(email)`. Repositories translate a unique
  violation (`23505`) into a domain `ConflictError` and any other driver failure into an opaque
  `PersistenceError`; driver errors never leave the infrastructure layer.
- **Keyset pagination** on `(created_at DESC, id DESC)`: a row-value comparison
  `(created_at, id) < ($1, $2)`, `LIMIT n + 1` to know whether a next page exists (no `COUNT(*)`),
  an opaque base64url cursor, and the composite index `(owner_id, created_at DESC, id DESC)`.
- **`timestamptz(3)`**: timestamps are stored to the millisecond. JavaScript `Date` values carry
  milliseconds, so a cursor built from a `Date` matches the stored value exactly; with the default
  microsecond precision, rows sharing a millisecond could be skipped or returned twice. The `id`
  tie-breaker makes the order total, even for the rows a bulk insert stamps with the same time.
- **Bulk insert as one `INSERT … SELECT FROM unnest(...)`**: one round trip per batch, atomic by
  itself. Wrapping a single statement in `BEGIN`/`COMMIT` would add two round trips and no
  guarantee.
- **Export through a server-side cursor** (`pg-query-stream`) on a dedicated connection, released
  in all cases and destroyed rather than reused when the cursor did not end cleanly.
- **Guard rails in the pool**: `statement_timeout`, connection and idle timeouts from the
  configuration.
- **Migrations**: plain SQL files applied by a small runner. It takes `pg_advisory_lock` on one
  dedicated connection so concurrent runners serialise, applies each file in its own transaction
  with its bookkeeping row, records a SHA-256 checksum, refuses to proceed if an applied file was
  modified or removed, and always unlocks before releasing the connection. In containers it runs
  as a one-shot `migrate` service before the API starts.

## Consequences

- Every query is visible and reviewable; the keyset query was checked to use an index-only scan.
- Schema changes need a new migration file; editing an applied one is detected and refused.
- Mapping rows to domain objects is manual code, accepted for a model of this size.
