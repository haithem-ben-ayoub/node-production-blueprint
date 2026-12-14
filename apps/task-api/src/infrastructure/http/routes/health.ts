import { withTimeout } from '@blueprint/node-kit';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

export interface Readiness {
  /** Aborted when shutdown starts: from then on the instance reports "not ready". */
  readonly shuttingDown: AbortSignal;
  /** Resolves when dependencies answer; should honour `signal`. */
  readonly check: (signal: AbortSignal) => Promise<void>;
}

export const healthRoutes: FastifyPluginAsyncZod<{
  readonly readiness: Readiness;
  readonly timeoutMs: number;
}> = async (app, { readiness, timeoutMs }) => {
  // Probes are frequent and uninteresting: no rate limit, only warnings logged.
  const options = { config: { rateLimit: false }, logLevel: 'warn' } as const;

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('cache-control', 'no-store');
    return payload;
  });

  // Liveness: the event loop answers. No dependency check, or a database outage would get every
  // instance restarted for nothing.
  app.get('/health/live', options, async () => ({ status: 'ok' }));

  app.get('/health/ready', options, async (request, reply) => {
    if (readiness.shuttingDown.aborted) {
      return reply.code(503).send({ status: 'shutting-down' });
    }
    try {
      await withTimeout((signal) => readiness.check(signal), {
        timeoutMs,
        signal: readiness.shuttingDown,
      });
      return { status: 'ready' };
    } catch (error) {
      request.log.warn({ err: error }, 'readiness check failed');
      return reply.code(503).send({ status: 'unavailable' });
    }
  });
};
