import { UnauthorizedError } from '../domain/errors.ts';
import {
  assertAcceptablePassword,
  characterCount,
  normalizeEmail,
  normalizeName,
  PASSWORD_MAX_LENGTH,
  type User,
} from '../domain/user.ts';
import type {
  Clock,
  PasswordHasher,
  SessionRepository,
  SessionTokens,
  UserRepository,
} from './ports.ts';

export interface IssuedSession {
  readonly token: string;
  readonly expiresAt: Date;
}

export interface AuthenticatedPrincipal {
  readonly userId: string;
  readonly sessionId: string;
}

export interface AuthServiceDeps {
  readonly users: UserRepository;
  readonly sessions: SessionRepository;
  readonly hasher: PasswordHasher;
  readonly tokens: SessionTokens;
  readonly clock: Clock;
  readonly sessionTtlMs: number;
}

const INVALID_CREDENTIALS = 'Invalid email or password';

export class AuthService {
  readonly #deps: AuthServiceDeps;

  constructor(deps: AuthServiceDeps) {
    this.#deps = deps;
  }

  async signUp(input: {
    readonly email: string;
    readonly name: string;
    readonly password: string;
  }): Promise<{ readonly user: User; readonly session: IssuedSession }> {
    const email = normalizeEmail(input.email);
    const name = normalizeName(input.name);
    assertAcceptablePassword(input.password);

    const passwordHash = await this.#deps.hasher.hash(input.password);
    const user = await this.#deps.users.create({ email, name, passwordHash });
    return { user, session: await this.issueSession(user.id) };
  }

  /**
   * Same error and, as far as the hasher allows, same work whether the email is unknown or the
   * password is wrong: the hasher verifies against a dummy hash when there is no account.
   */
  async login(input: {
    readonly email: string;
    readonly password: string;
  }): Promise<{ readonly user: User; readonly session: IssuedSession }> {
    if (characterCount(input.password) > PASSWORD_MAX_LENGTH) {
      throw new UnauthorizedError(INVALID_CREDENTIALS);
    }
    let email: string | null;
    try {
      email = normalizeEmail(input.email);
    } catch {
      email = null;
    }

    const account = email === null ? null : await this.#deps.users.findByEmail(email);
    const valid = await this.#deps.hasher.verify(input.password, account?.passwordHash ?? null);
    if (account === null || !valid) throw new UnauthorizedError(INVALID_CREDENTIALS);

    const { passwordHash: _omitted, ...user } = account;
    return { user, session: await this.issueSession(account.id) };
  }

  async authenticate(token: string): Promise<AuthenticatedPrincipal> {
    const tokenHash = this.#deps.tokens.digest(token);
    if (tokenHash === null) throw new UnauthorizedError();
    const session = await this.#deps.sessions.findActiveByTokenHash(
      tokenHash,
      this.#deps.clock.now(),
    );
    if (session === null) throw new UnauthorizedError();
    return { userId: session.userId, sessionId: session.id };
  }

  async logout(principal: AuthenticatedPrincipal): Promise<void> {
    await this.#deps.sessions.delete(principal.sessionId);
  }

  async logoutAll(principal: AuthenticatedPrincipal): Promise<number> {
    return this.#deps.sessions.deleteAllForUser(principal.userId);
  }

  async issueSession(userId: string): Promise<IssuedSession> {
    const { token, tokenHash } = this.#deps.tokens.issue();
    const expiresAt = new Date(this.#deps.clock.now().getTime() + this.#deps.sessionTtlMs);
    await this.#deps.sessions.create({ userId, tokenHash, expiresAt });
    return { token, expiresAt };
  }
}
