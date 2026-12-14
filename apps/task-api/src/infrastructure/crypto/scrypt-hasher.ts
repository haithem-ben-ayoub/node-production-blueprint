import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import type { PasswordHasher } from '../../application/ports.ts';
import { PASSWORD_MAX_LENGTH } from '../../domain/user.ts';

export interface ScryptParams {
  /** CPU/memory cost, a power of two. */
  readonly N: number;
  readonly r: number;
  readonly p: number;
}

/**
 * One of the OWASP Password Storage Cheat Sheet scrypt configurations (N=2^15, r=8, p=3): about
 * 32 MiB per hash. `crypto.scrypt` runs on the libuv thread pool, so hashing does not block the
 * event loop (no worker_threads needed).
 */
export const DEFAULT_SCRYPT_PARAMS: ScryptParams = { N: 2 ** 15, r: 8, p: 3 };

const SALT_BYTES = 16;
const KEY_BYTES = 32;
const PREFIX = 'scrypt';
const MAX_N = 2 ** 20;
// Each UTF-8 character takes at most 4 bytes.
const MAX_PASSWORD_BYTES = PASSWORD_MAX_LENGTH * 4;

function derive(password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> {
  const options: ScryptOptions = {
    N: params.N,
    r: params.r,
    p: params.p,
    // Node rejects parameters needing more than `maxmem` (32 MiB by default); allow 2x headroom.
    maxmem: 256 * params.N * params.r,
  };
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFC'), salt, KEY_BYTES, options, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

interface ParsedHash {
  readonly params: ScryptParams;
  readonly salt: Buffer;
  readonly key: Buffer;
}

/** `scrypt$N$r$p$<salt b64>$<key b64>`: self-describing, so parameters can evolve per hash. */
export function parseScryptHash(stored: string): ParsedHash | null {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== PREFIX) return null;
  const [N, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const isPowerOfTwo = Number.isInteger(N) && N > 1 && N <= MAX_N && (N & (N - 1)) === 0;
  if (
    !isPowerOfTwo ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > 32 ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 16
  ) {
    return null;
  }
  const salt = Buffer.from(parts[4] ?? '', 'base64');
  const key = Buffer.from(parts[5] ?? '', 'base64');
  if (salt.length !== SALT_BYTES || key.length !== KEY_BYTES) return null;
  return { params: { N, r, p }, salt, key };
}

export class ScryptPasswordHasher implements PasswordHasher {
  readonly #params: ScryptParams;
  #dummyHash: Promise<string> | undefined;

  constructor(params: ScryptParams = DEFAULT_SCRYPT_PARAMS) {
    this.#params = params;
  }

  async hash(password: string): Promise<string> {
    if (Buffer.byteLength(password) > MAX_PASSWORD_BYTES) {
      throw new RangeError('Password exceeds the maximum length');
    }
    const salt = randomBytes(SALT_BYTES);
    const key = await derive(password, salt, this.#params);
    const { N, r, p } = this.#params;
    return [PREFIX, N, r, p, salt.toString('base64'), key.toString('base64')].join('$');
  }

  async verify(password: string, stored: string | null): Promise<boolean> {
    // No account, or an over-long input: spend the same work on a dummy hash and refuse.
    const knownAccount = stored !== null && Buffer.byteLength(password) <= MAX_PASSWORD_BYTES;
    const target = knownAccount ? stored : await this.#getDummyHash();
    const parsed = parseScryptHash(target);
    if (parsed === null) return false;

    const candidate = await derive(
      knownAccount ? password : password.slice(0, PASSWORD_MAX_LENGTH),
      parsed.salt,
      parsed.params,
    );
    return timingSafeEqual(candidate, parsed.key) && knownAccount;
  }

  #getDummyHash(): Promise<string> {
    this.#dummyHash ??= this.hash('dummy password used to equalise response time');
    return this.#dummyHash;
  }
}
