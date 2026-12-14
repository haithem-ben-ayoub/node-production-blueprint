import { z } from 'zod';

const integer = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
// z.coerce.boolean() would turn the string "false" into true.
const flag = z.enum(['true', 'false']).transform((value) => value === 'true');

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: integer(1, 65_535).default(3_000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: flag.default(false),
  HTTP_BODY_LIMIT_BYTES: integer(1_024, 1_048_576).default(16_384),
  RATE_LIMIT_MAX: integer(1, 100_000).default(300),
  AUTH_RATE_LIMIT_MAX: integer(1, 10_000).default(10),
  RATE_LIMIT_WINDOW_MS: integer(1_000, 3_600_000).default(60_000),
  HEALTH_CHECK_TIMEOUT_MS: integer(100, 30_000).default(1_000),

  IMPORT_MAX_BYTES: integer(1_024, 104_857_600).default(5_242_880),
  IMPORT_MAX_LINES: integer(1, 1_000_000).default(10_000),
  IMPORT_MAX_LINE_BYTES: integer(256, 1_048_576).default(8_192),
  IMPORT_BATCH_SIZE: integer(1, 500).default(100),
  IMPORT_MAX_REPORTED_ERRORS: integer(1, 10_000).default(100),

  DATABASE_URL: z
    .string()
    .refine((value) => /^postgres(ql)?:\/\/.+/.test(value), 'must be a postgres:// connection URL'),
  DB_POOL_MAX: integer(1, 100).default(10),
  DB_STATEMENT_TIMEOUT_MS: integer(100, 600_000).default(5_000),
  DB_CONNECTION_TIMEOUT_MS: integer(100, 60_000).default(5_000),
  DB_IDLE_TIMEOUT_MS: integer(1_000, 600_000).default(30_000),

  SESSION_TTL_HOURS: integer(1, 24 * 90).default(24 * 7),
  SHUTDOWN_TIMEOUT_MS: integer(1_000, 120_000).default(10_000),
  SHUTDOWN_DRAIN_DELAY_MS: integer(0, 60_000).default(0),
});

export interface Config {
  readonly env: 'development' | 'test' | 'production';
  readonly http: {
    readonly host: string;
    readonly port: number;
    /** Honour X-Forwarded-* only behind a proxy we control; otherwise clients could spoof their IP. */
    readonly trustProxy: boolean;
    readonly bodyLimitBytes: number;
    readonly healthCheckTimeoutMs: number;
  };
  readonly rateLimit: {
    readonly max: number;
    /** Stricter budget for the endpoints that run scrypt (sign-up, login). */
    readonly authMax: number;
    readonly windowMs: number;
  };
  readonly import: {
    readonly maxBytes: number;
    readonly maxLines: number;
    readonly maxLineBytes: number;
    readonly batchSize: number;
    readonly maxReportedErrors: number;
  };
  readonly log: { readonly level: string };
  readonly db: {
    readonly url: string;
    readonly poolMax: number;
    readonly statementTimeoutMs: number;
    readonly connectionTimeoutMs: number;
    readonly idleTimeoutMs: number;
  };
  readonly sessions: { readonly ttlMs: number };
  readonly shutdown: {
    readonly timeoutMs: number;
    /**
     * Time spent reporting "not ready" while still serving, before the listener closes, so that a
     * load balancer stops routing new traffic first. Counts against `timeoutMs`.
     */
    readonly drainDelayMs: number;
  };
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
    http: {
      host: e.HOST,
      port: e.PORT,
      trustProxy: e.TRUST_PROXY,
      bodyLimitBytes: e.HTTP_BODY_LIMIT_BYTES,
      healthCheckTimeoutMs: e.HEALTH_CHECK_TIMEOUT_MS,
    },
    rateLimit: {
      max: e.RATE_LIMIT_MAX,
      authMax: e.AUTH_RATE_LIMIT_MAX,
      windowMs: e.RATE_LIMIT_WINDOW_MS,
    },
    import: {
      maxBytes: e.IMPORT_MAX_BYTES,
      maxLines: e.IMPORT_MAX_LINES,
      maxLineBytes: e.IMPORT_MAX_LINE_BYTES,
      batchSize: e.IMPORT_BATCH_SIZE,
      maxReportedErrors: e.IMPORT_MAX_REPORTED_ERRORS,
    },
    log: { level: e.LOG_LEVEL },
    db: {
      url: e.DATABASE_URL,
      poolMax: e.DB_POOL_MAX,
      statementTimeoutMs: e.DB_STATEMENT_TIMEOUT_MS,
      connectionTimeoutMs: e.DB_CONNECTION_TIMEOUT_MS,
      idleTimeoutMs: e.DB_IDLE_TIMEOUT_MS,
    },
    sessions: { ttlMs: e.SESSION_TTL_HOURS * 3_600_000 },
    shutdown: { timeoutMs: e.SHUTDOWN_TIMEOUT_MS, drainDelayMs: e.SHUTDOWN_DRAIN_DELAY_MS },
  };
}
