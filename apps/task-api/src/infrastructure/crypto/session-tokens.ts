import { createHash, randomBytes } from 'node:crypto';
import type { SessionTokens } from '../../application/ports.ts';

const TOKEN_BYTES = 32;
// 32 random bytes in base64url without padding.
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

const sha256 = (token: string): string => createHash('sha256').update(token).digest('hex');

/**
 * Opaque bearer tokens: 256 bits from the CSPRNG. Only the SHA-256 digest is stored, so a database
 * leak does not yield usable tokens; a plain hash is enough because the input is random, not a
 * human-chosen secret.
 */
export const sessionTokens: SessionTokens = {
  issue() {
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    return { token, tokenHash: sha256(token) };
  },
  digest(token) {
    return TOKEN_SHAPE.test(token) ? sha256(token) : null;
  },
};
