import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ValidationError } from '../../../src/domain/errors.ts';
import {
  assertAcceptablePassword,
  normalizeEmail,
  normalizeName,
} from '../../../src/domain/user.ts';

test('normalizeEmail trims and lower-cases so that identity is case-insensitive', () => {
  assert.equal(normalizeEmail('  Ada.Lovelace@Example.COM '), 'ada.lovelace@example.com');
});

test('normalizeEmail rejects malformed or oversized addresses', () => {
  for (const bad of ['', 'no-at-sign', 'a@b', 'two@@example.com', 'sp ace@example.com']) {
    assert.throws(() => normalizeEmail(bad), ValidationError, bad);
  }
  assert.throws(() => normalizeEmail(`${'a'.repeat(250)}@example.com`), ValidationError);
});

test('normalizeName trims and bounds the length', () => {
  assert.equal(normalizeName('  Ada  '), 'Ada');
  assert.throws(() => normalizeName('   '), ValidationError);
  assert.throws(() => normalizeName('x'.repeat(101)), ValidationError);
});

test('password policy is length-based, counts characters and never trims', () => {
  assert.doesNotThrow(() => {
    assertAcceptablePassword('correct horse battery staple');
  });
  assert.doesNotThrow(() => {
    assertAcceptablePassword('🐪'.repeat(12)); // 12 characters, 48 bytes
  });
  assert.throws(() => {
    assertAcceptablePassword('short');
  }, ValidationError);
  // 11 visible characters padded with spaces: spaces count, nothing is trimmed away.
  assert.doesNotThrow(() => {
    assertAcceptablePassword(' 12345678901');
  });
  assert.throws(() => {
    assertAcceptablePassword('x'.repeat(129));
  }, ValidationError);
});

test('validation errors name the offending field', () => {
  assert.throws(
    () => {
      assertAcceptablePassword('short', 'newPassword');
    },
    (error) => error instanceof ValidationError && error.issues[0]?.field === 'newPassword',
  );
});
