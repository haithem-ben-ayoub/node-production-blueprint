import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConflictError } from '../../../src/domain/errors.ts';
import { PersistenceError, translateDbError } from '../../../src/infrastructure/db/errors.ts';
import {
  MigrationError,
  planMigrations,
  readMigrations,
  type MigrationFile,
} from '../../../src/infrastructure/db/migrate.ts';

// Shape of pg's DatabaseError for a unique violation.
const uniqueViolation = Object.assign(new Error('duplicate key value'), {
  code: '23505',
  constraint: 'users_email_lower_key',
  detail: 'Key (lower(email))=(ada@example.com) already exists.',
});

test('maps a known unique violation to a ConflictError, keeping the driver error as cause', () => {
  const error = translateDbError(uniqueViolation, 'create user', {
    users_email_lower_key: 'An account already exists for this email',
  });
  assert.ok(error instanceof ConflictError);
  assert.equal(error.message, 'An account already exists for this email');
  assert.equal(error.cause, uniqueViolation);
});

test('anything else becomes an opaque PersistenceError without driver details in the message', () => {
  for (const raw of [uniqueViolation, new Error('connection terminated'), 'weird']) {
    const error = translateDbError(raw, 'list tasks');
    assert.ok(error instanceof PersistenceError);
    assert.equal(error.message, 'Database operation failed: list tasks');
  }
});

const file = (version: string, checksum = `sum-${version}`): MigrationFile => ({
  version,
  sql: '',
  checksum,
});

test('planMigrations returns pending files in order', () => {
  const files = [file('001_init.sql'), file('002_more.sql'), file('003_last.sql')];
  const pending = planMigrations(files, [
    { version: '001_init.sql', checksum: 'sum-001_init.sql' },
  ]);
  assert.deepEqual(
    pending.map((f) => f.version),
    ['002_more.sql', '003_last.sql'],
  );
});

test('planMigrations refuses an edited or vanished applied migration', () => {
  assert.throws(
    () =>
      planMigrations(
        [file('001_init.sql', 'changed')],
        [{ version: '001_init.sql', checksum: 'original' }],
      ),
    MigrationError,
  );
  assert.throws(
    () => planMigrations([], [{ version: '001_init.sql', checksum: 'original' }]),
    MigrationError,
  );
});

test('the shipped migrations are well named and checksummed', async () => {
  const migrations = await readMigrations(new URL('../../../migrations/', import.meta.url));
  assert.deepEqual(
    migrations.map((m) => m.version),
    ['001_init.sql'],
  );
  assert.match(migrations[0]?.checksum ?? '', /^[0-9a-f]{64}$/);
});
