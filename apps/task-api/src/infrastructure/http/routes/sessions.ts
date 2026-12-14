import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { AuthService } from '../../../application/auth-service.ts';
import { principalOf, requireAuth } from '../auth.ts';
import { presentSession, presentUser } from '../presenters.ts';
import { CredentialsBody } from '../schemas.ts';

export interface AuthRateLimit {
  readonly max: number;
  readonly timeWindow: number;
}

export const sessionRoutes: FastifyPluginAsyncZod<{
  readonly auth: AuthService;
  readonly authRateLimit: AuthRateLimit;
}> = async (app, { auth, authRateLimit }) => {
  const authenticate = requireAuth(auth);

  app.post(
    '/v1/sessions',
    { schema: { body: CredentialsBody }, config: { rateLimit: authRateLimit } },
    async (request, reply) => {
      const { user, session } = await auth.login(request.body);
      return reply.code(201).send({ user: presentUser(user), session: presentSession(session) });
    },
  );

  app.delete('/v1/sessions/current', { preParsing: authenticate }, async (request, reply) => {
    await auth.logout(principalOf(request));
    return reply.code(204).send();
  });

  app.delete('/v1/sessions', { preParsing: authenticate }, async (request, reply) => {
    await auth.logoutAll(principalOf(request));
    return reply.code(204).send();
  });
};
