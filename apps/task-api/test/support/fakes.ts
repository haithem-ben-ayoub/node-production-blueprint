// In-memory implementations of the application ports: unit tests run without a database. They
// reproduce the contract (ordering, ownership, uniqueness), not the SQL.
import { randomUUID } from 'node:crypto';
import type {
  Clock,
  PasswordHasher,
  SessionRepository,
  SessionTokens,
  TaskListQuery,
  TaskRepository,
  UserRepository,
} from '../../src/application/ports.ts';
import { ConflictError } from '../../src/domain/errors.ts';
import type { Session } from '../../src/domain/session.ts';
import type { Task, TaskChanges, TaskDraft } from '../../src/domain/task.ts';
import type { User, UserWithCredentials } from '../../src/domain/user.ts';

export class FakeClock implements Clock {
  #now: number;
  constructor(start = Date.parse('2026-01-01T00:00:00.000Z')) {
    this.#now = start;
  }
  now(): Date {
    return new Date(this.#now);
  }
  advance(ms: number): void {
    this.#now += ms;
  }
}

/** Records verifications so tests can assert that the dummy path is taken. */
export class FakeHasher implements PasswordHasher {
  readonly verifications: { password: string; stored: string | null }[] = [];
  hashes = 0;
  hash(password: string): Promise<string> {
    this.hashes++;
    return Promise.resolve(`fake$${password}`);
  }
  verify(password: string, stored: string | null): Promise<boolean> {
    this.verifications.push({ password, stored });
    return Promise.resolve(stored !== null && stored === `fake$${password}`);
  }
}

export class FakeTokens implements SessionTokens {
  #next = 0;
  issue() {
    const token = `tok-${String(++this.#next)}`;
    return { token, tokenHash: `h:${token}` };
  }
  digest(token: string): string | null {
    return token.startsWith('tok-') ? `h:${token}` : null;
  }
}

export class InMemoryUserRepository implements UserRepository {
  readonly rows = new Map<string, UserWithCredentials>();
  readonly clock: Clock;
  constructor(clock: Clock) {
    this.clock = clock;
  }

  create(input: { email: string; name: string; passwordHash: string }): Promise<User> {
    this.#assertEmailFree(input.email);
    const now = this.clock.now();
    const account = { id: randomUUID(), ...input, createdAt: now, updatedAt: now };
    this.rows.set(account.id, account);
    return Promise.resolve(strip(account));
  }
  findByEmail(email: string): Promise<UserWithCredentials | null> {
    const lower = email.toLowerCase();
    return Promise.resolve([...this.rows.values()].find((u) => u.email === lower) ?? null);
  }
  findById(id: string): Promise<UserWithCredentials | null> {
    return Promise.resolve(this.rows.get(id) ?? null);
  }
  update(
    id: string,
    changes: { email?: string; name?: string; passwordHash?: string },
  ): Promise<User | null> {
    const current = this.rows.get(id);
    if (!current) return Promise.resolve(null);
    if (changes.email !== undefined && changes.email !== current.email) {
      this.#assertEmailFree(changes.email);
    }
    const next = { ...current, ...changes, updatedAt: this.clock.now() };
    this.rows.set(id, next);
    return Promise.resolve(strip(next));
  }
  delete(id: string): Promise<boolean> {
    return Promise.resolve(this.rows.delete(id));
  }
  #assertEmailFree(email: string): void {
    if ([...this.rows.values()].some((u) => u.email === email.toLowerCase())) {
      throw new ConflictError('An account already exists for this email');
    }
  }
}

function strip(account: UserWithCredentials): User {
  const { passwordHash: _omitted, ...user } = account;
  return user;
}

export class InMemorySessionRepository implements SessionRepository {
  readonly rows = new Map<string, Session & { tokenHash: string }>();
  readonly clock: Clock;
  constructor(clock: Clock) {
    this.clock = clock;
  }

  create(input: { userId: string; tokenHash: string; expiresAt: Date }): Promise<Session> {
    const session = { id: randomUUID(), createdAt: this.clock.now(), ...input };
    this.rows.set(session.id, session);
    return Promise.resolve(session);
  }
  findActiveByTokenHash(tokenHash: string, now: Date): Promise<Session | null> {
    const found = [...this.rows.values()].find(
      (s) => s.tokenHash === tokenHash && s.expiresAt.getTime() > now.getTime(),
    );
    return Promise.resolve(found ?? null);
  }
  delete(id: string): Promise<void> {
    this.rows.delete(id);
    return Promise.resolve();
  }
  deleteAllForUser(userId: string, options: { exceptId?: string } = {}): Promise<number> {
    let count = 0;
    for (const session of [...this.rows.values()]) {
      if (session.userId === userId && session.id !== options.exceptId) {
        this.rows.delete(session.id);
        count++;
      }
    }
    return Promise.resolve(count);
  }
}

/** (createdAt DESC, id DESC), the order of the SQL implementation. */
const byKeysetDesc = (a: Task, b: Task): number =>
  b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

export class InMemoryTaskRepository implements TaskRepository {
  readonly rows = new Map<string, Task>();
  listCalls = 0;
  readonly clock: Clock;
  constructor(clock: Clock) {
    this.clock = clock;
  }

  create(ownerId: string, draft: TaskDraft): Promise<Task> {
    const now = this.clock.now();
    const task: Task = { id: randomUUID(), ownerId, ...draft, createdAt: now, updatedAt: now };
    this.rows.set(task.id, task);
    return Promise.resolve(task);
  }
  async createMany(ownerId: string, drafts: readonly TaskDraft[]): Promise<number> {
    for (const draft of drafts) await this.create(ownerId, draft);
    return drafts.length;
  }
  findById(ownerId: string, id: string): Promise<Task | null> {
    const task = this.rows.get(id);
    return Promise.resolve(task?.ownerId === ownerId ? task : null);
  }
  listByOwner(ownerId: string, query: TaskListQuery): Promise<Task[]> {
    this.listCalls++;
    const { after } = query;
    const rows = [...this.rows.values()]
      .filter((t) => t.ownerId === ownerId)
      .filter((t) => query.completed === undefined || t.completed === query.completed)
      .filter(
        (t) =>
          after === undefined ||
          byKeysetDesc(t, { ...t, createdAt: after.createdAt, id: after.id }) > 0,
      )
      .sort(byKeysetDesc)
      .slice(0, query.limit);
    return Promise.resolve(rows);
  }
  async update(ownerId: string, id: string, changes: TaskChanges): Promise<Task | null> {
    const task = await this.findById(ownerId, id);
    if (!task) return null;
    const next = { ...task, ...changes, updatedAt: this.clock.now() };
    this.rows.set(id, next);
    return next;
  }
  async delete(ownerId: string, id: string): Promise<boolean> {
    return (await this.findById(ownerId, id)) !== null && this.rows.delete(id);
  }
  async *streamByOwner(ownerId: string): AsyncGenerator<Task> {
    const rows = await this.listByOwner(ownerId, { limit: Number.MAX_SAFE_INTEGER });
    yield* rows;
  }
}
