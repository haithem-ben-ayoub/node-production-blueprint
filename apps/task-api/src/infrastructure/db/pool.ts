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
