# 0004. Opaque revocable sessions and scrypt password hashing

- Status: accepted
- Date: 2026-12-15

## Context

Users must be able to log out of one device or all of them, and a password change must end the
other sessions. Credentials are a prime target, so storage, comparison and error reporting must
not leak more than necessary.

## Decision

- **Opaque bearer tokens, not JWT.** A token is 32 bytes from the CSPRNG, encoded base64url. The
  database stores only its SHA-256 digest with an expiry; a plain hash is enough because the input
  is random, not a human-chosen secret. Revoking deletes the row: logout, logout-all, password
  change and account deletion take effect on the next request.
- **scrypt** from `node:crypto`, with one of the OWASP Password Storage Cheat Sheet configurations
  (N = 2^15, r = 8, p = 3; about 32 MiB per hash), a random 16-byte salt and a self-describing
  format `scrypt$N$r$p$salt$key`. Verification reads the parameters from the stored value, so
  they can be raised later without invalidating existing hashes. Keys are compared with
  `timingSafeEqual`. No native module is needed, and hashing runs on the libuv thread pool.
- **Password policy by length** (12 to 128 characters, counted in code points), no composition
  rules, never trimmed. The upper bound caps the cost of hashing attacker-supplied input.
- **Anti-enumeration**: unknown email and wrong password produce the same `401` with the same
  message, and an unknown email still triggers a scrypt verification against a dummy hash, so the
  response time does not reveal whether an account exists.
- Sign-up and login sit behind a dedicated, stricter rate limit (see ADR 0002).

## Consequences

- Each authenticated request costs one indexed lookup; this is the price of immediate revocation.
- Tokens are useless if the sessions table leaks; password hashes are expensive to attack.
- Sign-up still reveals that an email is taken (`409`); avoiding it would need an email
  confirmation flow, which is out of scope.
- Expired rows are ignored at lookup but not purged by a scheduled job yet.
