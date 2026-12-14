import { ValidationError } from '../domain/errors.ts';
import { isUuid } from '../domain/ids.ts';
import type { TaskCursor } from './ports.ts';

export interface Page<T> {
  readonly items: readonly T[];
  /** Opaque token for the next page, null on the last one. */
  readonly nextCursor: string | null;
}

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

/**
 * Cursors are opaque to clients (base64url JSON) so that the ordering key can change without
 * breaking the API contract. They are not secret, hence not signed: a forged cursor can only
 * point inside the caller's own tasks, which the query restricts by owner anyway.
 */
export function encodeCursor(cursor: TaskCursor): string {
  return Buffer.from(JSON.stringify({ t: cursor.createdAt.toISOString(), i: cursor.id })).toString(
    'base64url',
  );
}

export function decodeCursor(token: string): TaskCursor {
  const invalid = () => ValidationError.single('cursor', 'is invalid');
  if (token.length > 200 || !/^[A-Za-z0-9_-]+$/.test(token)) throw invalid();

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  if (typeof payload !== 'object' || payload === null) throw invalid();

  const { t, i } = payload as Record<string, unknown>;
  if (typeof t !== 'string' || typeof i !== 'string' || !isUuid(i)) throw invalid();
  const createdAt = new Date(t);
  if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== t) throw invalid();
  return { createdAt, id: i.toLowerCase() };
}

export function clampPageSize(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw ValidationError.single(
      'limit',
      `must be an integer between 1 and ${String(MAX_PAGE_SIZE)}`,
    );
  }
  return limit;
}
