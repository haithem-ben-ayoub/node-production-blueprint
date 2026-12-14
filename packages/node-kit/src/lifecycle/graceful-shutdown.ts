import { OperationTimeoutError } from '../resilience/timeout.ts';

export type ShutdownReason =
  | { readonly kind: 'signal'; readonly signal: NodeJS.Signals }
  | { readonly kind: 'fatal'; readonly error: unknown };

export interface ShutdownHook {
  /** Used in events and logs. */
  readonly name: string;
  /**
   * Releases one resource. Receives a signal aborted when the global deadline elapses, so that a
   * slow close can give up early (e.g. by destroying remaining sockets).
   */
  readonly close: (deadline: AbortSignal) => Promise<void> | void;
}

export type ShutdownEvent =
  | { readonly type: 'started'; readonly reason: ShutdownReason }
  | { readonly type: 'ignored-repeat'; readonly reason: ShutdownReason }
  | { readonly type: 'hook-succeeded'; readonly hook: string; readonly durationMs: number }
  | {
      readonly type: 'hook-failed';
      readonly hook: string;
      readonly durationMs: number;
      readonly error: unknown;
    }
  | { readonly type: 'hook-skipped'; readonly hook: string }
  | { readonly type: 'timed-out'; readonly timeoutMs: number }
  | { readonly type: 'completed'; readonly exitCode: number };

/** The subset of `process` used to subscribe to signals; injected by tests. */
export interface SignalSource {
  on(signal: NodeJS.Signals, listener: () => void): unknown;
  off(signal: NodeJS.Signals, listener: () => void): unknown;
}

export interface GracefulShutdownOptions {
  /** Closed one after the other, in this exact order. */
  readonly hooks: readonly ShutdownHook[];
  /** Global deadline for all hooks. Past it, remaining hooks are skipped and the exit code is 1. */
  readonly timeoutMs: number;
  /** Defaults to SIGTERM (orchestrators) and SIGINT (Ctrl+C). */
  readonly signals?: readonly NodeJS.Signals[] | undefined;
  /** Defaults to `process`. */
  readonly signalSource?: SignalSource | undefined;
  /** Called once, after the hooks. Defaults to `process.exit`. */
  readonly exit?: ((code: number) => void) | undefined;
  /** Observes the shutdown, e.g. to log it. An observer that throws cannot break the shutdown. */
  readonly onEvent?: ((event: ShutdownEvent) => void) | undefined;
}

export interface GracefulShutdown {
  /** Aborted as soon as shutdown starts: readiness checks use it to report "not ready". */
  readonly signal: AbortSignal;
  /**
   * Starts the shutdown and resolves with the exit code passed to `exit`. Idempotent: later calls,
   * like a second SIGTERM, return the same promise and start nothing new.
   */
  shutdown(reason: ShutdownReason): Promise<number>;
  /** Removes the signal listeners. */
  dispose(): void;
}

/**
 * Turns termination signals (and fatal errors reported through `shutdown()`) into an ordered,
 * bounded release of resources followed by a single `exit`.
 *
 * Exit code: 0 after a signal when every hook succeeded; 1 after a fatal error, a failed hook or
 * the deadline. A failing hook never prevents the following ones from running.
 */
export function installGracefulShutdown(options: GracefulShutdownOptions): GracefulShutdown {
  const {
    hooks,
    timeoutMs,
    signals = ['SIGTERM', 'SIGINT'],
    signalSource = process,
    exit = (code: number) => process.exit(code),
    onEvent,
  } = options;

  const started = new AbortController();
  let running: Promise<number> | undefined;

  const emit = (event: ShutdownEvent): void => {
    try {
      onEvent?.(event);
    } catch {
      // A faulty observer must not leave resources open.
    }
  };

  async function runHooks(deadline: AbortSignal): Promise<boolean> {
    let allSucceeded = true;
    for (const hook of hooks) {
      if (deadline.aborted) {
        emit({ type: 'hook-skipped', hook: hook.name });
        continue;
      }
      const startedAt = performance.now();
      try {
        await hook.close(deadline);
        emit({
          type: 'hook-succeeded',
          hook: hook.name,
          durationMs: performance.now() - startedAt,
        });
      } catch (error) {
        allSucceeded = false;
        emit({
          type: 'hook-failed',
          hook: hook.name,
          durationMs: performance.now() - startedAt,
          error,
        });
      }
    }
    return allSucceeded;
  }

  async function run(reason: ShutdownReason): Promise<number> {
    emit({ type: 'started', reason });
    started.abort(reason);

    const deadline = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timed-out'>((resolve) => {
      timer = setTimeout(() => {
        resolve('timed-out');
      }, timeoutMs);
    });

    let exitCode = reason.kind === 'fatal' ? 1 : 0;
    try {
      const outcome = await Promise.race([runHooks(deadline.signal), timedOut]);
      if (outcome === 'timed-out') {
        deadline.abort(new OperationTimeoutError(timeoutMs));
        emit({ type: 'timed-out', timeoutMs });
        exitCode = 1;
      } else if (!outcome) {
        exitCode = 1;
      }
    } finally {
      clearTimeout(timer);
    }

    emit({ type: 'completed', exitCode });
    exit(exitCode);
    return exitCode;
  }

  function shutdown(reason: ShutdownReason): Promise<number> {
    if (running) {
      emit({ type: 'ignored-repeat', reason });
      return running;
    }
    running = run(reason);
    return running;
  }

  // `on` rather than `once`: with `once`, a second Ctrl+C would hit Node's default handler and
  // kill the process in the middle of the shutdown.
  const listeners = signals.map((signal) => {
    const listener = (): void => {
      void shutdown({ kind: 'signal', signal });
    };
    signalSource.on(signal, listener);
    return { signal, listener };
  });

  return {
    signal: started.signal,
    shutdown,
    dispose: () => {
      for (const { signal, listener } of listeners) signalSource.off(signal, listener);
    },
  };
}
