import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampPageSize, decodeCursor, encodeCursor } from '../../../src/application/pagination.ts';
import { ValidationError } from '../../../src/domain/errors.ts';

const cursor = {
  createdAt: new Date('2026-03-01T10:20:30.123Z'),
  id: '0d8f7a8e-6f0e-4c1e-9a43-1c2b3d4e5f60',
};
const b64 = (value: string) => Buffer.from(value).toString('base64url');

test('cursor round-trips through an opaque URL-safe token', () => {
  const token = encodeCursor(cursor);
  assert.match(token, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeCursor(token), cursor);
});

test('decodeCursor rejects anything it did not produce', () => {
  const forged = [
    '',
    'not base64!',
    b64('not json'),
    b64('[]'),
    b64('null'),
    b64(JSON.stringify({ t: cursor.createdAt.toISOString() })),
    b64(JSON.stringify({ t: 'yesterday', i: cursor.id })),
    b64(JSON.stringify({ t: '2026-03-01', i: cursor.id })), // valid date, non-canonical form
    b64(JSON.stringify({ t: cursor.createdAt.toISOString(), i: "1' OR '1'='1" })),
    'A'.repeat(201),
  ];
  for (const token of forged) {
    assert.throws(() => decodeCursor(token), ValidationError, token);
  }
});

test('clampPageSize defaults and bounds the page size', () => {
  assert.equal(clampPageSize(undefined), 20);
  assert.equal(clampPageSize(100), 100);
  for (const bad of [0, 101, 2.5, -1]) assert.throws(() => clampPageSize(bad), ValidationError);
});
