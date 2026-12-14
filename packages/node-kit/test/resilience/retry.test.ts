import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  computeBackoffDelay,
  isAbortError,
  OperationTimeoutError,
  retry,
  type RetryAttemptInfo,
} from '../../src/index.ts';

const fast = { baseDelayMs: 1, maxDelayMs: 1, random: () => 0 } as const;

function failTimes(failures: number, error: Error = new Error('transient')) {
  let calls = 0;
  const operation = () => {
    calls++;
    return calls <= failures ? Promise.reject(error) : Promise.resolve(`ok after ${String(calls)}`);
  };
  return { operation, calls: () => calls };
}

test('full jitter stays within the exponential window and honours the cap', () => {
  const options = { baseDelayMs: 100, maxDelayMs: 1_000 };
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((attempt) => computeBackoffDelay(attempt, options, () => 0.999_999)),
    [100, 200, 400, 800, 1_000],
  );
  assert.equal(
    computeBackoffDelay(3, options, () => 0),
    0,
  );
  assert.equal(
    computeBackoffDelay(3, options, () => 0.5),
    200,
  );
});

test('returns as soon as an attempt succeeds', async () => {
  const { operation, calls } = failTimes(2);
  assert.equal(await retry(operation, { maxAttempts: 5, ...fast }), 'ok after 3');
  assert.equal(calls(), 3);
});

test('rejects with the last error once maxAttempts is reached', async () => {
  const { operation, calls } = failTimes(10);
  await assert.rejects(retry(operation, { maxAttempts: 3, ...fast }), /transient/);
  assert.equal(calls(), 3);
});

test('reports each retry through onRetry with the computed delay', async () => {
  const { operation } = failTimes(3);
  const retries: RetryAttemptInfo[] = [];
  await retry(operation, {
    maxAttempts: 4,
    baseDelayMs: 10,
    maxDelayMs: 15,
    random: () => 0.5,
    onRetry: (info) => retries.push(info),
  });
  assert.deepEqual(
    retries.map(({ attempt, delayMs }) => ({ attempt, delayMs })),
    [
      { attempt: 1, delayMs: 5 },
      { attempt: 2, delayMs: 8 },
      { attempt: 3, delayMs: 8 },
    ],
  );
  assert.ok(retries.every(({ error }) => error instanceof Error));
});

test('stops immediately when shouldRetry rejects the error', async () => {
  const { operation, calls } = failTimes(10, new TypeError('bug'));
  await assert.rejects(
    retry(operation, { maxAttempts: 5, ...fast, shouldRetry: (e) => !(e instanceof TypeError) }),
    TypeError,
  );
  assert.equal(calls(), 1);
});

test('never retries a cancellation raised by the operation', async () => {
  const { operation, calls } = failTimes(10, new DOMException('stop', 'AbortError'));
  await assert.rejects(retry(operation, { maxAttempts: 5, ...fast }), (e) => isAbortError(e));
  assert.equal(calls(), 1);
});

test('aborting the caller signal interrupts the backoff wait', async () => {
  const controller = new AbortController();
  const { operation, calls } = failTimes(10);
  const started = performance.now();
  const pending = retry(operation, {
    maxAttempts: 5,
    baseDelayMs: 10_000,
    maxDelayMs: 10_000,
    random: () => 1,
    signal: controller.signal,
    onRetry: () => {
      controller.abort();
    },
  });
  await assert.rejects(pending, (e) => isAbortError(e));
  assert.equal(calls(), 1);
  assert.ok(performance.now() - started < 1_000);
});

test('a timed-out attempt is retried, and the next attempt gets a fresh deadline', async () => {
  const signals: (AbortSignal | undefined)[] = [];
  const result = await retry(
    async (signal, attempt) => {
      signals.push(signal);
      if (attempt === 1) await sleep(5_000, undefined, { signal });
      return attempt;
    },
    { maxAttempts: 3, ...fast, attemptTimeoutMs: 20 },
  );
  assert.equal(result, 2);
  const [first, second] = signals;
  assert.ok(first && second);
  assert.equal(first.aborted, true);
  assert.ok(first.reason instanceof OperationTimeoutError);
  assert.equal(second.aborted, false);
});

test('rejects an invalid maxAttempts', async () => {
  await assert.rejects(
    retry(() => Promise.resolve(1), { maxAttempts: 0, ...fast }),
    RangeError,
  );
});
