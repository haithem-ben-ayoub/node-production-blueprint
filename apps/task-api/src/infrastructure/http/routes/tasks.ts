import { Readable, Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { NdjsonParser, NdjsonSerializer, type NdjsonLine } from '@blueprint/node-kit';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { AuthService } from '../../../application/auth-service.ts';
import {
  importTasks,
  type ImportEntry,
  type ImportReport,
} from '../../../application/task-import.ts';
import type { TaskService } from '../../../application/task-service.ts';
import { LimitExceededError } from '../../../domain/errors.ts';
import type { Task } from '../../../domain/task.ts';
import type { Config } from '../../config.ts';
import { principalOf, requireAuth } from '../auth.ts';
import { HttpError } from '../problem.ts';
import { presentTask } from '../presenters.ts';
import {
  CreateTaskBody,
  describeIssues,
  ImportLine,
  ListTasksQuery,
  TaskIdParams,
  UpdateTaskBody,
} from '../schemas.ts';

const NDJSON = 'application/x-ndjson';

/** Fails the stream as soon as more than `maxBytes` went through it. */
function byteLimit(maxBytes: number): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback: TransformCallback) {
      seen += chunk.length;
      if (seen > maxBytes) {
        callback(new LimitExceededError(`Import exceeds ${String(maxBytes)} bytes`, { maxBytes }));
      } else {
        callback(null, chunk);
      }
    },
  });
}

async function* toEntries(lines: AsyncIterable<NdjsonLine>): AsyncGenerator<ImportEntry> {
  for await (const entry of lines) {
    if (!entry.ok) {
      yield { line: entry.line, error: entry.error };
      continue;
    }
    const parsed = ImportLine.safeParse(entry.value);
    yield parsed.success
      ? { line: entry.line, input: parsed.data }
      : { line: entry.line, error: describeIssues(parsed.error) };
  }
}

async function* present(
  tasks: AsyncIterable<Task>,
): AsyncGenerator<ReturnType<typeof presentTask>> {
  for await (const task of tasks) yield presentTask(task);
}

export const taskRoutes: FastifyPluginAsyncZod<{
  readonly auth: AuthService;
  readonly tasks: TaskService;
  readonly importLimits: Config['import'];
}> = async (app, { auth, tasks, importLimits }) => {
  app.addHook('preParsing', requireAuth(auth));

  // The body is handed over as the raw stream: the import route consumes it incrementally.
  app.addContentTypeParser(NDJSON, (_request, payload, done) => {
    done(null, payload);
  });

  app.post('/v1/tasks', { schema: { body: CreateTaskBody } }, async (request, reply) => {
    const task = await tasks.create(principalOf(request), request.body);
    return reply.code(201).header('location', `/v1/tasks/${task.id}`).send(presentTask(task));
  });

  app.get('/v1/tasks', { schema: { querystring: ListTasksQuery } }, async (request) => {
    const page = await tasks.list(principalOf(request), request.query);
    return { items: page.items.map(presentTask), nextCursor: page.nextCursor };
  });

  /**
   * NDJSON export, streamed from a database cursor. Backpressure runs end to end: the socket drains
   * the serializer, which pulls the generator, which pulls the cursor. When the client goes away,
   * the AbortController destroys the cursor and its connection is released (see the repository).
   */
  app.get('/v1/tasks/export', async (request, reply) => {
    const controller = new AbortController();
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) controller.abort();
    });

    const rows = present(tasks.stream(principalOf(request), controller.signal));
    // Pull the first row before committing to a 200: a database failure at this point still
    // gets a proper problem response instead of a truncated body.
    const first = await rows.next();
    async function* all() {
      if (first.done !== true) yield first.value;
      yield* rows;
    }

    const body = new NdjsonSerializer();
    pipeline(Readable.from(all()), body).catch((error: unknown) => {
      if (!controller.signal.aborted) request.log.error({ err: error }, 'task export failed');
    });
    return reply
      .header('content-type', `${NDJSON}; charset=utf-8`)
      .header('cache-control', 'no-store')
      .send(body);
  });

  /**
   * NDJSON import. Limits: total bytes (413), lines (413), bytes per line (reported per line).
   * Entries go to the database in short batches while the upload is still running.
   */
  app.post('/v1/tasks/import', async (request, reply) => {
    const body = request.body;
    if (!(body instanceof Readable)) {
      throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', `Content-Type must be ${NDJSON}`);
    }
    const declared = Number(request.headers['content-length']);
    if (declared > importLimits.maxBytes) {
      // Do not read a body we already know we refuse; close the connection after answering.
      reply.header('connection', 'close');
      throw new LimitExceededError(`Import exceeds ${String(importLimits.maxBytes)} bytes`, {
        maxBytes: importLimits.maxBytes,
      });
    }

    // `pipe` (not pipeline) from the request: on a limit error the request must not be destroyed,
    // or the 413 could not be sent. Client aborts are forwarded explicitly.
    const limited = byteLimit(importLimits.maxBytes);
    body.on('error', (error) => limited.destroy(error));
    body.pipe(limited);

    let report: ImportReport | undefined;
    const progress = { importedCount: 0 };
    try {
      await pipeline(
        limited,
        new NdjsonParser({ maxLineBytes: importLimits.maxLineBytes }),
        async (lines: AsyncIterable<NdjsonLine>) => {
          report = await importTasks(
            tasks,
            principalOf(request),
            toEntries(lines),
            importLimits,
            progress,
          );
        },
      );
    } catch (error) {
      body.unpipe(limited);
      if (!(error instanceof LimitExceededError)) throw error;
      reply.header('connection', 'close');
      // The byte limit fails the pipeline from upstream, before the importer can annotate it.
      throw 'importedCount' in error.details
        ? error
        : new LimitExceededError(error.message, {
            ...error.details,
            importedCount: progress.importedCount,
          });
    }
    return report;
  });

  app.get('/v1/tasks/:id', { schema: { params: TaskIdParams } }, async (request) =>
    presentTask(await tasks.get(principalOf(request), request.params.id)),
  );

  app.patch(
    '/v1/tasks/:id',
    { schema: { params: TaskIdParams, body: UpdateTaskBody } },
    async (request) =>
      presentTask(await tasks.update(principalOf(request), request.params.id, request.body)),
  );

  app.delete('/v1/tasks/:id', { schema: { params: TaskIdParams } }, async (request, reply) => {
    await tasks.delete(principalOf(request), request.params.id);
    return reply.code(204).send();
  });
};
