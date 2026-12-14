import type { Pool } from 'pg';
import QueryStream from 'pg-query-stream';
import type { TaskListQuery, TaskRepository } from '../../application/ports.ts';
import type { Task, TaskChanges, TaskDraft } from '../../domain/task.ts';
import { translateDbError } from './errors.ts';

interface TaskRow {
  id: string;
  owner_id: string;
  title: string;
  description: string | null;
  completed: boolean;
  due_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = 'id, owner_id, title, description, completed, due_at, created_at, updated_at';
const ORDER = 'ORDER BY created_at DESC, id DESC';
/** Rows fetched per round trip by the export cursor. */
const STREAM_BATCH_SIZE = 200;

const toTask = (row: TaskRow): Task => ({
  id: row.id,
  ownerId: row.owner_id,
  title: row.title,
  description: row.description,
  completed: row.completed,
  dueAt: row.due_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** Columns a patch may touch; whitelisting keeps the dynamic UPDATE free of injection. */
const UPDATABLE: Record<keyof TaskChanges, string> = {
  title: 'title',
  description: 'description',
  dueAt: 'due_at',
  completed: 'completed',
};

export class PgTaskRepository implements TaskRepository {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async create(ownerId: string, draft: TaskDraft): Promise<Task> {
    try {
      const { rows } = await this.#pool.query<TaskRow>(
        `INSERT INTO tasks (owner_id, title, description, due_at, completed)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
        [ownerId, draft.title, draft.description, draft.dueAt, draft.completed],
      );
      return toTask(rows[0] as TaskRow);
    } catch (error) {
      throw translateDbError(error, 'create task');
    }
  }

  /**
   * One INSERT ... SELECT FROM unnest(...) statement: a single round trip, atomic on its own (an
   * implicit transaction that lasts only as long as the statement). Wrapping it in BEGIN/COMMIT
   * would add two round trips and no guarantee.
   */
  async createMany(ownerId: string, drafts: readonly TaskDraft[]): Promise<number> {
    if (drafts.length === 0) return 0;
    try {
      const { rowCount } = await this.#pool.query(
        `INSERT INTO tasks (owner_id, title, description, due_at, completed)
         SELECT $1, t.title, t.description, t.due_at, t.completed
           FROM unnest($2::text[], $3::text[], $4::timestamptz[], $5::boolean[])
             AS t(title, description, due_at, completed)`,
        [
          ownerId,
          drafts.map((d) => d.title),
          drafts.map((d) => d.description),
          drafts.map((d) => d.dueAt),
          drafts.map((d) => d.completed),
        ],
      );
      return rowCount ?? 0;
    } catch (error) {
      throw translateDbError(error, 'create tasks batch');
    }
  }

  async findById(ownerId: string, id: string): Promise<Task | null> {
    try {
      const { rows } = await this.#pool.query<TaskRow>(
        `SELECT ${COLUMNS} FROM tasks WHERE owner_id = $1 AND id = $2`,
        [ownerId, id],
      );
      return rows[0] ? toTask(rows[0]) : null;
    } catch (error) {
      throw translateDbError(error, 'find task');
    }
  }

  async listByOwner(ownerId: string, query: TaskListQuery): Promise<Task[]> {
    const conditions = ['owner_id = $1'];
    const params: unknown[] = [ownerId];
    if (query.completed !== undefined) {
      params.push(query.completed);
      conditions.push(`completed = $${String(params.length)}`);
    }
    if (query.after !== undefined) {
      // Row-value comparison: strictly after the cursor in (created_at DESC, id DESC) order,
      // served by the composite index without OFFSET.
      params.push(query.after.createdAt, query.after.id);
      conditions.push(
        `(created_at, id) < ($${String(params.length - 1)}, $${String(params.length)})`,
      );
    }
    params.push(query.limit);
    try {
      const { rows } = await this.#pool.query<TaskRow>(
        `SELECT ${COLUMNS} FROM tasks WHERE ${conditions.join(' AND ')} ${ORDER} LIMIT $${String(params.length)}`,
        params,
      );
      return rows.map(toTask);
    } catch (error) {
      throw translateDbError(error, 'list tasks');
    }
  }

  async update(ownerId: string, id: string, changes: TaskChanges): Promise<Task | null> {
    const assignments: string[] = [];
    const params: unknown[] = [ownerId, id];
    for (const [field, column] of Object.entries(UPDATABLE) as [keyof TaskChanges, string][]) {
      if (changes[field] === undefined) continue;
      params.push(changes[field]);
      assignments.push(`${column} = $${String(params.length)}`);
    }
    if (assignments.length === 0) return this.findById(ownerId, id);
    try {
      const { rows } = await this.#pool.query<TaskRow>(
        `UPDATE tasks SET ${assignments.join(', ')}, updated_at = now()
          WHERE owner_id = $1 AND id = $2 RETURNING ${COLUMNS}`,
        params,
      );
      return rows[0] ? toTask(rows[0]) : null;
    } catch (error) {
      throw translateDbError(error, 'update task');
    }
  }

  async delete(ownerId: string, id: string): Promise<boolean> {
    try {
      const { rowCount } = await this.#pool.query(
        'DELETE FROM tasks WHERE owner_id = $1 AND id = $2',
        [ownerId, id],
      );
      return rowCount === 1;
    } catch (error) {
      throw translateDbError(error, 'delete task');
    }
  }

  /**
   * Server-side cursor (pg-query-stream): rows arrive in batches as the consumer pulls, so memory
   * stays flat whatever the number of tasks. The dedicated connection is released in `finally`
   * whether the iteration completes, the consumer stops early or `signal` aborts; it is destroyed
   * rather than reused when the cursor did not end cleanly.
   */
  async *streamByOwner(
    ownerId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): AsyncGenerator<Task> {
    const { signal } = options;
    signal?.throwIfAborted();
    let client;
    try {
      client = await this.#pool.connect();
    } catch (error) {
      throw translateDbError(error, 'stream tasks');
    }

    const stream = client.query(
      new QueryStream(`SELECT ${COLUMNS} FROM tasks WHERE owner_id = $1 ${ORDER}`, [ownerId], {
        batchSize: STREAM_BATCH_SIZE,
      }),
    );
    const onAbort = (): void => {
      stream.destroy(signal?.reason instanceof Error ? signal.reason : undefined);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    let completed = false;
    try {
      for await (const row of stream as AsyncIterable<TaskRow>) {
        yield toTask(row);
      }
      completed = true;
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      throw translateDbError(error, 'stream tasks');
    } finally {
      signal?.removeEventListener('abort', onAbort);
      if (!completed) stream.destroy();
      client.release(completed ? undefined : true);
    }
  }
}
