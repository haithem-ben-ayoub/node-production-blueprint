import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { expectProblem, signUp, startApp, type Account, type TestContext } from './helpers.ts';

let ctx: TestContext;
before(async () => {
  ctx = await startApp();
});
after(async () => {
  await ctx.close();
});

interface TaskBody {
  id: string;
  title: string;
  description: string | null;
  completed: boolean;
  dueAt: string | null;
}

async function createTask(account: Account, payload: Record<string, unknown>): Promise<TaskBody> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/v1/tasks',
    headers: account.headers,
    payload,
  });
  assert.equal(response.statusCode, 201, response.body);
  return response.json<TaskBody>();
}

test('create, read, update and delete a task', async () => {
  const ada = await signUp(ctx.app);
  const created = await ctx.app.inject({
    method: 'POST',
    url: '/v1/tasks',
    headers: ada.headers,
    payload: { title: '  Write ADRs ', dueAt: '2027-01-15T09:30:00.000+01:00' },
  });
  assert.equal(created.statusCode, 201);
  const task = created.json<TaskBody>();
  assert.equal(created.headers['location'], `/v1/tasks/${task.id}`);
  assert.equal(task.title, 'Write ADRs');
  assert.equal(task.dueAt, '2027-01-15T08:30:00.000Z');

  const patched = await ctx.app.inject({
    method: 'PATCH',
    url: `/v1/tasks/${task.id}`,
    headers: ada.headers,
    payload: { completed: true, dueAt: null },
  });
  assert.equal(patched.statusCode, 200);
  const updated = patched.json<TaskBody>();
  assert.equal(updated.completed, true);
  assert.equal(updated.dueAt, null);

  const removed = await ctx.app.inject({
    method: 'DELETE',
    url: `/v1/tasks/${task.id}`,
    headers: ada.headers,
  });
  assert.equal(removed.statusCode, 204);
  const gone = await ctx.app.inject({ url: `/v1/tasks/${task.id}`, headers: ada.headers });
  expectProblem(gone, 404, 'NOT_FOUND');
});

test("another user's task is invisible: 404 on read, update and delete", async () => {
  const ada = await signUp(ctx.app);
  const eve = await signUp(ctx.app);
  const task = await createTask(ada, { title: 'private' });
  const url = `/v1/tasks/${task.id}`;

  expectProblem(await ctx.app.inject({ url, headers: eve.headers }), 404);
  expectProblem(
    await ctx.app.inject({
      method: 'PATCH',
      url,
      headers: eve.headers,
      payload: { completed: true },
    }),
    404,
  );
  expectProblem(await ctx.app.inject({ method: 'DELETE', url, headers: eve.headers }), 404);
  const list = await ctx.app.inject({ url: '/v1/tasks', headers: eve.headers });
  assert.deepEqual(list.json<{ items: unknown[] }>().items, []);
  const own = await ctx.app.inject({ url, headers: ada.headers });
  assert.equal(own.json<TaskBody>().completed, false);
});

test('malformed ids, cursors and query parameters are refused before the database', async () => {
  const ada = await signUp(ctx.app);
  const get = (url: string) => ctx.app.inject({ url, headers: ada.headers });

  const badId = expectProblem(await get('/v1/tasks/not-a-uuid'), 400, 'INVALID_REQUEST');
  assert.equal(badId.errors?.[0]?.field, 'params.id');

  const badCursor = expectProblem(await get('/v1/tasks?cursor=forged'), 422, 'VALIDATION_FAILED');
  assert.equal(badCursor.errors?.[0]?.field, 'cursor');

  expectProblem(await get('/v1/tasks?limit=0'), 400);
  expectProblem(await get('/v1/tasks?sort=title'), 400);
  expectProblem(await get(`/v1/tasks/${randomUUID()}`), 404);
});

test('domain rules answer 422; malformed bodies 400; wrong media types 415; oversize 413', async () => {
  const ada = await signUp(ctx.app);
  const post = (payload: string, contentType = 'application/json') =>
    ctx.app.inject({
      method: 'POST',
      url: '/v1/tasks',
      headers: { ...ada.headers, 'content-type': contentType },
      payload,
    });

  expectProblem(await post(JSON.stringify({ title: '   ' })), 422, 'VALIDATION_FAILED');
  expectProblem(await post(JSON.stringify({ title: 'x', owner: 'eve' })), 400, 'INVALID_REQUEST');
  expectProblem(await post('{"title": '), 400);
  expectProblem(await post('title=x', 'text/plain'), 415);
  expectProblem(await post(JSON.stringify({ title: 'x', description: 'y'.repeat(20_000) })), 413);
});

test('keyset pagination walks every task exactly once and filters on completion', async () => {
  const ada = await signUp(ctx.app);
  for (let i = 0; i < 25; i++) {
    await createTask(ada, { title: `task ${String(i)}`, completed: i % 5 === 0 });
  }

  const seen: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const suffix: string = cursor === null ? '' : `&cursor=${cursor}`;
    const response = await ctx.app.inject({
      url: `/v1/tasks?limit=10${suffix}`,
      headers: ada.headers,
    });
    const page = response.json<{ items: TaskBody[]; nextCursor: string | null }>();
    seen.push(...page.items.map((task) => task.id));
    cursor = page.nextCursor;
    pages++;
  } while (cursor !== null);

  assert.equal(pages, 3);
  assert.equal(seen.length, 25);
  assert.equal(new Set(seen).size, 25);

  const done = await ctx.app.inject({ url: '/v1/tasks?completed=true', headers: ada.headers });
  const items = done.json<{ items: TaskBody[] }>().items;
  assert.equal(items.length, 5);
  assert.ok(items.every((task) => task.completed));
});
