import { LimitExceededError, ValidationError } from '../domain/errors.ts';
import { createTaskDraft, type TaskDraft, type TaskDraftInput } from '../domain/task.ts';
import type { AuthenticatedPrincipal } from './auth-service.ts';
import type { TaskService } from './task-service.ts';

/** One non-blank input line, already decoded by the transport: a candidate task or why it is not. */
export type ImportEntry =
  | { readonly line: number; readonly input: TaskDraftInput }
  | { readonly line: number; readonly error: string };

export interface ImportLimits {
  readonly maxLines: number;
  readonly batchSize: number;
  readonly maxReportedErrors: number;
}

export interface ImportReport {
  readonly importedCount: number;
  readonly failedCount: number;
  readonly errors: readonly { readonly line: number; readonly message: string }[];
  /** True when more lines failed than `errors` lists. */
  readonly errorsTruncated: boolean;
}

/**
 * Imports a stream of entries in short batches: each batch is one `createMany` call committed on
 * its own, so no transaction stays open while the client is still uploading. The import is
 * therefore not atomic as a whole; a stop on a limit reports how many tasks were already saved.
 *
 * Batches are awaited before the next entry is pulled, which propagates backpressure up to the
 * socket: a slow database slows the upload instead of filling memory.
 */
export async function importTasks(
  tasks: TaskService,
  principal: AuthenticatedPrincipal,
  entries: AsyncIterable<ImportEntry>,
  limits: ImportLimits,
  /** Updated after each committed batch, so a caller interrupted upstream knows what was saved. */
  progress: { importedCount: number } = { importedCount: 0 },
): Promise<ImportReport> {
  let importedCount = 0;
  let failedCount = 0;
  let lines = 0;
  const errors: { line: number; message: string }[] = [];
  let batch: TaskDraft[] = [];

  const fail = (line: number, message: string): void => {
    failedCount++;
    if (errors.length < limits.maxReportedErrors) errors.push({ line, message });
  };
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    const drafts = batch;
    batch = [];
    importedCount += await tasks.createMany(principal, drafts);
    progress.importedCount = importedCount;
  };

  try {
    for await (const entry of entries) {
      if (++lines > limits.maxLines) {
        throw new LimitExceededError(`Import exceeds ${String(limits.maxLines)} lines`);
      }
      if ('error' in entry) {
        fail(entry.line, entry.error);
        continue;
      }
      try {
        batch.push(createTaskDraft(entry.input));
      } catch (error) {
        if (!(error instanceof ValidationError)) throw error;
        fail(entry.line, error.message);
        continue;
      }
      if (batch.length >= limits.batchSize) await flush();
    }
    await flush();
  } catch (error) {
    if (error instanceof LimitExceededError) {
      // Whatever was flushed before the limit stays saved: tell the client.
      throw new LimitExceededError(error.message, { ...error.details, importedCount });
    }
    throw error;
  }

  return { importedCount, failedCount, errors, errorsTruncated: failedCount > errors.length };
}
