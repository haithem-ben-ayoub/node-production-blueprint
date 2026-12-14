import { setTimeout as sleep } from 'node:timers/promises';
import { isAbortError } from '../abort.ts';
import { withTimeout } from './timeout.ts';

export interface RetryAttemptInfo {
  /** The attempt that just failed, starting at 1. */
  readonly attempt: number;
  /** How long the next attempt waits. */
  readonly delayMs: number;
  readonly error: unknown;
}

export interface RetryOptions {
  /** Total number of attempts, including the first one. Must be at least 1. */
  readonly maxAttempts: number;
  /** Upper bound of the first backoff; doubles at each attempt. */
  readonly baseDelayMs: number;
  /** Cap applied to the exponential bound before jitter. */
  readonly maxDelayMs: number;
  /** Per-attempt deadline. A timed-out attempt counts as a retryable failure. */
  readonly attemptTimeoutMs?: number | undefined;
  /** Filters retryable errors. Defaults to retrying every failure that is not a cancellation. */
  readonly shouldRetry?: ((error: unknown, attempt: number) => boolean) | undefined;
  /** Cancels the attempts and the backoff waits. Cancellation is never retried. */
  readonly signal?: AbortSignal | undefined;
  /** Observes each scheduled retry, e.g. to log it, without coupling this module to a logger. */
  readonly onRetry?: ((info: RetryAttemptInfo) => void) | undefined;
  /** Source of randomness in [0, 1). Injected by tests to make jitter deterministic. */
  readonly random?: (() => number) | undefined;
}

/**
 * "Full jitter" backoff: a uniform delay in [0, min(maxDelayMs, baseDelayMs * 2^(attempt-1))].
 * Spreading retries over the whole window avoids synchronised retry storms after an outage.
 */
export function computeBackoffDelay(
  attempt: number,
  options: Pick<RetryOptions, 'baseDelayMs' | 'maxDelayMs'>,
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(options.maxDelayMs, options.baseDelayMs * 2 ** (attempt - 1));
  return Math.round(random() * ceiling);
}

/**
 * Calls `operation` until it succeeds, a non-retryable error occurs or `maxAttempts` is reached,
 * waiting a jittered exponential backoff between attempts. Rejects with the last error.
 */
export async function retry<T>(
  operation: (signal: AbortSignal | undefined, attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const { maxAttempts, attemptTimeoutMs, signal, onRetry } = options;
  const shouldRetry = options.shouldRetry ?? (() => true);
  const random = options.random ?? Math.random;

  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError(`maxAttempts must be a positive integer, got ${String(maxAttempts)}`);
  }

  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return attemptTimeoutMs === undefined
        ? await operation(signal, attempt)
        : await withTimeout((attemptSignal) => operation(attemptSignal, attempt), {
            timeoutMs: attemptTimeoutMs,
            signal,
          });
    } catch (error) {
      const cancelled = signal?.aborted === true || isAbortError(error);
      if (cancelled || attempt >= maxAttempts || !shouldRetry(error, attempt)) {
        throw error;
      }
      const delayMs = computeBackoffDelay(attempt, options, random);
      onRetry?.({ attempt, delayMs, error });
      await sleep(delayMs, undefined, { signal });
    }
  }
}
