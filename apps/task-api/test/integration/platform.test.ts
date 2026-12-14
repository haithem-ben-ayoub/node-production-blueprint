import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectProblem, PASSWORD, signUp, startApp, uniqueEmail } from './helpers.ts';

interface LogLine {
  level: string;
  msg?: string;
  requestId?: string;
  err?: { type?: string };
}

test('liveness skips the database; readiness probes it and fails fast on shutdown', async (t) => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const live = await ctx.app.inject({ url: '/health/live' });
  assert.equal(live.statusCode, 200);
  assert.equal(live.headers['cache-control'], 'no-store');
  assert.deepEqual((await ctx.app.inject({ url: '/health/ready' })).json(), { status: 'ready' });

  ctx.shuttingDown.abort();
  const ready = await ctx.app.inject({ url: '/health/ready' });
  assert.equal(ready.statusCode, 503);
  assert.deepEqual(ready.json(), { status: 'shutting-down' });
  // While draining, responses tell clients not to reuse the connection.
  assert.equal(ready.headers['connection'], 'close');
  assert.equal((await ctx.app.inject({ url: '/health/live' })).statusCode, 200);
});

test('readiness reports an unreachable database as 503 within its deadline', async (t) => {
  const ctx = await startApp(
    { DATABASE_URL: 'postgres://tasks:tasks@127.0.0.1:1/tasks', HEALTH_CHECK_TIMEOUT_MS: '500' },
    { migrate: false },
  );
  t.after(() => ctx.close());
  const started = performance.now();
  const ready = await ctx.app.inject({ url: '/health/ready' });
  assert.equal(ready.statusCode, 503);
  assert.deepEqual(ready.json(), { status: 'unavailable' });
  assert.ok(performance.now() - started < 2_000);
});

test('x-request-id is reused when acceptable, replaced otherwise, and labels logs', async (t) => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const kept = await ctx.app.inject({
    url: '/health/live',
    headers: { 'x-request-id': 'trace-42.a' },
  });
  assert.equal(kept.headers['x-request-id'], 'trace-42.a');

  for (const bad of ['has space', 'x'.repeat(129), 'quote"s']) {
    const replaced = await ctx.app.inject({
      url: '/v1/users/me',
      headers: { 'x-request-id': bad },
    });
    assert.match(String(replaced.headers['x-request-id']), /^[0-9a-f-]{36}$/);
  }

  const traced = await ctx.app.inject({
    url: '/v1/users/me',
    headers: { 'x-request-id': 'corr-123' },
  });
  assert.equal(traced.statusCode, 401);
  const lines = ctx.logs.map((entry) => JSON.parse(entry) as LogLine);
  assert.ok(lines.some((entry) => entry.requestId === 'corr-123'));
});

test('security headers and problem responses for unknown routes', async (t) => {
  const ctx = await startApp();
  t.after(() => ctx.close());
  const response = await ctx.app.inject({ url: '/v1/nothing-here' });
  expectProblem(response, 404, 'ROUTE_NOT_FOUND');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.ok(response.headers['strict-transport-security']);
  assert.equal(response.headers['x-powered-by'], undefined);
});

test('rate limits: strict on sign-up and login, global elsewhere, never on probes', async (t) => {
  const ctx = await startApp({ AUTH_RATE_LIMIT_MAX: '3', RATE_LIMIT_MAX: '5' });
  t.after(() => ctx.close());

  const loginAttempt = () =>
    ctx.app.inject({
      method: 'POST',
      url: '/v1/sessions',
      payload: { email: uniqueEmail(), password: PASSWORD },
    });
  for (let i = 0; i < 3; i++) assert.equal((await loginAttempt()).statusCode, 401);
  const limited = await loginAttempt();
  expectProblem(limited, 429, 'RATE_LIMITED');
  assert.ok(limited.headers['retry-after']);

  const signUpAttempt = () =>
    ctx.app.inject({
      method: 'POST',
      url: '/v1/users',
      payload: { email: uniqueEmail(), name: 'x', password: 'short' },
    });
  for (let i = 0; i < 3; i++) assert.equal((await signUpAttempt()).statusCode, 422);
  expectProblem(await signUpAttempt(), 429, 'RATE_LIMITED');

  for (let i = 0; i < 5; i++) {
    assert.equal((await ctx.app.inject({ url: '/v1/tasks' })).statusCode, 401);
  }
  expectProblem(await ctx.app.inject({ url: '/v1/tasks' }), 429, 'RATE_LIMITED');
  assert.equal((await ctx.app.inject({ url: '/health/live' })).statusCode, 200);
});

test('an unexpected failure is a generic 500, logged with its request id; serving goes on', async (t) => {
  const ctx = await startApp();
  t.after(() => ctx.close());
  await ctx.pool.end(); // from now on, every query fails inside the driver

  const response = await ctx.app.inject({
    method: 'POST',
    url: '/v1/sessions',
    payload: { email: uniqueEmail(), password: PASSWORD },
  });
  const problem = expectProblem(response, 500, 'INTERNAL_ERROR');
  assert.equal(problem.detail, 'An unexpected error occurred.');
  assert.doesNotMatch(response.body, /pool|PersistenceError|\.ts:\d+/);

  const logged = ctx.logs
    .map((entry) => JSON.parse(entry) as LogLine)
    .find((entry) => entry.level === 'error' && entry.requestId === problem.requestId);
  assert.equal(logged?.err?.type, 'PersistenceError');
  assert.equal((await ctx.app.inject({ url: '/health/live' })).statusCode, 200);
});

test('credentials and tokens never reach the logs', async (t) => {
  const ctx = await startApp({ LOG_LEVEL: 'trace' });
  t.after(() => ctx.close());
  const account = await signUp(ctx.app);
  const login = (password: string) =>
    ctx.app.inject({
      method: 'POST',
      url: '/v1/sessions',
      payload: { email: account.email, password },
    });
  await login(PASSWORD);
  await login('wrong-password-123');
  await ctx.app.inject({ url: '/v1/users/me', headers: account.headers });
  // Even an explicit attempt to log them is masked.
  ctx.app.log.info({ req: { headers: account.headers }, body: { password: PASSWORD } }, 'attempt');

  const logs = ctx.logs.join('\n');
  assert.ok(logs.length > 0);
  for (const secret of [PASSWORD, 'wrong-password-123', account.token]) {
    assert.equal(logs.includes(secret), false, `secret leaked: ${secret.slice(0, 6)}...`);
  }
  assert.ok(logs.includes('[REDACTED]'));
});
