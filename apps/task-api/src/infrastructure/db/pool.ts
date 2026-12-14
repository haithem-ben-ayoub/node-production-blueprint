import { retry, withTimeout } from '@blueprint/node-kit';
import { Pool } from 'pg';
import type { Logger } from 'pino';
import type { Config } from '../config.ts';

/**
 * `statement_timeout` is enforced by PostgreSQL itself, so a runaway query is cancelled server-side
 * instead of holding a connection forever. Idle-client errors (e.g. the server restarting) are
 * logged: without a listener, the pool's 'error' event would crash the process.
 */
export function createPool(config: Config['db'], logger: Logger): Pool {
  const pool = new Pool({
    connectionString: config.url,
    max: config.poolMax,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    idleTimeoutMillis: config.idleTimeoutMs,
    statement_timeout: config.statementTimeoutMs,
    application_name: 'task-api',
  });
  pool.on('error', (error) => {
    logger.error({ err: error }, 'idle PostgreSQL client failed');
  });
  return pool;
}

/** Readiness probe: one round trip, abandoned (not awaited) past the caller's deadline. */
export function databaseCheck(pool: Pool): (signal: AbortSignal) => Promise<void> {
  return async () => {
    await pool.query('SELECT 1');
  };
}

/**
 * Waits for PostgreSQL at startup (e.g. a container still initialising) with jittered exponential
 * backoff. Each attempt is bounded by `connectionTimeoutMs`; `signal` (shutdown) cancels the wait.
 */
export async function waitForDatabase(
  pool: Pool,
  options: {
    readonly signal: AbortSignal;
    readonly logger: Logger;
    readonly attemptTimeoutMs: number;
  },
): Promise<void> {
  await retry(
    (signal) =>
      withTimeout(
        async () => {
          await pool.query('SELECT 1');
        },
        { timeoutMs: options.attemptTimeoutMs, signal },
      ),
    {
      maxAttempts: 10,
      baseDelayMs: 250,
      maxDelayMs: 5_000,
      signal: options.signal,
      onRetry: ({ attempt, delayMs, error }) => {
        options.logger.warn(
          { attempt, delayMs, err: error },
          'database not reachable yet, retrying',
        );
      },
    },
  );
}
