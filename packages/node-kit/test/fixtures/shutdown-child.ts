// Child process driven by graceful-shutdown.test.ts: it waits for real POSIX signals.
import { setTimeout as sleep } from 'node:timers/promises';
import { installGracefulShutdown } from '../../src/index.ts';

const keepAlive = setInterval(() => undefined, 60_000);

installGracefulShutdown({
  timeoutMs: 5_000,
  hooks: [
    {
      name: 'first',
      close: async () => {
        await sleep(300);
        console.log('closed:first');
      },
    },
    {
      name: 'second',
      close: () => {
        clearInterval(keepAlive);
        console.log('closed:second');
      },
    },
  ],
  onEvent: (event) => {
    if (event.type === 'started') console.log('started');
    if (event.type === 'ignored-repeat') console.log('ignored-repeat');
    if (event.type === 'completed') console.log(`exit:${String(event.exitCode)}`);
  },
});

console.log('ready');
