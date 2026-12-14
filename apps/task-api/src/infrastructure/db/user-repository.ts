import type { Pool } from 'pg';
import type { UserRepository } from '../../application/ports.ts';
import type { User, UserWithCredentials } from '../../domain/user.ts';
import { translateDbError } from './errors.ts';

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = 'id, email, name, password_hash, created_at, updated_at';
const EMAIL_TAKEN = { users_email_lower_key: 'An account already exists for this email' };

const toAccount = (row: UserRow): UserWithCredentials => ({
  id: row.id,
  email: row.email,
  name: row.name,
  passwordHash: row.password_hash,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toUser = (row: UserRow): User => {
  const { passwordHash: _omitted, ...user } = toAccount(row);
  return user;
};

export class PgUserRepository implements UserRepository {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async create(input: { email: string; name: string; passwordHash: string }): Promise<User> {
    try {
      const { rows } = await this.#pool.query<UserRow>(
        `INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING ${COLUMNS}`,
        [input.email, input.name, input.passwordHash],
      );
      return toUser(rows[0] as UserRow);
    } catch (error) {
      throw translateDbError(error, 'create user', EMAIL_TAKEN);
    }
  }

  async findByEmail(email: string): Promise<UserWithCredentials | null> {
    try {
      const { rows } = await this.#pool.query<UserRow>(
        `SELECT ${COLUMNS} FROM users WHERE lower(email) = lower($1)`,
        [email],
      );
      return rows[0] ? toAccount(rows[0]) : null;
    } catch (error) {
      throw translateDbError(error, 'find user by email');
    }
  }

  async findById(id: string): Promise<UserWithCredentials | null> {
    try {
      const { rows } = await this.#pool.query<UserRow>(
        `SELECT ${COLUMNS} FROM users WHERE id = $1`,
        [id],
      );
      return rows[0] ? toAccount(rows[0]) : null;
    } catch (error) {
      throw translateDbError(error, 'find user by id');
    }
  }

  async update(
    id: string,
    changes: { email?: string; name?: string; passwordHash?: string },
  ): Promise<User | null> {
    try {
      // COALESCE keeps the current value for every field left undefined (sent as NULL).
      const { rows } = await this.#pool.query<UserRow>(
        `UPDATE users
            SET email = COALESCE($2, email),
                name = COALESCE($3, name),
                password_hash = COALESCE($4, password_hash),
                updated_at = now()
          WHERE id = $1
      RETURNING ${COLUMNS}`,
        [id, changes.email ?? null, changes.name ?? null, changes.passwordHash ?? null],
      );
      return rows[0] ? toUser(rows[0]) : null;
    } catch (error) {
      throw translateDbError(error, 'update user', EMAIL_TAKEN);
    }
  }

  async delete(id: string): Promise<boolean> {
    try {
      const { rowCount } = await this.#pool.query('DELETE FROM users WHERE id = $1', [id]);
      return rowCount === 1;
    } catch (error) {
      throw translateDbError(error, 'delete user');
    }
  }
}
