import { ValidationError } from './errors.ts';

export interface User {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface UserWithCredentials extends User {
  readonly passwordHash: string;
}

export const PASSWORD_MIN_LENGTH = 12;
/** Bounds the cost of hashing attacker-controlled input. */
export const PASSWORD_MAX_LENGTH = 128;
const EMAIL_MAX_LENGTH = 254;
const NAME_MAX_LENGTH = 100;
// Deliberately permissive: the only reliable validation of an address is a confirmation email.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Case-insensitive identity: `Ada@Example.com ` and `ada@example.com` are the same account. */
export function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (email.length > EMAIL_MAX_LENGTH || !EMAIL_SHAPE.test(email)) {
    throw ValidationError.single('email', 'must be a valid email address');
  }
  return email;
}

export function normalizeName(raw: string): string {
  const name = raw.trim();
  if (name.length === 0 || name.length > NAME_MAX_LENGTH) {
    throw ValidationError.single('name', `must contain 1 to ${String(NAME_MAX_LENGTH)} characters`);
  }
  return name;
}

/** Length in Unicode code points, the unit NIST SP 800-63B uses for password length. */
export function characterCount(value: string): number {
  return Array.from(value).length;
}

/**
 * Length is the policy (NIST SP 800-63B); no composition rules. The password is never trimmed:
 * every character the user typed is part of the secret.
 */
export function assertAcceptablePassword(password: string, field = 'password'): void {
  const length = characterCount(password);
  if (length < PASSWORD_MIN_LENGTH || length > PASSWORD_MAX_LENGTH) {
    throw ValidationError.single(
      field,
      `must contain ${String(PASSWORD_MIN_LENGTH)} to ${String(PASSWORD_MAX_LENGTH)} characters`,
    );
  }
}
