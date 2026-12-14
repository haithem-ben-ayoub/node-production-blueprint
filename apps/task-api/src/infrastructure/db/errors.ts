import { ConflictError } from '../../domain/errors.ts';

/**
 * A database failure without domain meaning (connection lost, timeout, constraint we did not
 * expect...). The driver error is kept as `cause` for the logs but never crosses the
 * infrastructure boundary as such.
 */
export class PersistenceError extends Error {
  override readonly name = 'PersistenceError';
}

const UNIQUE_VIOLATION = '23505';

interface PgErrorShape {
  readonly code?: unknown;
  readonly constraint?: unknown;
}

function asPgError(error: unknown): PgErrorShape {
  return typeof error === 'object' && error !== null ? error : {};
}

/**
 * Translates a driver error. `conflicts` maps unique constraint names to the domain message to
 * report; any other failure becomes a PersistenceError.
 */
export function translateDbError(
  error: unknown,
  operation: string,
  conflicts: Readonly<Record<string, string>> = {},
): Error {
  const { code, constraint } = asPgError(error);
  if (code === UNIQUE_VIOLATION && typeof constraint === 'string') {
    const message = conflicts[constraint];
    if (message !== undefined) return new ConflictError(message, { cause: error });
  }
  return new PersistenceError(`Database operation failed: ${operation}`, { cause: error });
}
