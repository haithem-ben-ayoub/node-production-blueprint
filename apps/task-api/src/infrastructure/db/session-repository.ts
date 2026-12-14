import type { Pool } from 'pg';
import type { SessionRepository } from '../../application/ports.ts';
import type { Session } from '../../domain/session.ts';
import { translateDbError } from './errors.ts';

interface SessionRow {
  id: string;
  user_id: string;
  created_at: Date;
  expires_at: Date;
}

const COLUMNS = 'id, user_id, created_at, expires_at';

const toSession = (row: SessionRow): Session => ({
  id: row.id,
  userId: row.user_id,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
});

/** Revocation deletes the row: a revoked or expired token simply stops matching. */
export class PgSessionRepository implements SessionRepository {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async create(input: { userId: string; tokenHash: string; expiresAt: Date }): Promise<Session> {
    try {
      const { rows } = await this.#pool.query<SessionRow>(
        `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3) RETURNING ${COLUMNS}`,
        [input.userId, input.tokenHash, input.expiresAt],
      );
      return toSession(rows[0] as SessionRow);
    } catch (error) {
      throw translateDbError(error, 'create session');
    }
  }

  async findActiveByTokenHash(tokenHash: string, now: Date): Promise<Session | null> {
    try {
      const { rows } = await this.#pool.query<SessionRow>(
        `SELECT ${COLUMNS} FROM sessions WHERE token_hash = $1 AND expires_at > $2`,
        [tokenHash, now],
      );
      return rows[0] ? toSession(rows[0]) : null;
    } catch (error) {
      throw translateDbError(error, 'find session');
    }
  }

  async delete(id: string): Promise<void> {
    try {
      await this.#pool.query('DELETE FROM sessions WHERE id = $1', [id]);
    } catch (error) {
      throw translateDbError(error, 'delete session');
    }
  }

  async deleteAllForUser(userId: string, options: { exceptId?: string } = {}): Promise<number> {
    try {
      const { rowCount } = await this.#pool.query(
        'DELETE FROM sessions WHERE user_id = $1 AND ($2::uuid IS NULL OR id <> $2)',
        [userId, options.exceptId ?? null],
      );
      return rowCount ?? 0;
    } catch (error) {
      throw translateDbError(error, 'delete user sessions');
    }
  }
}
