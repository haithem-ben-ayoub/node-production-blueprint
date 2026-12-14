import { NotFoundError, ValidationError } from '../domain/errors.ts';
import { isUuid } from '../domain/ids.ts';
import {
  createTaskChanges,
  createTaskDraft,
  type Task,
  type TaskChangesInput,
  type TaskDraft,
  type TaskDraftInput,
} from '../domain/task.ts';
import type { AuthenticatedPrincipal } from './auth-service.ts';
import { clampPageSize, decodeCursor, encodeCursor, type Page } from './pagination.ts';
import type { TaskRepository } from './ports.ts';

/** Upper bound of one `createMany` call: keeps each import transaction short. */
export const MAX_BATCH_SIZE = 500;

/**
 * Every operation is scoped to the authenticated owner. Another user's task is reported as "not
 * found", never "forbidden", so that ids cannot be probed.
 */
export class TaskService {
  readonly #tasks: TaskRepository;

  constructor(deps: { readonly tasks: TaskRepository }) {
    this.#tasks = deps.tasks;
  }

  async create(principal: AuthenticatedPrincipal, input: TaskDraftInput): Promise<Task> {
    return this.#tasks.create(principal.userId, createTaskDraft(input));
  }

  async list(
    principal: AuthenticatedPrincipal,
    query: {
      readonly limit?: number | undefined;
      readonly cursor?: string | undefined;
      readonly completed?: boolean | undefined;
    },
  ): Promise<Page<Task>> {
    const limit = clampPageSize(query.limit);
    const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
    // One extra row tells whether another page exists, without a COUNT(*).
    const rows = await this.#tasks.listByOwner(principal.userId, {
      limit: limit + 1,
      after,
      completed: query.completed,
    });
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    const nextCursor =
      rows.length > limit && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null;
    return { items, nextCursor };
  }

  async get(principal: AuthenticatedPrincipal, id: string): Promise<Task> {
    const task = isUuid(id) ? await this.#tasks.findById(principal.userId, id) : null;
    if (task === null) throw new NotFoundError('Task');
    return task;
  }

  async update(
    principal: AuthenticatedPrincipal,
    id: string,
    input: TaskChangesInput,
  ): Promise<Task> {
    const changes = createTaskChanges(input);
    const task = isUuid(id) ? await this.#tasks.update(principal.userId, id, changes) : null;
    if (task === null) throw new NotFoundError('Task');
    return task;
  }

  async delete(principal: AuthenticatedPrincipal, id: string): Promise<void> {
    const deleted = isUuid(id) ? await this.#tasks.delete(principal.userId, id) : false;
    if (!deleted) throw new NotFoundError('Task');
  }

  /** Persists already validated drafts (see `createTaskDraft`) as one atomic batch. */
  async createMany(
    principal: AuthenticatedPrincipal,
    drafts: readonly TaskDraft[],
  ): Promise<number> {
    if (drafts.length === 0) return 0;
    if (drafts.length > MAX_BATCH_SIZE) {
      throw ValidationError.single(
        'tasks',
        `a batch holds at most ${String(MAX_BATCH_SIZE)} tasks`,
      );
    }
    return this.#tasks.createMany(principal.userId, drafts);
  }

  stream(principal: AuthenticatedPrincipal, signal?: AbortSignal): AsyncIterable<Task> {
    return this.#tasks.streamByOwner(principal.userId, signal ? { signal } : {});
  }
}
