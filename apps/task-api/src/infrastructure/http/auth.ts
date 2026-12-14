import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AuthenticatedPrincipal, AuthService } from '../../application/auth-service.ts';
import { UnauthorizedError } from '../../domain/errors.ts';

declare module 'fastify' {
  interface FastifyRequest {
    principal: AuthenticatedPrincipal | null;
  }
}

const BEARER = /^Bearer ([A-Za-z0-9_-]{1,512})$/;

/**
 * `preParsing` hook. It runs after every `onRequest` hook, so the rate limiter (an `onRequest` hook
 * appended to each route) counts unauthenticated attempts too; and it runs before the body is read,
 * so an anonymous client cannot make the server parse, or stream into the database, a payload.
 */
export function requireAuth(auth: AuthService) {
  return async <Payload>(
    request: FastifyRequest,
    _reply: FastifyReply,
    payload: Payload,
  ): Promise<Payload> => {
    const token = BEARER.exec(request.headers.authorization ?? '')?.[1];
    if (token === undefined) throw new UnauthorizedError();
    request.principal = await auth.authenticate(token);
    return payload;
  };
}

export function principalOf(request: FastifyRequest): AuthenticatedPrincipal {
  if (request.principal === null) {
    // A route reading the principal without requireAuth: a programming error, hence a 500.
    throw new Error(`Route ${request.routeOptions.url ?? request.url} is missing requireAuth`);
  }
  return request.principal;
}
