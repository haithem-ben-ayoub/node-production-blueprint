import type { Session } from '../domain/session.ts';
import type { Task, TaskChanges, TaskDraft } from '../domain/task.ts';
import type { User, UserWithCredentials } from '../domain/user.ts';

// Ports implemented by the infrastructure. Implementations translate their own failures: they throw
// domain errors (e.g. ConflictError) or opaque infrastructure errors, never driver errors.

export interface Clock {
  now(): Date;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  /**
   * `stored === null` means "no such account": the implementation must still spend the same work
   * as a real verification and return false, so that response time does not reveal accounts.
   */
  verify(password: string, stored: string | null): Promise<boolean>;
}

export interface SessionTokens {
  /** A new random bearer token and the digest to store in its place. */
  issue(): { readonly token: string; readonly tokenHash: string };
  /** Digest of a presented token, or null when it cannot be a token we issued. */
  digest(token: string): string | null;
}

export interface UserRepository {
  /** @throws ConflictError when the email is already registered. */
  create(input: {
    readonly email: string;
    readonly name: string;
    readonly passwordHash: string;
  }): Promise<User>;
  findByEmail(email: string): Promise<UserWithCredentials | null>;
  findById(id: string): Promise<UserWithCredentials | null>;
  /** @throws ConflictError when the new email is already registered. */
  update(
    id: string,
    changes: { readonly email?: string; readonly name?: string; readonly passwordHash?: string },
  ): Promise<User | null>;
  /** Also removes the user's sessions and tasks. */
  delete(id: string): Promise<boolean>;
}

export interface SessionRepository {
  create(input: {
    readonly userId: string;
    readonly tokenHash: string;
    readonly expiresAt: Date;
  }): Promise<Session>;
  findActiveByTokenHash(tokenHash: string, now: Date): Promise<Session | null>;
  delete(id: string): Promise<void>;
  /** Returns the number of revoked sessions. */
  deleteAllForUser(userId: string, options?: { readonly exceptId?: string }): Promise<number>;
}

/** Position after which the next page starts, in `(createdAt DESC, id DESC)` order. */
export interface TaskCursor {
  readonly createdAt: Date;
  readonly id: string;
}

export interface TaskListQuery {
  readonly limit: number;
  readonly after?: TaskCursor | undefined;
  readonly completed?: boolean | undefined;
}

export interface TaskRepository {
  create(ownerId: string, draft: TaskDraft): Promise<Task>;
  /** All drafts or none, in a single short transaction. */
  createMany(ownerId: string, drafts: readonly TaskDraft[]): Promise<number>;
  findById(ownerId: string, id: string): Promise<Task | null>;
  /** At most `limit` tasks in `(createdAt DESC, id DESC)` order. */
  listByOwner(ownerId: string, query: TaskListQuery): Promise<Task[]>;
  update(ownerId: string, id: string, changes: TaskChanges): Promise<Task | null>;
  delete(ownerId: string, id: string): Promise<boolean>;
  /**
   * Every task of the owner, in list order, pulled from the database as the consumer reads.
   * Stopping the iteration or aborting `signal` releases the database resources.
   */
  streamByOwner(ownerId: string, options?: { readonly signal?: AbortSignal }): AsyncIterable<Task>;
}
