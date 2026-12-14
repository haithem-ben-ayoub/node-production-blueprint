/**
 * Raised by {@link withTimeout} when the deadline elapses before the operation settles.
 *
 * It is deliberately *not* an `AbortError`/`TimeoutError`: a timed-out attempt is a failure that a
 * caller may retry, whereas an abort requested by the caller is a cancellation that must stop
 * everything. `isAbortError()` therefore returns `false` for this class.
 */
export class OperationTimeoutError extends Error {
  override readonly name = 'OperationTimeoutError';
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`Operation timed out after ${String(timeoutMs)} ms`);
    this.timeoutMs = timeoutMs;
  }
}

export interface WithTimeoutOptions {
  readonly timeoutMs: number;
  /** Caller cancellation; combined with the deadline through `AbortSignal.any()`. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * Runs `operation` with a deadline. The operation receives a signal that aborts on whichever comes
 * first, the caller's signal or the deadline, and should pass it on to the I/O it starts.
 *
 * The returned promise settles at the deadline even if the operation ignores its signal:
 * - deadline reached: rejects with {@link OperationTimeoutError};
 * - caller aborted: rejects with the caller signal's `reason`.
 */
export async function withTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  options: WithTimeoutOptions,
): Promise<T> {
  const { timeoutMs, signal: callerSignal } = options;
  callerSignal?.throwIfAborted();

  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort(new OperationTimeoutError(timeoutMs));
  }, timeoutMs);
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline.signal]) : deadline.signal;

  try {
    return await new Promise<T>((resolve, reject) => {
      // Registered before the operation starts, so the deadline always wins the race against an
      // operation that reacts to the same abort event with its own error.
      signal.addEventListener(
        'abort',
        () => {
          // A reason is `any` by type; `abort()` without argument yields a DOMException AbortError.
          const reason: unknown = signal.reason;
          reject(
            reason instanceof Error ? reason : new Error('Operation aborted', { cause: reason }),
          );
        },
        { once: true },
      );
      // Wrapping in an async function turns a synchronous throw into a rejection.
      void (async () => operation(signal))().then(resolve, reject);
    });
  } finally {
    clearTimeout(timer);
  }
}
