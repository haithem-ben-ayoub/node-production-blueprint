import { STATUS_CODES } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import {
  ConflictError,
  DomainError,
  LimitExceededError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
  type FieldIssue,
} from '../../domain/errors.ts';

/** An error carrying an HTTP client status, for transport-level refusals (415, 429...). */
export class HttpError extends Error {
  override readonly name = 'HttpError';
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

interface Problem {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  readonly errors?: readonly FieldIssue[];
  readonly extensions?: Readonly<Record<string, number | string>>;
}

const INTERNAL: Problem = {
  status: 500,
  code: 'INTERNAL_ERROR',
  detail: 'An unexpected error occurred.',
};

function clientStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return undefined;
  const { statusCode } = error;
  return typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500
    ? statusCode
    : undefined;
}

/** Maps any thrown value to a problem. Unknown errors collapse into a generic 500. */
export function toProblem(error: unknown): Problem {
  if (hasZodFastifySchemaValidationErrors(error)) {
    // Shape errors (wrong type, unknown field, malformed UUID): the request is malformed.
    return {
      status: 400,
      code: 'INVALID_REQUEST',
      detail: 'The request does not match the expected schema.',
      errors: error.validation.map((issue) => ({
        field: `${error.validationContext ?? 'request'}${issue.instancePath.replaceAll('/', '.')}`,
        message: issue.message ?? 'is invalid',
      })),
    };
  }
  if (error instanceof DomainError) {
    if (error instanceof ValidationError) {
      // Well-formed but semantically invalid input.
      return { status: 422, code: error.code, detail: error.message, errors: error.issues };
    }
    if (error instanceof UnauthorizedError)
      return { status: 401, code: error.code, detail: error.message };
    if (error instanceof NotFoundError)
      return { status: 404, code: error.code, detail: error.message };
    if (error instanceof ConflictError)
      return { status: 409, code: error.code, detail: error.message };
    if (error instanceof LimitExceededError) {
      return { status: 413, code: error.code, detail: error.message, extensions: error.details };
    }
    return INTERNAL;
  }
  const status = clientStatus(error);
  if (status !== undefined && error instanceof Error) {
    const code = 'code' in error && typeof error.code === 'string' ? error.code : 'REQUEST_ERROR';
    return { status, code, detail: error.message };
  }
  return INTERNAL;
}

/** RFC 9457 response. `type` stays `about:blank`; the stable machine identifier is `code`. */
export function sendProblem(request: FastifyRequest, reply: FastifyReply, problem: Problem) {
  const body = {
    type: 'about:blank',
    title: STATUS_CODES[problem.status] ?? 'Error',
    status: problem.status,
    detail: problem.detail,
    instance: request.url.split('?')[0],
    code: problem.code,
    requestId: request.id,
    ...(problem.errors ? { errors: problem.errors } : {}),
    ...problem.extensions,
  };
  if (problem.status === 401) reply.header('www-authenticate', 'Bearer realm="task-api"');
  return reply
    .code(problem.status)
    .type('application/problem+json; charset=utf-8')
    .send(JSON.stringify(body));
}

/**
 * Central error handler. Client errors are answered as they are; anything else is logged with the
 * request id and answered with a generic 500 (no stack, no driver message). The process keeps
 * running: one failing request must not take the service down, which would turn any bug reachable
 * from outside into a denial of service. Only uncaught exceptions and unhandled rejections, which
 * leave the process in an unknown state, trigger a shutdown (see main.ts).
 */
export function errorHandler(error: unknown, request: FastifyRequest, reply: FastifyReply) {
  const problem = toProblem(error);
  if (problem.status >= 500) {
    request.log.error({ err: error }, 'request failed with an unexpected error');
  }
  return sendProblem(request, reply, problem);
}

export function notFoundHandler(request: FastifyRequest, reply: FastifyReply) {
  return sendProblem(request, reply, {
    status: 404,
    code: 'ROUTE_NOT_FOUND',
    detail: `No route for ${request.method} ${request.url.split('?')[0] ?? ''}`,
  });
}
