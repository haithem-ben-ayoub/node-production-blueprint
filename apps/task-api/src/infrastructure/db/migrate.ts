import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { Pool } from 'pg';

export interface MigrationFile {
  readonly version: string;
  readonly sql: string;
  readonly checksum: string;
}

export interface AppliedMigration {
  readonly version: string;
  readonly checksum: string;
}

/** `apps/task-api/migrations/`, resolved the same way from `src/` and from `dist/`. */
export const DEFAULT_MIGRATIONS_DIR = new URL('../../../migrations/', import.meta.url);

export class MigrationError extends Error {
  override readonly name = 'MigrationError';
}

/**
 * Arbitrary bigint shared by every instance: only one of them migrates at a time. Sent as text and
 * cast by PostgreSQL, which avoids relying on the driver's BigInt serialisation.
 */
const MIGRATION_LOCK_KEY = '7316283746172005';
const FILE_PATTERN = /^(\d{3,})_[a-z0-9_]+\.sql$/;

export async function readMigrations(directory: URL): Promise<MigrationFile[]> {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  return Promise.all(
    names.map(async (name) => {
      if (!FILE_PATTERN.test(name))
        throw new MigrationError(`Invalid migration file name: ${name}`);
      const sql = await readFile(new URL(name, directory), 'utf8');
      return { version: name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    }),
  );
}

/**
 * Pure planning step: what is left to apply. Refuses to continue when history diverges, i.e. an
 * applied migration was edited or deleted, since the schema would no longer match the files.
 */
export function planMigrations(
  files: readonly MigrationFile[],
  applied: readonly AppliedMigration[],
): MigrationFile[] {
  const byVersion = new Map(files.map((file) => [file.version, file]));
  for (const done of applied) {
    const file = byVersion.get(done.version);
    if (file === undefined) {
      throw new MigrationError(`Applied migration ${done.version} no longer exists`);
    }
    if (file.checksum !== done.checksum) {
      throw new MigrationError(`Applied migration ${done.version} was modified`);
    }
  }
  const appliedVersions = new Set(applied.map((done) => done.version));
  return files.filter((file) => !appliedVersions.has(file.version));
}

/**
 * Applies pending migrations. A session-level advisory lock, held on one dedicated connection,
 * serialises concurrent runners (several replicas starting together). Each file runs in its own
 * transaction together with its bookkeeping row, so a failure leaves no half-applied file.
 */
export async function migrate(pool: Pool, directory: URL): Promise<string[]> {
  const files = await readMigrations(directory);
  const client = await pool.connect();
  let releaseError: Error | undefined;
  try {
    await client.query('SELECT pg_advisory_lock($1::bigint)', [MIGRATION_LOCK_KEY]);
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version    text PRIMARY KEY,
          checksum   text NOT NULL,
          applied_at timestamptz NOT NULL DEFAULT now()
        )`);
      const { rows } = await client.query<AppliedMigration>(
        'SELECT version, checksum FROM schema_migrations ORDER BY version',
      );
      const pending = planMigrations(files, rows);

      for (const file of pending) {
        await client.query('BEGIN');
        try {
          await client.query(file.sql);
          await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [
            file.version,
            file.checksum,
          ]);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw new MigrationError(`Migration ${file.version} failed`, { cause: error });
        }
      }
      return pending.map((file) => file.version);
    } finally {
      await client.query('SELECT pg_advisory_unlock($1::bigint)', [MIGRATION_LOCK_KEY]);
    }
  } catch (error) {
    // After a failure the connection may hold a lock or an aborted transaction: destroy it rather
    // than return it to the pool.
    releaseError = error instanceof Error ? error : new Error(String(error));
    throw error;
  } finally {
    client.release(releaseError);
  }
}
