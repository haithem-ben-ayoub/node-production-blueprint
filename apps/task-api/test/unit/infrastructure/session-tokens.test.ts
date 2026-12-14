import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { sessionTokens } from '../../../src/infrastructure/crypto/session-tokens.ts';

test('issues 256-bit base64url tokens and stores only their SHA-256 digest', () => {
  const { token, tokenHash } = sessionTokens.issue();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(token, 'base64url').length, 32);
  assert.equal(tokenHash, createHash('sha256').update(token).digest('hex'));
  assert.equal(sessionTokens.digest(token), tokenHash);
});

test('tokens are unique', () => {
  const tokens = new Set(Array.from({ length: 1_000 }, () => sessionTokens.issue().token));
  assert.equal(tokens.size, 1_000);
});

test('digest rejects anything that cannot be an issued token', () => {
  for (const bad of ['', 'short', `${'a'.repeat(43)}=`, 'a'.repeat(44), `${'a'.repeat(42)}!`]) {
    assert.equal(sessionTokens.digest(bad), null, bad);
  }
});
