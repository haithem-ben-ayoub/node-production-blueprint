/**
 * Tells whether `error` is a cancellation rather than a failure: the `AbortError` raised by an
 * aborted `AbortSignal` (or by Node APIs such as `timers/promises` and `stream.pipeline`), or the
 * `TimeoutError` raised by `AbortSignal.timeout()`.
 *
 * Callers use it to stop retrying and to avoid logging an intentional cancellation as an error.
 */
export function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}
