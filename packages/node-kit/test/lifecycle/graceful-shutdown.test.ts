import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  installGracefulShutdown,
  OperationTimeoutError,
  type GracefulShutdownOptions,
  type ShutdownEvent,
  type ShutdownHook,
} from '../../src/index.ts';

function setup(hooks: readonly ShutdownHook[], overrides: Partial<GracefulShutdownOptions> = {}) {
  const signals = new EventEmitter();
  const events: ShutdownEvent[] = [];
  const exits: number[] = [];
  const { promise: completed, resolve } = Promise.withResolvers<undefined>();
  const shutdown = installGracefulShutdown({
    hooks,
    timeoutMs: 1_000,
    signalSource: signals,
    exit: (code) => {
      exits.push(code);
      resolve(undefined);
    },
    onEvent: (event) => events.push(event),
    ...overrides,
  });
  return { signals, events, exits, shutdown, completed };
}

const recorder = (log: string[], name: string, delayMs = 0): ShutdownHook => ({
  name,
  close: async () => {
    await sleep(delayMs);
    log.push(name);
  },
});

test('runs hooks sequentially in declaration order, then exits with 0', async () => {
  const log: string[] = [];
  // Delays decrease so that any concurrency would reverse the order.
  const ctx = setup([recorder(log, 'http', 30), recorder(log, 'db', 10), recorder(log, 'logger')]);
  ctx.signals.emit('SIGTERM');
  await ctx.completed;
  assert.deepEqual(log, ['http', 'db', 'logger']);
  assert.deepEqual(ctx.exits, [0]);
  assert.deepEqual(ctx.events[0], {
    type: 'started',
    reason: { kind: 'signal', signal: 'SIGTERM' },
  });
});

test('aborts the public signal as soon as shutdown starts', async () => {
  const seen: boolean[] = [];
  const ctx = setup([
    {
      name: 'probe',
      close: () => {
        seen.push(ctx.shutdown.signal.aborted);
      },
    },
  ]);
  assert.equal(ctx.shutdown.signal.aborted, false);
  ctx.signals.emit('SIGINT');
  await ctx.completed;
  assert.deepEqual(seen, [true]);
});

test('is idempotent: repeated signals and calls share one run and one exit', async () => {
  const log: string[] = [];
  const ctx = setup([recorder(log, 'only', 20)]);
  ctx.signals.emit('SIGTERM');
  ctx.signals.emit('SIGINT');
  ctx.signals.emit('SIGTERM');
  const [first, second] = [
    ctx.shutdown.shutdown({ kind: 'signal', signal: 'SIGTERM' }),
    ctx.shutdown.shutdown({ kind: 'fatal', error: new Error('late') }),
  ];
  assert.equal(first, second);
  assert.equal(await first, 0);
  assert.deepEqual(log, ['only']);
  assert.deepEqual(ctx.exits, [0]);
  assert.equal(ctx.events.filter((e) => e.type === 'ignored-repeat').length, 4);
});

test('keeps closing the remaining hooks when one rejects, and exits with 1', async () => {
  const log: string[] = [];
  const failure = new Error('pool close failed');
  const ctx = setup([
    recorder(log, 'http'),
    {
      name: 'db',
      close: () => {
        throw failure;
      },
    },
    recorder(log, 'logger'),
  ]);
  ctx.signals.emit('SIGTERM');
  await ctx.completed;
  assert.deepEqual(log, ['http', 'logger']);
  assert.deepEqual(ctx.exits, [1]);
  const failed = ctx.events.find((e) => e.type === 'hook-failed');
  assert.equal(failed?.type === 'hook-failed' ? failed.error : undefined, failure);
});

test('exits with 1 after a fatal error even when every hook succeeds', async () => {
  const ctx = setup([recorder([], 'http')]);
  assert.equal(await ctx.shutdown.shutdown({ kind: 'fatal', error: new Error('bug') }), 1);
  assert.deepEqual(ctx.exits, [1]);
});

test('past the deadline: aborts the running hook, skips the rest, exits with 1', async () => {
  let deadlineReason: unknown;
  const log: string[] = [];
  const ctx = setup(
    [
      {
        name: 'stuck',
        close: (deadline) =>
          new Promise<void>((resolve) => {
            deadline.addEventListener('abort', () => {
              deadlineReason = deadline.reason;
              resolve();
            });
          }),
      },
      recorder(log, 'never'),
    ],
    { timeoutMs: 30 },
  );
  ctx.signals.emit('SIGTERM');
  await ctx.completed;
  await sleep(5);
  assert.deepEqual(ctx.exits, [1]);
  assert.ok(deadlineReason instanceof OperationTimeoutError);
  assert.deepEqual(log, []);
  assert.deepEqual(
    ctx.events.map((e) => e.type),
    // The stuck hook settles on abort after the exit; the loop then skips what is left.
    ['started', 'timed-out', 'completed', 'hook-succeeded', 'hook-skipped'],
  );
});

test('clears the deadline timer once hooks finish, leaving no pending handle', async () => {
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
  const ctx = setup([recorder([], 'quick')], { timeoutMs: 60_000 });
  const before = timers();
  await ctx.shutdown.shutdown({ kind: 'signal', signal: 'SIGTERM' });
  // A leaked 60 s deadline would show up here as one extra Timeout resource.
  assert.equal(timers(), before);
});

test('a throwing observer does not prevent the shutdown', async () => {
  const log: string[] = [];
  const ctx = setup([recorder(log, 'http')], {
    onEvent: () => {
      throw new Error('logger down');
    },
  });
  ctx.signals.emit('SIGTERM');
  await ctx.completed;
  assert.deepEqual(log, ['http']);
});

test('dispose removes the signal listeners', () => {
  const ctx = setup([]);
  assert.equal(ctx.signals.listenerCount('SIGTERM'), 1);
  ctx.shutdown.dispose();
  assert.equal(ctx.signals.listenerCount('SIGTERM'), 0);
  assert.equal(ctx.signals.listenerCount('SIGINT'), 0);
});

test(
  'handles real SIGTERM signals in a child process',
  {
    skip: process.platform === 'win32' && 'POSIX signals cannot be delivered to a child on Windows',
  },
  async () => {
    const fixture = fileURLToPath(new URL('../fixtures/shutdown-child.ts', import.meta.url));
    const child = spawn(process.execPath, [fixture], { stdio: ['ignore', 'pipe', 'inherit'] });
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      // The second signal is sent once the first is being handled: back-to-back standard signals
      // may be merged by the kernel.
      if (chunk.includes('ready')) child.kill('SIGTERM');
      if (chunk.includes('started')) child.kill('SIGTERM');
    });
    const [code] = (await once(child, 'exit')) as [number | null];
    assert.equal(code, 0);
    assert.deepEqual(stdout.trim().split('\n'), [
      'ready',
      'started',
      'ignored-repeat',
      'closed:first',
      'closed:second',
      'exit:0',
    ]);
  },
);
