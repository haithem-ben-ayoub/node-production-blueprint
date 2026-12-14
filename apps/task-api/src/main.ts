import { setTimeout as sleep } from 'node:timers/promises';
import { installGracefulShutdown, isAbortError, type ShutdownEvent } from '@blueprint/node-kit';
import type { Logger } from 'pino';
import { createServices } from './composition.ts';
import { ConfigError, loadConfig, type Config } from './infrastructure/config.ts';
import { createPool, databaseCheck, waitForDatabase } from './infrastructure/db/pool.ts';
import { buildApp, type App } from './infrastructure/http/app.ts';
import { createLogger } from './infrastructure/logger.ts';

function loadConfigOrExit(): Config {
  try {
    return loadConfig(process.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // No logger yet: the message lists variable names only, never their values.
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}

function logShutdown(logger: Logger, event: ShutdownEvent): void {
  switch (event.type) {
    case 'started':
      logger.info(
        {
          reason: event.reason.kind,
          signal: 'signal' in event.reason ? event.reason.signal : undefined,
        },
        'shutdown started',
      );
      break;
    case 'ignored-repeat':
      logger.warn('shutdown already in progress, signal ignored');
      break;
    case 'hook-succeeded':
      logger.info(
        { hook: event.hook, durationMs: Math.round(event.durationMs) },
        'resource closed',
      );
      break;
    case 'hook-failed':
      logger.error({ hook: event.hook, err: event.error }, 'resource failed to close');
      break;
    case 'hook-skipped':
      logger.error({ hook: event.hook }, 'resource not closed: shutdown deadline reached');
      break;
    case 'timed-out':
      logger.error({ timeoutMs: event.timeoutMs }, 'shutdown deadline reached');
      break;
    case 'completed':
      logger.info({ exitCode: event.exitCode }, 'shutdown complete');
      break;
  }
}

const config = loadConfigOrExit();
const logger = createLogger(config.log);
const pool = createPool(config.db, logger);
let app: App | undefined;

// Order matters:
// 1. readiness already answers 503 (shutdown signal); keep serving while load balancers notice;
// 2. stop accepting and finish in-flight requests, which still need the pool;
// 3. close the pool.
const shutdown = installGracefulShutdown({
  timeoutMs: config.shutdown.timeoutMs,
  hooks: [
    {
      name: 'readiness-drain',
      close: (deadline) => sleep(config.shutdown.drainDelayMs, undefined, { signal: deadline }),
    },
    { name: 'http-server', close: () => app?.close() },
    { name: 'postgres-pool', close: () => pool.end() },
  ],
  onEvent: (event) => {
    logShutdown(logger, event);
  },
});

// The process state is unknown after these: log, release what can be released, exit non-zero.
// Errors inside a request never get here; the HTTP error handler answers them with a 500.
process.on('uncaughtException', (error) => {
  logger.fatal({ err: error }, 'uncaught exception');
  void shutdown.shutdown({ kind: 'fatal', error });
});
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled rejection');
  void shutdown.shutdown({ kind: 'fatal', error: reason });
});

try {
  await waitForDatabase(pool, {
    signal: shutdown.signal,
    logger,
    attemptTimeoutMs: config.db.connectionTimeoutMs,
  });
  app = await buildApp({
    config,
    logger,
    services: createServices(pool, config),
    readiness: { shuttingDown: shutdown.signal, check: databaseCheck(pool) },
  });
  await app.listen({ host: config.http.host, port: config.http.port });
} catch (error) {
  // A signal during startup already runs the shutdown; anything else is fatal.
  if (!(shutdown.signal.aborted && isAbortError(error))) {
    logger.fatal({ err: error }, 'startup failed');
    await shutdown.shutdown({ kind: 'fatal', error });
  }
}
