// Integration tests run against the PostgreSQL started by `docker compose up -d db` (or
// TEST_DATABASE_URL). Every test uses fresh users, so files can run in parallel on one database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { createServices } from '../../src/composition.ts';
import { loadConfig } from '../../src/infrastructure/config.ts';
import { DEFAULT_MIGRATIONS_DIR, migrate } from '../../src/infrastructure/db/migrate.ts';
import { createPool, databaseCheck } from '../../src/infrastructure/db/pool.ts';
import { buildApp, type App } from '../../src/infrastructure/http/app.ts';
import { createLogger } from '../../src/infrastructure/logger.ts';

export const DATABASE_URL =
  process.env['TEST_DATABASE_URL'] ?? 'postgres://tasks:tasks@127.0.0.1:5432/tasks';
export const PASSWORD = 'correct horse battery staple';

export interface TestContext {
  readonly app: App;
  readonly pool: Pool;
  /** Every log line the application wrote, as emitted (JSON strings). */
  readonly logs: string[];
  readonly shuttingDown: AbortController;
  close(): Promise<void>;
}

export async function startApp(
  env: Record<string, string> = {},
  options: { readonly migrate?: boolean } = {},
): Promise<TestContext> {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL,
    LOG_LEVEL: 'info',
    // Generous by default; the rate-limit test lowers them explicitly.
    RATE_LIMIT_MAX: '100000',
    AUTH_RATE_LIMIT_MAX: '10000',
    ...env,
  });
  const logs: string[] = [];
  const logger = createLogger(config.log, {
    write: (line: string) => {
      logs.push(line);
    },
  });
  const pool = createPool(config.db, logger);
  if (options.migrate !== false) await migrate(pool, DEFAULT_MIGRATIONS_DIR);
  const shuttingDown = new AbortController();
  const app = await buildApp({
    config,
    logger,
    services: createServices(pool, config),
    readiness: { shuttingDown: shuttingDown.signal, check: databaseCheck(pool) },
  });
  await app.ready();

  let closed = false;
  return {
    app,
    pool,
    logs,
    shuttingDown,
    close: async () => {
      if (closed) return;
      closed = true;
      await app.close();
      if (!pool.ended) await pool.end();
    },
  };
}

export const uniqueEmail = (): string => `user-${randomUUID()}@example.com`;

export interface Account {
  readonly email: string;
  readonly userId: string;
  readonly token: string;
  readonly headers: { readonly authorization: string };
}

export async function signUp(app: App, email = uniqueEmail()): Promise<Account> {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/users',
    payload: { email, name: 'Test User', password: PASSWORD },
  });
  assert.equal(response.statusCode, 201, response.body);
  const body = response.json<{ user: { id: string }; session: { token: string } }>();
  return {
    email,
    userId: body.user.id,
    token: body.session.token,
    headers: { authorization: `Bearer ${body.session.token}` },
  };
}

export interface ProblemBody {
  type: string;
  title: string;
  status: number;
  detail: string;
  code: string;
  requestId: string;
  errors?: { field: string; message: string }[];
  [extension: string]: unknown;
}

/** Asserts an RFC 9457 response and returns its body. */
export function expectProblem(
  response: { statusCode: number; headers: Record<string, unknown>; body: string },
  status: number,
  code?: string,
): ProblemBody {
  assert.equal(response.statusCode, status, response.body);
  assert.match(String(response.headers['content-type']), /^application\/problem\+json/);
  const body = JSON.parse(response.body) as ProblemBody;
  assert.equal(body.status, status);
  assert.equal(body.type, 'about:blank');
  assert.equal(body.requestId, response.headers['x-request-id']);
  assert.equal('stack' in body, false);
  if (code !== undefined) assert.equal(body.code, code);
  return body;
}
