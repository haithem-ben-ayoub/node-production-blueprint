import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../../../src/infrastructure/config.ts';

const DATABASE_URL = 'postgres://user:s3cret@db.internal:5432/tasks';

test('applies documented defaults when only the required variable is set', () => {
  const config = loadConfig({ DATABASE_URL });
  assert.equal(config.env, 'development');
  assert.deepEqual(config.http, {
    host: '127.0.0.1',
    port: 3_000,
    trustProxy: false,
    bodyLimitBytes: 16_384,
    healthCheckTimeoutMs: 1_000,
  });
  assert.deepEqual(config.rateLimit, { max: 300, authMax: 10, windowMs: 60_000 });
  assert.equal(config.import.batchSize, 100);
  assert.equal(config.db.statementTimeoutMs, 5_000);
  assert.equal(config.sessions.ttlMs, 7 * 24 * 3_600_000);
  assert.equal(config.shutdown.timeoutMs, 10_000);
  assert.equal(config.shutdown.drainDelayMs, 0);
});

test('coerces numeric strings from the environment', () => {
  const config = loadConfig({
    DATABASE_URL,
    PORT: '8080',
    DB_POOL_MAX: '25',
    SESSION_TTL_HOURS: '1',
  });
  assert.equal(config.http.port, 8_080);
  assert.equal(config.db.poolMax, 25);
  assert.equal(config.sessions.ttlMs, 3_600_000);
});

test('parses boolean flags strictly: "false" stays false', () => {
  assert.equal(loadConfig({ DATABASE_URL, TRUST_PROXY: 'false' }).http.trustProxy, false);
  assert.equal(loadConfig({ DATABASE_URL, TRUST_PROXY: 'true' }).http.trustProxy, true);
  assert.throws(() => loadConfig({ DATABASE_URL, TRUST_PROXY: 'yes' }), ConfigError);
});

test('fails fast, listing every invalid variable at once', () => {
  assert.throws(
    () => loadConfig({ PORT: '70000', LOG_LEVEL: 'verbose', DB_POOL_MAX: 'ten' }),
    (error) => {
      assert.ok(error instanceof ConfigError);
      const fields = error.issues.map((issue) => issue.split(':')[0]).sort();
      assert.deepEqual(fields, ['DATABASE_URL', 'DB_POOL_MAX', 'LOG_LEVEL', 'PORT']);
      return true;
    },
  );
});

test('never echoes a value in its error message', () => {
  assert.throws(
    () => loadConfig({ DATABASE_URL: 'mysql://user:s3cret@db/tasks' }),
    (error) => error instanceof ConfigError && !error.message.includes('s3cret'),
  );
});

test('does not read process.env implicitly', () => {
  process.env['PORT'] = '9999';
  try {
    assert.equal(loadConfig({ DATABASE_URL }).http.port, 3_000);
  } finally {
    delete process.env['PORT'];
  }
});
