import { ValidationError, type FieldIssue } from './errors.ts';

export interface Task {
  readonly id: string;
  readonly ownerId: string;
  readonly title: string;
  readonly description: string | null;
  readonly completed: boolean;
  readonly dueAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export const TITLE_MAX_LENGTH = 200;
export const DESCRIPTION_MAX_LENGTH = 2_000;

export interface TaskDraftInput {
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly dueAt?: Date | null | undefined;
  readonly completed?: boolean | undefined;
}

/** A task validated against domain invariants, ready to be persisted. */
export interface TaskDraft {
  readonly title: string;
  readonly description: string | null;
  readonly dueAt: Date | null;
  readonly completed: boolean;
}

export interface TaskChangesInput {
  readonly title?: string | undefined;
  readonly description?: string | null | undefined;
  readonly dueAt?: Date | null | undefined;
  readonly completed?: boolean | undefined;
}

export interface TaskChanges {
  readonly title?: string;
  readonly description?: string | null;
  readonly dueAt?: Date | null;
  readonly completed?: boolean;
}

function checkTitle(raw: string, issues: FieldIssue[]): string {
  const title = raw.trim();
  if (title.length === 0 || title.length > TITLE_MAX_LENGTH) {
    issues.push({
      field: 'title',
      message: `must contain 1 to ${String(TITLE_MAX_LENGTH)} characters`,
    });
  }
  return title;
}

function checkDescription(raw: string | null, issues: FieldIssue[]): string | null {
  if (raw === null) return null;
  const description = raw.trim();
  if (description.length > DESCRIPTION_MAX_LENGTH) {
    issues.push({
      field: 'description',
      message: `must contain at most ${String(DESCRIPTION_MAX_LENGTH)} characters`,
    });
  }
  return description.length === 0 ? null : description;
}

function checkDueAt(raw: Date | null, issues: FieldIssue[]): Date | null {
  if (raw !== null && Number.isNaN(raw.getTime())) {
    issues.push({ field: 'dueAt', message: 'must be a valid date' });
  }
  return raw;
}

export function createTaskDraft(input: TaskDraftInput): TaskDraft {
  const issues: FieldIssue[] = [];
  const draft: TaskDraft = {
    title: checkTitle(input.title, issues),
    description: checkDescription(input.description ?? null, issues),
    dueAt: checkDueAt(input.dueAt ?? null, issues),
    completed: input.completed ?? false,
  };
  if (issues.length > 0) throw new ValidationError(issues);
  return draft;
}

/** Validates a partial update; only the fields present are changed. */
export function createTaskChanges(input: TaskChangesInput): TaskChanges {
  const issues: FieldIssue[] = [];
  const changes: {
    title?: string;
    description?: string | null;
    dueAt?: Date | null;
    completed?: boolean;
  } = {};
  if (input.title !== undefined) changes.title = checkTitle(input.title, issues);
  if (input.description !== undefined)
    changes.description = checkDescription(input.description, issues);
  if (input.dueAt !== undefined) changes.dueAt = checkDueAt(input.dueAt, issues);
  if (input.completed !== undefined) changes.completed = input.completed;
  if (Object.keys(changes).length === 0 && issues.length === 0) {
    issues.push({ field: '*', message: 'at least one field must be provided' });
  }
  if (issues.length > 0) throw new ValidationError(issues);
  return changes;
}
