/**
 * Operational errors: expected outcomes of valid code meeting invalid input or state. They carry a
 * stable `code` that the HTTP layer maps to a status. Anything else reaching the edge is a bug.
 */
export abstract class DomainError extends Error {
  abstract readonly code: string;
}

export interface FieldIssue {
  readonly field: string;
  readonly message: string;
}

export class ValidationError extends DomainError {
  override readonly name = 'ValidationError';
  readonly code = 'VALIDATION_FAILED';
  readonly issues: readonly FieldIssue[];

  constructor(issues: readonly FieldIssue[]) {
    super(issues.map((issue) => `${issue.field}: ${issue.message}`).join('; '));
    this.issues = issues;
  }

  static single(field: string, message: string): ValidationError {
    return new ValidationError([{ field, message }]);
  }
}

export class NotFoundError extends DomainError {
  override readonly name = 'NotFoundError';
  readonly code = 'NOT_FOUND';

  constructor(resource: string) {
    super(`${resource} not found`);
  }
}

export class ConflictError extends DomainError {
  override readonly name = 'ConflictError';
  readonly code = 'CONFLICT';
}

/**
 * A request-level budget was exceeded (payload size, number of lines...). `details` are extension
 * members safe to return to the client, e.g. how many items were processed before stopping.
 */
export class LimitExceededError extends DomainError {
  override readonly name = 'LimitExceededError';
  readonly code = 'LIMIT_EXCEEDED';
  readonly details: Readonly<Record<string, number | string>>;

  constructor(message: string, details: Readonly<Record<string, number | string>> = {}) {
    super(message);
    this.details = details;
  }
}

/** Deliberately vague: never says whether the account, the password or the session was wrong. */
export class UnauthorizedError extends DomainError {
  override readonly name = 'UnauthorizedError';
  readonly code = 'UNAUTHENTICATED';

  constructor(message = 'Authentication required') {
    super(message);
  }
}
