import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  expectProblem,
  PASSWORD,
  signUp,
  startApp,
  uniqueEmail,
  type TestContext,
} from './helpers.ts';

let ctx: TestContext;
before(async () => {
  ctx = await startApp();
});
after(async () => {
  await ctx.close();
});

const login = (email: string, password = PASSWORD) =>
  ctx.app.inject({ method: 'POST', url: '/v1/sessions', payload: { email, password } });
const tokenOf = (response: { body: string }) =>
  (JSON.parse(response.body) as { session: { token: string } }).session.token;
const me = (token: string) =>
  ctx.app.inject({ url: '/v1/users/me', headers: { authorization: `Bearer ${token}` } });

test('sign-up returns the normalised user and a session, never cacheable', async () => {
  const email = uniqueEmail();
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/v1/users',
    payload: { email: `  ${email.toUpperCase()} `, name: 'Ada', password: PASSWORD },
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['location'], '/v1/users/me');
  const body = response.json<{
    user: Record<string, unknown>;
    session: { token: string; tokenType: string };
  }>();
  assert.equal(body.user['email'], email);
  assert.deepEqual(Object.keys(body.user).sort(), [
    'createdAt',
    'email',
    'id',
    'name',
    'updatedAt',
  ]);
  assert.equal(body.session.tokenType, 'Bearer');

  const profile = await me(body.session.token);
  assert.equal(profile.statusCode, 200);
  assert.equal(profile.headers['cache-control'], 'no-store');
});

test('a duplicate email, in any case, is a 409 problem', async () => {
  const { email } = await signUp(ctx.app);
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/v1/users',
    payload: { email: email.toUpperCase(), name: 'Eve', password: PASSWORD },
  });
  expectProblem(response, 409, 'CONFLICT');
});

test('a short password is a 422 naming the field; an unknown field is a 400', async () => {
  const weak = await ctx.app.inject({
    method: 'POST',
    url: '/v1/users',
    payload: { email: uniqueEmail(), name: 'Ada', password: 'short' },
  });
  assert.equal(expectProblem(weak, 422, 'VALIDATION_FAILED').errors?.[0]?.field, 'password');

  const extra = await ctx.app.inject({
    method: 'POST',
    url: '/v1/users',
    payload: { email: uniqueEmail(), name: 'Ada', password: PASSWORD, isAdmin: true },
  });
  expectProblem(extra, 400, 'INVALID_REQUEST');
});

test('wrong password and unknown account give the same 401 with a Bearer challenge', async () => {
  const { email } = await signUp(ctx.app);
  const wrong = expectProblem(await login(email, `${PASSWORD}!`), 401, 'UNAUTHENTICATED');
  const unknown = expectProblem(await login(uniqueEmail()), 401, 'UNAUTHENTICATED');
  assert.equal(wrong.detail, unknown.detail);
  assert.equal((await login(email, 'x')).headers['www-authenticate'], 'Bearer realm="task-api"');
});

test('protected routes reject missing, malformed and unknown tokens', async () => {
  for (const authorization of [undefined, 'Basic abc', 'Bearer', `Bearer ${'A'.repeat(43)}`]) {
    const response = await ctx.app.inject({
      url: '/v1/users/me',
      headers: authorization === undefined ? {} : { authorization },
    });
    expectProblem(response, 401, 'UNAUTHENTICATED');
  }
});

test('logout revokes the current session only; logout-all revokes every session', async () => {
  const account = await signUp(ctx.app);
  const second = tokenOf(await login(account.email));
  const third = tokenOf(await login(account.email));

  const logout = await ctx.app.inject({
    method: 'DELETE',
    url: '/v1/sessions/current',
    headers: account.headers,
  });
  assert.equal(logout.statusCode, 204);
  assert.equal((await me(account.token)).statusCode, 401);
  assert.equal((await me(second)).statusCode, 200);

  const all = await ctx.app.inject({
    method: 'DELETE',
    url: '/v1/sessions',
    headers: { authorization: `Bearer ${second}` },
  });
  assert.equal(all.statusCode, 204);
  assert.equal((await me(second)).statusCode, 401);
  assert.equal((await me(third)).statusCode, 401);
});

test('changing the password keeps the current session and revokes the others', async () => {
  const account = await signUp(ctx.app);
  const other = tokenOf(await login(account.email));
  const newPassword = 'another long passphrase';
  const change = (currentPassword: string) =>
    ctx.app.inject({
      method: 'PUT',
      url: '/v1/users/me/password',
      headers: account.headers,
      payload: { currentPassword, newPassword },
    });

  expectProblem(await change('not the password'), 401);
  assert.equal((await change(PASSWORD)).statusCode, 204);

  assert.equal((await me(account.token)).statusCode, 200);
  assert.equal((await me(other)).statusCode, 401);
  assert.equal((await login(account.email)).statusCode, 401);
  assert.equal((await login(account.email, newPassword)).statusCode, 201);
});

test('profile update reports an email taken by someone else as 409', async () => {
  const taken = await signUp(ctx.app);
  const account = await signUp(ctx.app);
  const response = await ctx.app.inject({
    method: 'PATCH',
    url: '/v1/users/me',
    headers: account.headers,
    payload: { email: taken.email },
  });
  expectProblem(response, 409, 'CONFLICT');
});

test('deleting the account revokes its sessions and its credentials', async () => {
  const account = await signUp(ctx.app);
  const deleted = await ctx.app.inject({
    method: 'DELETE',
    url: '/v1/users/me',
    headers: account.headers,
  });
  assert.equal(deleted.statusCode, 204);
  expectProblem(await me(account.token), 401);
  expectProblem(await login(account.email), 401);
});
