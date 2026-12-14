import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLogger } from '../../../src/infrastructure/logger.ts';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const destination = {
    write(line: string) {
      lines.push(JSON.parse(line) as Record<string, unknown>);
    },
  };
  return { lines, logger: createLogger({ level: 'info' }, destination) };
}

test('masks credentials in requests and in any logged object', () => {
  const { lines, logger } = capture();
  logger.info(
    {
      req: {
        method: 'POST',
        url: '/v1/sessions',
        headers: { authorization: 'Bearer abc', cookie: 'sid=1' },
      },
      body: { email: 'ada@example.com', password: 'hunter2hunter2' },
      session: { token: 'abc', tokenHash: 'def' },
      password: 'top-level',
    },
    'request',
  );
  const [line] = lines;
  const serialized = JSON.stringify(line);
  for (const secret of ['Bearer abc', 'sid=1', 'hunter2hunter2', '"abc"', '"def"', 'top-level']) {
    assert.equal(serialized.includes(secret), false, `leaked ${secret}`);
  }
  assert.equal(serialized.includes('ada@example.com'), true);
  assert.equal(serialized.includes('[REDACTED]'), true);
});

test('emits structured JSON with a level label and ISO timestamp', () => {
  const { lines, logger } = capture();
  logger.warn('hello');
  const [line] = lines;
  assert.ok(line);
  assert.equal(line['level'], 'warn');
  assert.equal(line['msg'], 'hello');
  assert.equal(line['name'], 'task-api');
  assert.match(String(line['time']), /^\d{4}-\d{2}-\d{2}T/);
});
