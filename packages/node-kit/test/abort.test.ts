import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { isAbortError } from '../src/index.ts';

test('recognises the reason of an aborted AbortController', () => {
  const controller = new AbortController();
  controller.abort();
  assert.equal(isAbortError(controller.signal.reason), true);
});

test('recognises the TimeoutError raised by AbortSignal.timeout()', async () => {
  const signal = AbortSignal.timeout(1);
  await sleep(20);
  assert.equal(isAbortError(signal.reason), true);
});

test('recognises the AbortError thrown by Node promise APIs', async () => {
  await assert.rejects(sleep(1_000, undefined, { signal: AbortSignal.abort() }), (error) =>
    isAbortError(error),
  );
});

test('rejects ordinary errors and non-error values', () => {
  assert.equal(isAbortError(new Error('boom')), false);
  assert.equal(isAbortError(Object.assign(new Error('x'), { code: 'ABORT_ERR' })), false);
  assert.equal(isAbortError({ name: 'AbortError' }), false);
  assert.equal(isAbortError(undefined), false);
});
