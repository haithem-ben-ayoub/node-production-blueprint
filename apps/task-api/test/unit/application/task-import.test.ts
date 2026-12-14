import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { importTasks, type ImportEntry } from '../../../src/application/task-import.ts';
import { TaskService } from '../../../src/application/task-service.ts';
import { LimitExceededError } from '../../../src/domain/errors.ts';
import { FakeClock, InMemoryTaskRepository } from '../../support/fakes.ts';

const limits = { maxLines: 100, batchSize: 3, maxReportedErrors: 2 };

function setup() {
  const repository = new InMemoryTaskRepository(new FakeClock());
  const batches: number[] = [];
  const createMany = repository.createMany.bind(repository);
  repository.createMany = (ownerId, drafts) => {
    batches.push(drafts.length);
    return createMany(ownerId, drafts);
  };
  const tasks = new TaskService({ tasks: repository });
  return {
    repository,
    batches,
    tasks,
    principal: { userId: randomUUID(), sessionId: randomUUID() },
  };
}

async function* from(entries: readonly ImportEntry[]): AsyncGenerator<ImportEntry> {
  yield* entries;
}

const valid = (line: number): ImportEntry => ({ line, input: { title: `task ${String(line)}` } });

test('imports valid entries in batches of batchSize and reports the rest line by line', async () => {
  const { tasks, principal, batches, repository } = setup();
  const report = await importTasks(
    tasks,
    principal,
    from([
      valid(1),
      { line: 2, error: 'Invalid JSON: Unexpected token' },
      valid(3),
      { line: 4, input: { title: '   ' } },
      valid(5),
      valid(6),
      valid(8),
    ]),
    limits,
  );
  assert.deepEqual(batches, [3, 2]);
  assert.equal(repository.rows.size, 5);
  assert.equal(report.importedCount, 5);
  assert.equal(report.failedCount, 2);
  assert.deepEqual(
    report.errors.map((e) => e.line),
    [2, 4],
  );
  assert.equal(report.errorsTruncated, false);
});

test('caps the reported errors but keeps counting them', async () => {
  const { tasks, principal } = setup();
  const report = await importTasks(
    tasks,
    principal,
    from([1, 2, 3, 4].map((line) => ({ line, error: 'bad' }))),
    limits,
  );
  assert.equal(report.failedCount, 4);
  assert.equal(report.errors.length, 2);
  assert.equal(report.errorsTruncated, true);
});

test('stops at maxLines and tells how many tasks were already saved', async () => {
  const { tasks, principal } = setup();
  const entries = Array.from({ length: 8 }, (_, i) => valid(i + 1));
  await assert.rejects(
    importTasks(tasks, principal, from(entries), { ...limits, maxLines: 7 }),
    (error) =>
      error instanceof LimitExceededError &&
      error.details['importedCount'] === 6 &&
      /7 lines/.test(error.message),
  );
});

test('a limit raised by the transport is enriched with the saved count', async () => {
  const { tasks, principal } = setup();
  async function* source(): AsyncGenerator<ImportEntry> {
    yield* [valid(1), valid(2), valid(3), valid(4)];
    throw new LimitExceededError('Import exceeds 10 bytes', { maxBytes: 10 });
  }
  await assert.rejects(
    importTasks(tasks, principal, source(), limits),
    (error) =>
      error instanceof LimitExceededError &&
      error.details['importedCount'] === 3 &&
      error.details['maxBytes'] === 10,
  );
});
