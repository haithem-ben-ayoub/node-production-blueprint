import { Socket } from 'node:net';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { LogController, type FastifyBaseLogger } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Logger } from 'pino';
import type { AuthService } from '../../application/auth-service.ts';
import type { TaskService } from '../../application/task-service.ts';
import type { UserService } from '../../application/user-service.ts';
import type { Config } from '../config.ts';
import { errorHandler, HttpError, notFoundHandler } from './problem.ts';
import { REQUEST_ID_HEADER, requestIdFrom } from './request-id.ts';
import { healthRoutes, type Readiness } from './routes/health.ts';
import { sessionRoutes } from './routes/sessions.ts';
import { taskRoutes } from './routes/tasks.ts';
import { userRoutes } from './routes/users.ts';

export interface AppServices {
  readonly auth: AuthService;
  readonly users: UserService;
  readonly tasks: TaskService;
}

export interface AppDeps {
  readonly config: Config;
  readonly logger: Logger;
  readonly services: AppServices;
  readonly readiness: Readiness;
}

/** Builds the HTTP application without listening, so tests drive it with `inject()`. */
export async function buildApp({ config, logger, services, readiness }: AppDeps) {
  // Typed as Fastify's logger interface (which pino implements) to keep hook types uniform.
  const loggerInstance: FastifyBaseLogger = logger;
  const app = Fastify({
    loggerInstance,
    bodyLimit: config.http.bodyLimitBytes,
    trustProxy: config.http.trustProxy,
    // The client's id is validated before reuse (see request-id.ts), never trusted as is.
    requestIdHeader: false,
    genReqId: requestIdFrom,
    logController: new LogController({ requestIdLogLabel: 'requestId' }),
    // New requests get 503 while the server drains in-flight ones during shutdown.
    return503OnClosing: true,
  }).withTypeProvider<ZodTypeProvider>();

  // JSON only (plus NDJSON on the import route): any other media type is a 415.
  app.removeContentTypeParser('text/plain');
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorateRequest('principal', null);
  app.setErrorHandler(errorHandler);

  app.addHook('onRequest', async (request, reply) => {
    reply.header(REQUEST_ID_HEADER, request.id);
    // Connection draining: once shutdown has started, a keep-alive connection is ended as soon as
    // its current response is fully written. `end()` flushes pending data before the FIN, so an
    // in-flight response (e.g. a long export) completes, and close() is not held back by sockets
    // waiting for their keep-alive timeout. (inject() uses a mock socket, hence the guard.)
    reply.raw.once('finish', () => {
      const { socket } = request.raw;
      if (readiness.shuttingDown.aborted && socket instanceof Socket) socket.end();
    });
  });
  app.addHook('onSend', async (_request, reply, payload) => {
    // Responses that start during shutdown announce that the connection will not be reused.
    if (readiness.shuttingDown.aborted) reply.header('connection', 'close');
    return payload;
  });

  await app.register(helmet);
  await app.register(rateLimit, {
    global: true,
    max: config.rateLimit.max,
    timeWindow: config.rateLimit.windowMs,
    // Thrown by the plugin, answered by errorHandler as a 429 problem; Retry-After is set already.
    errorResponseBuilder: (_request, context) =>
      new HttpError(429, 'RATE_LIMITED', `Rate limit exceeded, retry in ${context.after}`),
  });
  // Unknown routes count against the rate limit too, which slows down path scanning.
  app.setNotFoundHandler({ preHandler: app.rateLimit() }, notFoundHandler);

  const authRateLimit = { max: config.rateLimit.authMax, timeWindow: config.rateLimit.windowMs };

  await app.register(healthRoutes, { readiness, timeoutMs: config.http.healthCheckTimeoutMs });
  await app.register(async (scope) => {
    // Credentials and personal data must not be stored by browsers or intermediaries.
    scope.addHook('onSend', async (_request, reply, payload) => {
      reply.header('cache-control', 'no-store');
      return payload;
    });
    await scope.register(sessionRoutes, { auth: services.auth, authRateLimit });
    await scope.register(userRoutes, { auth: services.auth, users: services.users, authRateLimit });
  });
  await app.register(taskRoutes, {
    auth: services.auth,
    tasks: services.tasks,
    importLimits: config.import,
  });

  return app;
}

export type App = Awaited<ReturnType<typeof buildApp>>;
