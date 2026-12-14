import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthService } from '../../../src/application/auth-service.ts';
import { ConflictError, UnauthorizedError, ValidationError } from '../../../src/domain/errors.ts';
import {
  FakeClock,
  FakeHasher,
  FakeTokens,
  InMemorySessionRepository,
  InMemoryUserRepository,
} from '../../support/fakes.ts';

const HOUR = 3_600_000;
const password = 'correct horse battery staple';

function setup() {
  const clock = new FakeClock();
  const users = new InMemoryUserRepository(clock);
  const sessions = new InMemorySessionRepository(clock);
  const hasher = new FakeHasher();
  const tokens = new FakeTokens();
  const auth = new AuthService({ users, sessions, hasher, tokens, clock, sessionTtlMs: 24 * HOUR });
  return { clock, users, sessions, hasher, auth };
}

test('signUp normalises the email, stores only a hash and opens a session', async () => {
  const { auth, users, clock } = setup();
  const { user, session } = await auth.signUp({ email: ' Ada@Example.com', name: 'Ada', password });
  assert.equal(user.email, 'ada@example.com');
  assert.equal('passwordHash' in user, false);
  assert.notEqual(users.rows.get(user.id)?.passwordHash, password);
  assert.equal(session.expiresAt.getTime(), clock.now().getTime() + 24 * HOUR);
  assert.deepEqual(await auth.authenticate(session.token), {
    userId: user.id,
    sessionId: (await auth.authenticate(session.token)).sessionId,
  });
});

test('signUp rejects a duplicate email regardless of case', async () => {
  const { auth } = setup();
  await auth.signUp({ email: 'ada@example.com', name: 'Ada', password });
  await assert.rejects(
    auth.signUp({ email: 'ADA@example.com', name: 'Eve', password }),
    ConflictError,
  );
});

test('signUp validates before hashing', async () => {
  const { auth, hasher } = setup();
  await assert.rejects(
    auth.signUp({ email: 'ada@example.com', name: 'Ada', password: 'short' }),
    ValidationError,
  );
  assert.equal(hasher.hashes, 0);
});

test('login succeeds with the right credentials, email case and spacing ignored', async () => {
  const { auth } = setup();
  const { user } = await auth.signUp({ email: 'ada@example.com', name: 'Ada', password });
  const result = await auth.login({ email: '  ADA@example.com ', password });
  assert.equal(result.user.id, user.id);
  assert.equal('passwordHash' in result.user, false);
});

test('unknown email and wrong password fail identically, and both run a verification', async () => {
  const { auth, hasher } = setup();
  await auth.signUp({ email: 'ada@example.com', name: 'Ada', password });

  const unknown = await auth.login({ email: 'eve@example.com', password }).catch((e: unknown) => e);
  const wrong = await auth
    .login({ email: 'ada@example.com', password: `${password}!` })
    .catch((e: unknown) => e);
  const malformed = await auth.login({ email: 'not-an-email', password }).catch((e: unknown) => e);

  for (const error of [unknown, wrong, malformed]) {
    assert.ok(error instanceof UnauthorizedError);
    assert.equal(error.message, 'Invalid email or password');
  }
  // Constant-time policy: the hasher is called on every path, with `null` when there is no account.
  assert.deepEqual(
    hasher.verifications.map((v) => v.stored === null),
    [true, false, true],
  );
});

test('an over-long password is refused before any hashing', async () => {
  const { auth, hasher } = setup();
  await assert.rejects(
    auth.login({ email: 'ada@example.com', password: 'x'.repeat(129) }),
    UnauthorizedError,
  );
  assert.equal(hasher.verifications.length, 0);
});

test('authenticate rejects malformed, unknown and expired tokens', async () => {
  const { auth, clock } = setup();
  const { session } = await auth.signUp({ email: 'ada@example.com', name: 'Ada', password });
  await assert.rejects(auth.authenticate('garbage'), UnauthorizedError);
  await assert.rejects(auth.authenticate('tok-999'), UnauthorizedError);

  clock.advance(24 * HOUR - 1);
  await auth.authenticate(session.token);
  clock.advance(1);
  await assert.rejects(auth.authenticate(session.token), UnauthorizedError);
});

test('logout revokes only the current session; logoutAll revokes every session', async () => {
  const { auth } = setup();
  const { session: first } = await auth.signUp({ email: 'ada@example.com', name: 'Ada', password });
  const { session: second } = await auth.login({ email: 'ada@example.com', password });
  const { session: third } = await auth.login({ email: 'ada@example.com', password });

  await auth.logout(await auth.authenticate(first.token));
  await assert.rejects(auth.authenticate(first.token), UnauthorizedError);
  const principal = await auth.authenticate(second.token);

  assert.equal(await auth.logoutAll(principal), 2);
  await assert.rejects(auth.authenticate(second.token), UnauthorizedError);
  await assert.rejects(auth.authenticate(third.token), UnauthorizedError);
});
