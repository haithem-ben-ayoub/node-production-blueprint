import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_SCRYPT_PARAMS,
  parseScryptHash,
  ScryptPasswordHasher,
} from '../../../src/infrastructure/crypto/scrypt-hasher.ts';

// Cheap parameters keep the suite fast; one test exercises the production parameters.
const hasher = new ScryptPasswordHasher({ N: 2 ** 10, r: 8, p: 1 });
const password = 'correct horse battery staple';

test('stores a self-describing hash: scrypt$N$r$p$salt$key', async () => {
  const stored = await hasher.hash(password);
  assert.match(stored, /^scrypt\$1024\$8\$1\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=$/);
  const parsed = parseScryptHash(stored);
  assert.equal(parsed?.salt.length, 16);
});

test('a random 16-byte salt makes two hashes of the same password differ', async () => {
  assert.notEqual(await hasher.hash(password), await hasher.hash(password));
});

test('verifies the right password and rejects any other, including whitespace changes', async () => {
  const stored = await hasher.hash(password);
  assert.equal(await hasher.verify(password, stored), true);
  assert.equal(await hasher.verify(`${password} `, stored), false);
  assert.equal(await hasher.verify(password.toUpperCase(), stored), false);
});

test('verify against no account (null) returns false after doing the work', async () => {
  assert.equal(await hasher.verify(password, null), false);
});

test('reads the parameters from the stored hash, not from the current configuration', async () => {
  const legacy = await new ScryptPasswordHasher({ N: 2 ** 11, r: 8, p: 1 }).hash(password);
  assert.equal(await hasher.verify(password, legacy), true);
});

test('malformed or out-of-range stored hashes never verify', async () => {
  const stored = await hasher.hash(password);
  const [, , r, p, salt, key] = stored.split('$');
  for (const bad of [
    '',
    'bcrypt$2b$10$abc',
    `scrypt$1000$${r ?? ''}$${p ?? ''}$${salt ?? ''}$${key ?? ''}`, // N not a power of two
    `scrypt$${String(2 ** 24)}$8$1$${salt ?? ''}$${key ?? ''}`, // N above the cap
    `scrypt$1024$8$1$${salt ?? ''}$AAAA`, // truncated key
  ]) {
    assert.equal(await hasher.verify(password, bad), false, bad);
  }
});

test('refuses to hash an input beyond the maximum length', async () => {
  await assert.rejects(hasher.hash('🐪'.repeat(129)), RangeError);
});

test('production parameters (N=2^15, r=8, p=3) hash and verify within Node memory limits', async () => {
  const production = new ScryptPasswordHasher(DEFAULT_SCRYPT_PARAMS);
  const stored = await production.hash(password);
  assert.match(stored, /^scrypt\$32768\$8\$3\$/);
  assert.equal(await production.verify(password, stored), true);
});
