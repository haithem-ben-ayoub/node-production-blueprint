import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ValidationError } from '../../../src/domain/errors.ts';
import { createTaskChanges, createTaskDraft } from '../../../src/domain/task.ts';

test('createTaskDraft trims, defaults and turns a blank description into null', () => {
  assert.deepEqual(createTaskDraft({ title: '  Write ADRs ', description: '   ' }), {
    title: 'Write ADRs',
    description: null,
    dueAt: null,
    completed: false,
  });
});

test('createTaskDraft reports every invalid field at once', () => {
  assert.throws(
    () =>
      createTaskDraft({
        title: ' ',
        description: 'x'.repeat(2_001),
        dueAt: new Date('not a date'),
      }),
    (error) =>
      error instanceof ValidationError &&
      error.issues.map((issue) => issue.field).join() === 'title,description,dueAt',
  );
});

test('createTaskChanges keeps only provided fields and allows clearing nullable ones', () => {
  assert.deepEqual(createTaskChanges({ completed: true, description: null }), {
    completed: true,
    description: null,
  });
});

test('createTaskChanges refuses an empty patch', () => {
  assert.throws(() => createTaskChanges({}), ValidationError);
});
