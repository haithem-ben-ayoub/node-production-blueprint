import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { AuthService } from '../../../application/auth-service.ts';
import type { UserService } from '../../../application/user-service.ts';
import { principalOf, requireAuth } from '../auth.ts';
import { presentSession, presentUser } from '../presenters.ts';
import { ChangePasswordBody, SignUpBody, UpdateProfileBody } from '../schemas.ts';
import type { AuthRateLimit } from './sessions.ts';

export const userRoutes: FastifyPluginAsyncZod<{
  readonly auth: AuthService;
  readonly users: UserService;
  readonly authRateLimit: AuthRateLimit;
}> = async (app, { auth, users, authRateLimit }) => {
  const authenticate = requireAuth(auth);

  app.post(
    '/v1/users',
    { schema: { body: SignUpBody }, config: { rateLimit: authRateLimit } },
    async (request, reply) => {
      const { user, session } = await auth.signUp(request.body);
      return reply
        .code(201)
        .header('location', '/v1/users/me')
        .send({ user: presentUser(user), session: presentSession(session) });
    },
  );

  app.get('/v1/users/me', { preParsing: authenticate }, async (request) =>
    presentUser(await users.getProfile(principalOf(request))),
  );

  app.patch(
    '/v1/users/me',
    { preParsing: authenticate, schema: { body: UpdateProfileBody } },
    async (request) => presentUser(await users.updateProfile(principalOf(request), request.body)),
  );

  app.put(
    '/v1/users/me/password',
    { preParsing: authenticate, schema: { body: ChangePasswordBody } },
    async (request, reply) => {
      await users.changePassword(principalOf(request), request.body);
      return reply.code(204).send();
    },
  );

  app.delete('/v1/users/me', { preParsing: authenticate }, async (request, reply) => {
    await users.deleteAccount(principalOf(request));
    return reply.code(204).send();
  });
};
