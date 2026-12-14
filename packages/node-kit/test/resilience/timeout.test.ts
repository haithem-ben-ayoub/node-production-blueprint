import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { isAbortError, OperationTimeoutError, withTimeout } from '../../src/index.ts';

test('resolves with the operation result before the deadline', async () => {
  const value = await withTimeout(() => Promise.resolve(42), { timeoutMs: 1_000 });
  assert.equal(value, 42);
});

test('rejects with OperationTimeoutError and aborts the signal given to the operation', async () => {
  let seen: AbortSignal | undefined;
  await assert.rejects(
    withTimeout(
      (signal) => {
        seen = signal;
        return sleep(5_000, undefined, { signal });
      },
      { timeoutMs: 20 },
    ),
    (error) => error instanceof OperationTimeoutError && error.timeoutMs === 20,
  );
  assert.equal(seen?.aborted, true);
});

test('settles at the deadline even when the operation ignores its signal', async () => {
  const started = performance.now();
  const never = new Promise<never>(() => undefined);
  await assert.rejects(
    withTimeout(() => never, { timeoutMs: 20 }),
    OperationTimeoutError,
  );
  assert.ok(performance.now() - started < 1_000);
});

test('rejects with the caller reason when the caller aborts first', async () => {
  const controller = new AbortController();
  const pending = withTimeout((signal) => sleep(5_000, undefined, { signal }), {
    timeoutMs: 5_000,
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(pending, (error) => isAbortError(error));
});

test('does not start the operation when the caller signal is already aborted', async () => {
  let called = false;
  await assert.rejects(
    withTimeout(
      () => {
        called = true;
        return Promise.resolve();
      },
      { timeoutMs: 1_000, signal: AbortSignal.abort() },
    ),
    (error) => isAbortError(error),
  );
  assert.equal(called, false);
});

test('turns a synchronous throw into a rejection', async () => {
  await assert.rejects(
    withTimeout(
      () => {
        throw new Error('sync failure');
      },
      { timeoutMs: 1_000 },
    ),
    /sync failure/,
  );
});

test('OperationTimeoutError is a retryable failure, not a cancellation', () => {
  assert.equal(isAbortError(new OperationTimeoutError(10)), false);
});
