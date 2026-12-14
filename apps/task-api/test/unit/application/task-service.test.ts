import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { AuthenticatedPrincipal } from '../../../src/application/auth-service.ts';
import { TaskService } from '../../../src/application/task-service.ts';
import { NotFoundError, ValidationError } from '../../../src/domain/errors.ts';
import { createTaskDraft } from '../../../src/domain/task.ts';
import { FakeClock, InMemoryTaskRepository } from '../../support/fakes.ts';

const principal = (): AuthenticatedPrincipal => ({ userId: randomUUID(), sessionId: randomUUID() });

function setup() {
  const clock = new FakeClock();
  const repository = new InMemoryTaskRepository(clock);
  return { clock, repository, tasks: new TaskService({ tasks: repository }) };
}

test("a user cannot read, change or delete another user's task: it does not exist for them", async () => {
  const { tasks } = setup();
  const [ada, eve] = [principal(), principal()];
  const task = await tasks.create(ada, { title: 'private' });

  await assert.rejects(tasks.get(eve, task.id), NotFoundError);
  await assert.rejects(tasks.update(eve, task.id, { completed: true }), NotFoundError);
  await assert.rejects(tasks.delete(eve, task.id), NotFoundError);
  assert.deepEqual((await tasks.list(eve, {})).items, []);
  assert.equal((await tasks.get(ada, task.id)).completed, false);
});

test('a malformed id is "not found" without reaching the repository', async () => {
  const { tasks, repository } = setup();
  const before = repository.rows.size;
  await assert.rejects(tasks.get(principal(), '1; DROP TABLE tasks'), NotFoundError);
  assert.equal(repository.rows.size, before);
});

test('keyset pagination walks every task once, deterministic under identical timestamps', async () => {
  const { tasks, clock } = setup();
  const owner = principal();
  // 7 tasks over 3 distinct milliseconds: ties must be broken by id.
  for (let i = 0; i < 7; i++) {
    if (i % 3 === 0) clock.advance(1);
    await tasks.create(owner, { title: `task ${String(i)}` });
  }

  const seen: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = await tasks.list(owner, { limit: 3, cursor });
    seen.push(...page.items.map((t) => t.id));
    cursor = page.nextCursor ?? undefined;
    pages++;
  } while (cursor !== undefined);

  assert.equal(pages, 3);
  assert.equal(seen.length, 7);
  assert.equal(new Set(seen).size, 7);
  const full = (await tasks.list(owner, { limit: 100 })).items.map((t) => t.id);
  assert.deepEqual(seen, full);
});

test('the last page has no cursor, even when it is exactly full', async () => {
  const { tasks } = setup();
  const owner = principal();
  for (let i = 0; i < 3; i++) await tasks.create(owner, { title: `t${String(i)}` });
  assert.equal((await tasks.list(owner, { limit: 3 })).nextCursor, null);
});

test('list filters on completion and validates its inputs', async () => {
  const { tasks } = setup();
  const owner = principal();
  const done = await tasks.create(owner, { title: 'done', completed: true });
  await tasks.create(owner, { title: 'todo' });
  assert.deepEqual(
    (await tasks.list(owner, { completed: true })).items.map((t) => t.id),
    [done.id],
  );
  await assert.rejects(tasks.list(owner, { limit: 0 }), ValidationError);
  await assert.rejects(tasks.list(owner, { cursor: 'forged' }), ValidationError);
});

test('createMany enforces the batch bound that keeps import transactions short', async () => {
  const { tasks } = setup();
  const owner = principal();
  const draft = createTaskDraft({ title: 'imported' });
  assert.equal(await tasks.createMany(owner, []), 0);
  assert.equal(
    await tasks.createMany(
      owner,
      Array.from({ length: 500 }, () => draft),
    ),
    500,
  );
  await assert.rejects(
    tasks.createMany(
      owner,
      Array.from({ length: 501 }, () => draft),
    ),
    ValidationError,
  );
});
