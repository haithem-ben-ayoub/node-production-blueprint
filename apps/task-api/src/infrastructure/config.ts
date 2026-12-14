import { z } from 'zod';

const integer = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: integer(1, 65_535).default(3_000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: z
    .string()
    .refine((value) => /^postgres(ql)?:\/\/.+/.test(value), 'must be a postgres:// connection URL'),
  DB_POOL_MAX: integer(1, 100).default(10),
  DB_STATEMENT_TIMEOUT_MS: integer(100, 600_000).default(5_000),
  DB_CONNECTION_TIMEOUT_MS: integer(100, 60_000).default(5_000),
  DB_IDLE_TIMEOUT_MS: integer(1_000, 600_000).default(30_000),

  SESSION_TTL_HOURS: integer(1, 24 * 90).default(24 * 7),
  SHUTDOWN_TIMEOUT_MS: integer(1_000, 120_000).default(10_000),
});

export interface Config {
  readonly env: 'development' | 'test' | 'production';
  readonly http: { readonly host: string; readonly port: number };
  readonly log: { readonly level: string };
  readonly db: {
    readonly url: string;
    readonly poolMax: number;
    readonly statementTimeoutMs: number;
    readonly connectionTimeoutMs: number;
    readonly idleTimeoutMs: number;
  };
  readonly sessions: { readonly ttlMs: number };
  readonly shutdown: { readonly timeoutMs: number };
}

/** Lists every invalid variable at once. Messages name the variables, never echo their values. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
    this.issues = issues;
  }
}

/**
 * Validates the environment once, at startup, and fails fast. Takes the environment as an argument
 * (no module-level read of `process.env`), so tests pass plain objects.
 */
export function loadConfig(env: Readonly<Record<string, string | undefined>>): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }
  const e = result.data;
  return {
    env: e.NODE_ENV,
    http: { host: e.HOST, port: e.PORT },
    log: { level: e.LOG_LEVEL },
    db: {
      url: e.DATABASE_URL,
      poolMax: e.DB_POOL_MAX,
      statementTimeoutMs: e.DB_STATEMENT_TIMEOUT_MS,
      connectionTimeoutMs: e.DB_CONNECTION_TIMEOUT_MS,
      idleTimeoutMs: e.DB_IDLE_TIMEOUT_MS,
    },
    sessions: { ttlMs: e.SESSION_TTL_HOURS * 3_600_000 },
    shutdown: { timeoutMs: e.SHUTDOWN_TIMEOUT_MS },
  };
}
