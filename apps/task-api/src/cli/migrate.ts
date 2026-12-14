// Applies pending migrations, then exits. Run once per deployment (the compose `migrate` service),
// before the API starts; concurrent runs are serialised by an advisory lock.
import { loadConfig } from '../infrastructure/config.ts';
import { DEFAULT_MIGRATIONS_DIR, migrate } from '../infrastructure/db/migrate.ts';
import { createPool, waitForDatabase } from '../infrastructure/db/pool.ts';
import { createLogger } from '../infrastructure/logger.ts';

const config = loadConfig(process.env);
const logger = createLogger({ level: config.log.level, name: 'task-api-migrate' });
const pool = createPool(config.db, logger);
const interrupted = new AbortController();
process.once('SIGTERM', () => {
  interrupted.abort();
});
process.once('SIGINT', () => {
  interrupted.abort();
});

try {
  await waitForDatabase(pool, {
    signal: interrupted.signal,
    logger,
    attemptTimeoutMs: config.db.connectionTimeoutMs,
  });
  const applied = await migrate(pool, DEFAULT_MIGRATIONS_DIR);
  logger.info({ applied }, applied.length > 0 ? 'migrations applied' : 'schema up to date');
} catch (error) {
  logger.fatal({ err: error }, 'migration failed');
  process.exitCode = 1;
} finally {
  await pool.end();
}
