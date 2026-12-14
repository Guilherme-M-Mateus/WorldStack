import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';

/** Access tokens are short-lived; refresh tokens rotate on every use. */
export const ACCESS_TTL_MS = 15 * 60_000;
export const REFRESH_TTL_MS = 30 * 86_400_000;

/** Opaque bearer token: 256 random bits. Only its hash is stored, so a leaked database can't be replayed. */
export const newToken = (): string => randomBytes(32).toString('base64url');
export const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');

/** argon2id with the library's defaults (OWASP minimum: 19 MiB, 2 passes). */
export const hashPassword = (password: string): Promise<string> => hash(password);

let dummy: Promise<string> | undefined;
/**
 * Checks a password against a stored hash. With no stored hash (unknown user) it still runs a full
 * verification, so response time doesn't reveal which usernames exist.
 */
export async function checkPassword(stored: string | undefined, password: string): Promise<boolean> {
  dummy ??= hashPassword('worldstack-dummy-password');
  const ok = await verify(stored ?? (await dummy), password).catch(() => false);
  return stored !== undefined && ok;
}

/**
 * Counts failed logins per key and blocks after `max` within `windowMs`. In memory: resets on restart.
 * Once it holds more than `maxKeys` keys, it drops the expired ones.
 */
export class AttemptLimiter {
  readonly #failures = new Map<string, number[]>();

  constructor(
    private readonly max = 10,
    private readonly windowMs = 15 * 60_000,
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 10_000,
  ) {}

  get size(): number {
    return this.#failures.size;
  }

  #recent(key: string): number[] {
    const since = this.now() - this.windowMs;
    const list = (this.#failures.get(key) ?? []).filter((t) => t > since);
    if (list.length) this.#failures.set(key, list);
    else this.#failures.delete(key);
    return list;
  }

  blocked(key: string): boolean {
    return this.#recent(key).length >= this.max;
  }

  failed(key: string): void {
    this.#failures.set(key, [...this.#recent(key), this.now()]);
    if (this.#failures.size > this.maxKeys) for (const k of [...this.#failures.keys()]) this.#recent(k);
  }

  reset(key: string): void {
    this.#failures.delete(key);
  }
}
