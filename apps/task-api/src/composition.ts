import type { Pool } from 'pg';
import { AuthService } from './application/auth-service.ts';
import { TaskService } from './application/task-service.ts';
import { UserService } from './application/user-service.ts';
import { systemClock } from './infrastructure/clock.ts';
import type { Config } from './infrastructure/config.ts';
import { ScryptPasswordHasher } from './infrastructure/crypto/scrypt-hasher.ts';
import { sessionTokens } from './infrastructure/crypto/session-tokens.ts';
import { PgSessionRepository } from './infrastructure/db/session-repository.ts';
import { PgTaskRepository } from './infrastructure/db/task-repository.ts';
import { PgUserRepository } from './infrastructure/db/user-repository.ts';
import type { AppServices } from './infrastructure/http/app.ts';

/** Wires adapters to use cases. The only place that knows every concrete implementation. */
export function createServices(pool: Pool, config: Config): AppServices {
  const users = new PgUserRepository(pool);
  const sessions = new PgSessionRepository(pool);
  const hasher = new ScryptPasswordHasher();
  return {
    auth: new AuthService({
      users,
      sessions,
      hasher,
      tokens: sessionTokens,
      clock: systemClock,
      sessionTtlMs: config.sessions.ttlMs,
    }),
    users: new UserService({ users, sessions, hasher }),
    tasks: new TaskService({ tasks: new PgTaskRepository(pool) }),
  };
}
