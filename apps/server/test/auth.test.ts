import { describe, expect, it } from 'vitest';
import { AttemptLimiter, checkPassword, hashPassword, newToken, tokenHash } from '../src/index.js';

describe('tokens', () => {
  it('are long, random and hashed for storage', () => {
    const a = newToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newToken()).not.toBe(a);
    expect(tokenHash(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash(a)).toBe(tokenHash(a));
  });
});

describe('passwords', () => {
  it('hash with argon2id and check correctly; unknown users never pass', async () => {
    const stored = await hashPassword('correct horse battery');
    expect(stored).toMatch(/^\$argon2id\$/);
    expect(await checkPassword(stored, 'correct horse battery')).toBe(true);
    expect(await checkPassword(stored, 'wrong')).toBe(false);
    expect(await checkPassword(undefined, 'worldstack-dummy-password')).toBe(false);
    expect(await checkPassword('not a hash', 'x')).toBe(false);
  });
});

describe('AttemptLimiter', () => {
  it('blocks after max failures within the window and forgets old ones', () => {
    let t = 0;
    const l = new AttemptLimiter(3, 1000, () => t);
    l.failed('k');
    l.failed('k');
    expect(l.blocked('k')).toBe(false);
    l.failed('k');
    expect(l.blocked('k')).toBe(true);
    expect(l.blocked('other')).toBe(false);
    t = 1001;
    expect(l.blocked('k')).toBe(false);
    l.failed('k');
    l.reset('k');
    expect(l.blocked('k')).toBe(false);
  });

  it('prunes expired keys once it holds more than maxKeys', () => {
    let t = 0;
    const l = new AttemptLimiter(3, 1000, () => t, 2);
    l.failed('a');
    l.failed('b');
    t = 2000;
    expect(l.size).toBe(2); // expired, but kept while under the cap
    l.failed('c');
    expect(l.size).toBe(1); // over the cap: expired a and b were swept
  });
});
