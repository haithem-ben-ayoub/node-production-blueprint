import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthService } from '../../../src/application/auth-service.ts';
import { UserService } from '../../../src/application/user-service.ts';
import { ConflictError, NotFoundError, UnauthorizedError } from '../../../src/domain/errors.ts';
import {
  FakeClock,
  FakeHasher,
  FakeTokens,
  InMemorySessionRepository,
  InMemoryUserRepository,
} from '../../support/fakes.ts';

const password = 'correct horse battery staple';

function setup() {
  const clock = new FakeClock();
  const users = new InMemoryUserRepository(clock);
  const sessions = new InMemorySessionRepository(clock);
  const hasher = new FakeHasher();
  const auth = new AuthService({
    users,
    sessions,
    hasher,
    tokens: new FakeTokens(),
    clock,
    sessionTtlMs: 3_600_000,
  });
  return { auth, users: new UserService({ users, sessions, hasher }) };
}

test('changePassword checks the current password and revokes every other session', async () => {
  const { auth, users } = setup();
  const { session: current } = await auth.signUp({
    email: 'ada@example.com',
    name: 'Ada',
    password,
  });
  const { session: other } = await auth.login({ email: 'ada@example.com', password });
  const principal = await auth.authenticate(current.token);

  await assert.rejects(
    users.changePassword(principal, {
      currentPassword: 'wrong password!',
      newPassword: 'a brand new passphrase',
    }),
    UnauthorizedError,
  );
  await users.changePassword(principal, {
    currentPassword: password,
    newPassword: 'a brand new passphrase',
  });

  await auth.authenticate(current.token);
  await assert.rejects(auth.authenticate(other.token), UnauthorizedError);
  await auth.login({ email: 'ada@example.com', password: 'a brand new passphrase' });
});

test('updateProfile normalises the email and reports conflicts', async () => {
  const { auth, users } = setup();
  await auth.signUp({ email: 'eve@example.com', name: 'Eve', password });
  const { session } = await auth.signUp({ email: 'ada@example.com', name: 'Ada', password });
  const principal = await auth.authenticate(session.token);

  assert.equal(
    (await users.updateProfile(principal, { email: ' ADA2@example.com' })).email,
    'ada2@example.com',
  );
  await assert.rejects(users.updateProfile(principal, { email: 'Eve@example.com' }), ConflictError);
});

test('deleteAccount removes the user', async () => {
  const { auth, users } = setup();
  const { session } = await auth.signUp({ email: 'ada@example.com', name: 'Ada', password });
  const principal = await auth.authenticate(session.token);
  await users.deleteAccount(principal);
  await assert.rejects(users.getProfile(principal), NotFoundError);
});
