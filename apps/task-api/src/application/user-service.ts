import { NotFoundError, UnauthorizedError } from '../domain/errors.ts';
import {
  assertAcceptablePassword,
  normalizeEmail,
  normalizeName,
  type User,
} from '../domain/user.ts';
import type { AuthenticatedPrincipal } from './auth-service.ts';
import type { PasswordHasher, SessionRepository, UserRepository } from './ports.ts';

export interface UserServiceDeps {
  readonly users: UserRepository;
  readonly sessions: SessionRepository;
  readonly hasher: PasswordHasher;
}

export class UserService {
  readonly #deps: UserServiceDeps;

  constructor(deps: UserServiceDeps) {
    this.#deps = deps;
  }

  async getProfile(principal: AuthenticatedPrincipal): Promise<User> {
    const account = await this.#deps.users.findById(principal.userId);
    if (account === null) throw new NotFoundError('User');
    const { passwordHash: _omitted, ...user } = account;
    return user;
  }

  async updateProfile(
    principal: AuthenticatedPrincipal,
    input: { readonly email?: string | undefined; readonly name?: string | undefined },
  ): Promise<User> {
    const changes: { email?: string; name?: string } = {};
    if (input.email !== undefined) changes.email = normalizeEmail(input.email);
    if (input.name !== undefined) changes.name = normalizeName(input.name);
    if (Object.keys(changes).length === 0) return this.getProfile(principal);

    const user = await this.#deps.users.update(principal.userId, changes);
    if (user === null) throw new NotFoundError('User');
    return user;
  }

  /** Requires the current password and revokes every other session of the user. */
  async changePassword(
    principal: AuthenticatedPrincipal,
    input: { readonly currentPassword: string; readonly newPassword: string },
  ): Promise<void> {
    assertAcceptablePassword(input.newPassword, 'newPassword');
    const account = await this.#deps.users.findById(principal.userId);
    if (account === null) throw new NotFoundError('User');
    if (!(await this.#deps.hasher.verify(input.currentPassword, account.passwordHash))) {
      throw new UnauthorizedError('Current password is incorrect');
    }
    const passwordHash = await this.#deps.hasher.hash(input.newPassword);
    await this.#deps.users.update(principal.userId, { passwordHash });
    await this.#deps.sessions.deleteAllForUser(principal.userId, { exceptId: principal.sessionId });
  }

  async deleteAccount(principal: AuthenticatedPrincipal): Promise<void> {
    if (!(await this.#deps.users.delete(principal.userId))) throw new NotFoundError('User');
  }
}
