import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export const REQUEST_ID_HEADER = 'x-request-id';
// Bounded and log-safe: no spaces, quotes or control characters can reach the logs.
const ACCEPTABLE = /^[A-Za-z0-9._:-]{1,128}$/;

/** Reuses the caller's correlation id when it is acceptable, otherwise generates one. */
export function requestIdFrom(request: IncomingMessage): string {
  const header = request.headers[REQUEST_ID_HEADER];
  return typeof header === 'string' && ACCEPTABLE.test(header) ? header : randomUUID();
}
