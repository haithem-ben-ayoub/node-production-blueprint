import assert from 'node:assert/strict';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { expectProblem, signUp, startApp, type Account, type TestContext } from './helpers.ts';

interface ImportReport {
  importedCount: number;
  failedCount: number;
  errors: { line: number; message: string }[];
  errorsTruncated: boolean;
}

const line = (value: unknown) => `${JSON.stringify(value)}\n`;

const importBody = (ctx: TestContext, account: Account, payload: string | Readable) =>
  ctx.app.inject({
    method: 'POST',
    url: '/v1/tasks/import',
    headers: { ...account.headers, 'content-type': 'application/x-ndjson' },
    payload,
  });

async function exportLines(ctx: TestContext, account: Account) {
  const response = await ctx.app.inject({ url: '/v1/tasks/export', headers: account.headers });
  assert.equal(response.statusCode, 200);
  assert.match(String(response.headers['content-type']), /^application\/x-ndjson/);
  return response.body
    .split('\n')
    .filter((entry) => entry !== '')
    .map((entry) => JSON.parse(entry) as { title: string; completed: boolean });
}

test('import reports invalid lines by number, keeps valid ones, export returns them', async (t) => {
  const ctx = await startApp({ IMPORT_BATCH_SIZE: '2' });
  t.after(() => ctx.close());
  const ada = await signUp(ctx.app);

  const payload = [
    line({ title: 'first', completed: true }),
    '{"title": "broken"\n',
    line({ title: 'third', owner: 'eve' }),
    line({ title: '   ' }),
    '\r\n',
    `${JSON.stringify({ title: 'fifth', dueAt: '2027-03-01T00:00:00Z' })}\r\n`,
    JSON.stringify({ title: 'last line without newline' }),
  ].join('');
  const response = await importBody(ctx, ada, payload);
  assert.equal(response.statusCode, 200, response.body);
  const report = response.json<ImportReport>();
  assert.equal(report.importedCount, 3);
  assert.equal(report.failedCount, 3);
  assert.deepEqual(
    report.errors.map((error) => error.line),
    [2, 3, 4],
  );
  assert.match(report.errors[0]?.message ?? '', /^Invalid JSON/);
  assert.equal(report.errorsTruncated, false);

  const titles = (await exportLines(ctx, ada)).map((task) => task.title).sort();
  assert.deepEqual(titles, ['fifth', 'first', 'last line without newline']);
});

test('import refuses other media types, and anonymous clients before reading', async (t) => {
  const ctx = await startApp();
  t.after(() => ctx.close());
  const ada = await signUp(ctx.app);
  const json = await ctx.app.inject({
    method: 'POST',
    url: '/v1/tasks/import',
    headers: ada.headers,
    payload: { title: 'x' },
  });
  expectProblem(json, 415);
  const anonymous = await ctx.app.inject({
    method: 'POST',
    url: '/v1/tasks/import',
    headers: { 'content-type': 'application/x-ndjson' },
    payload: line({ title: 'x' }),
  });
  expectProblem(anonymous, 401);
});

test('a line limit stops the import with 413 and reports what was already saved', async (t) => {
  const ctx = await startApp({ IMPORT_MAX_LINES: '5', IMPORT_BATCH_SIZE: '2' });
  t.after(() => ctx.close());
  const ada = await signUp(ctx.app);
  const payload = Array.from({ length: 8 }, (_, i) => line({ title: `t${String(i)}` })).join('');
  const problem = expectProblem(await importBody(ctx, ada, payload), 413, 'LIMIT_EXCEEDED');
  // Lines 1-4 were committed in two batches; line 5 was pending when line 6 hit the limit.
  assert.equal(problem['importedCount'], 4);
  assert.equal((await exportLines(ctx, ada)).length, 4);
});

test('byte limit: a declared oversize body is refused upfront, a streamed one mid-way', async (t) => {
  const ctx = await startApp({ IMPORT_MAX_BYTES: '1024', IMPORT_BATCH_SIZE: '5' });
  t.after(() => ctx.close());
  const ada = await signUp(ctx.app);
  const big = Array.from({ length: 60 }, (_, i) =>
    line({ title: `task number ${String(i)}` }),
  ).join('');
  assert.ok(Buffer.byteLength(big) > 1024);

  const declared = expectProblem(await importBody(ctx, ada, big), 413, 'LIMIT_EXCEEDED');
  assert.equal(declared['maxBytes'], 1024);
  assert.equal(declared['importedCount'], undefined);
  assert.equal((await exportLines(ctx, ada)).length, 0);

  // A stream has no Content-Length: the limit is enforced while the bytes arrive.
  const streamed = expectProblem(
    await importBody(ctx, ada, Readable.from([big.slice(0, 600), big.slice(600)])),
    413,
    'LIMIT_EXCEEDED',
  );
  const saved = streamed['importedCount'];
  assert.equal(typeof saved, 'number');
  assert.equal((await exportLines(ctx, ada)).length, saved);
});

test('over-long lines are reported per line; the error list is capped', async (t) => {
  const ctx = await startApp({ IMPORT_MAX_LINE_BYTES: '256', IMPORT_MAX_REPORTED_ERRORS: '2' });
  t.after(() => ctx.close());
  const ada = await signUp(ctx.app);
  const payload = [
    line({ title: 'x'.repeat(300) }),
    line({ title: 'kept' }),
    'nope\n',
    'nope\n',
    'nope\n',
  ].join('');
  const report = (await importBody(ctx, ada, payload)).json<ImportReport>();
  assert.equal(report.importedCount, 1);
  assert.equal(report.failedCount, 4);
  assert.equal(report.errors.length, 2);
  assert.deepEqual(report.errors[0], { line: 1, message: 'Line exceeds 256 bytes' });
  assert.equal(report.errors[1]?.line, 3);
  assert.equal(report.errorsTruncated, true);
});

test('export streams a large volume; a client hang-up releases the database connection', async (t) => {
  const ctx = await startApp({
    IMPORT_MAX_LINES: '30000',
    IMPORT_MAX_BYTES: '10485760',
    IMPORT_BATCH_SIZE: '500',
  });
  t.after(() => ctx.close());
  const ada = await signUp(ctx.app);
  const total = 20_000;
  const payload = Array.from({ length: total }, (_, i) =>
    line({ title: `bulk ${String(i)}` }),
  ).join('');
  assert.equal((await importBody(ctx, ada, payload)).json<ImportReport>().importedCount, total);
  assert.equal((await exportLines(ctx, ada)).length, total);

  await ctx.app.listen({ host: '127.0.0.1', port: 0 });
  const { port } = ctx.app.server.address() as AddressInfo;
  let received = 0;
  await new Promise<void>((resolve, reject) => {
    const request = httpRequest(
      { host: '127.0.0.1', port, path: '/v1/tasks/export', headers: ada.headers },
      (response: IncomingMessage) => {
        response.once('data', (chunk: Buffer) => {
          received += chunk.length;
          // Stop reading, then hang up in the middle of the stream.
          response.pause();
          setTimeout(() => {
            request.destroy();
            resolve();
          }, 50);
        });
      },
    );
    request.on('error', (error) => {
      if (received === 0) reject(error);
    });
    request.end();
  });
  assert.ok(received > 0 && received < 1_000_000, `received ${String(received)} bytes`);

  // The cursor's connection must leave the pool's checked-out set.
  let checkedOut = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 100 && checkedOut > 0; i++) {
    checkedOut = ctx.pool.totalCount - ctx.pool.idleCount;
    if (checkedOut > 0) await sleep(20);
  }
  assert.equal(checkedOut, 0);
  assert.equal(ctx.pool.waitingCount, 0);
  assert.equal(
    ctx.logs.some((entry) => entry.includes('task export failed')),
    false,
  );
});
