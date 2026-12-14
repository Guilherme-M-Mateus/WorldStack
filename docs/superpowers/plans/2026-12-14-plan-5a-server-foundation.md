# Plan 5a — Server Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create `apps/server` with the server's HTTP API: accounts and sessions, the server admin and sign-up setting, worlds, members with roles, and invite links — the part of the sync server that doesn't involve documents.

**Architecture:** A Hono app built by `createApp({ db, publicUrl, now?, onAccessChange? })`, tested in-process with `app.request` (no network). Data lives in a server SQLite database reached through the storage package's `Db` port (`nodePlatform.openDb`). Every database step runs through one ordered `Queue` (`Queue.run`) so concurrent requests never interleave transactions on the single connection; password hashing runs outside the queue. Passwords use argon2id; sessions are opaque random tokens stored only as SHA-256 hashes (access 15 min, refresh 30 days, rotating). `onAccessChange(worldId, userId | null)` is the seam plan 5b uses to drop live connections when access changes. Specs: foundation §4 (auth, server), features §A (roles).

**Tech Stack:** Node ≥ 24, TypeScript 7, Hono 4.13 (`~4.13.24`, the mature line; Hono 5 is days old), `@hono/node-server` 2.1.11, `@node-rs/argon2` 2.2, `@worldstack/storage` (Db port, Queue), Vitest 5.

---

## Where plan 5 sits

The sync server (old plan 5) is split into four plans, each ending in working, tested software:

| Plan | Delivers |
|---|---|
| **5a. Server foundation** (this plan) | Accounts, sessions, admin + sign-up setting, worlds, members and roles, invites — HTTP API |
| 5b. Sync | Hocuspocus with token auth; per-role doc access (secret GM docs, per-player docs); every incoming update validated (whole-state validators, timeline/anchor caps); worlds stored server-side with `WorldStore`; dropping connections on `onAccessChange`; players limited to the campaign date and filtered `causedBy` |
| 5c. Sync client | `packages/sync-client`: attach providers to a local `WorldStore`, put a world online, make a local copy, assets over HTTP |
| 5d. Packaging | Server entry point and build, Docker image, `docker-compose.yml` with Caddy |

**Prerequisite:** `main` with plan 4 merged (`@worldstack/core` 265, `@worldstack/storage` 89).

## Decisions made in this plan

- **Sign-up is closed after the first account** (who becomes admin). Others register with a valid invite link (used up at sign-up, which also joins its world) or once the admin opens sign-up. A fresh public server can't be filled with strangers' accounts. (Spec §4 updated.)
- **Opaque tokens, not JWTs:** revocable (logout ends every session of the user), nothing to sign or rotate keys for; only hashes are stored.
- **Login throttling:** 10 failed attempts per username per 15 minutes, in memory. Trade-off: someone can temporarily lock an account by failing its logins; acceptable for small self-hosted servers.
- **Unknown usernames take as long as wrong passwords** (a dummy argon2 verify), and both return the same error.
- **One owner per world;** the owner's role can't be changed or removed (no ownership transfer yet). Invites grant gm, player or viewer, never owner.
- **World ids come from the client:** putting a local world online keeps its id (`POST /api/worlds { id, name }`).
- **Requests are limited to 64 KB** (JSON only here; documents go through sync in 5b).
- **No server entry point yet:** running the server (env config, `serve()`, build) belongs to plan 5d.
- **First run:** whoever registers first on a fresh server becomes its admin. Plan 5d's deployment must close that window (e.g. an `ADMIN_SETUP_TOKEN` env var required for the first sign-up).
- **Kicking doesn't revoke shared invites:** a removed member can't reuse the invite they joined through, but can still sign up with a new account through any shared multi-use link that is still live. Owners should revoke shared multi-use links when kicking someone; the kick flow in the UI should offer this.
- **No per-IP rate limit here:** only per-username login throttling. Plan 5d's deployment should add a per-IP limit at the proxy (Caddy). If the listener speaks HTTP/2 to Node, re-check the JSON content-type rule: it keys on Content-Length / Transfer-Encoding, which an HTTP/2 request body may lack.
- **Post-review changes:** an invite is consumed at sign-up (joins its world in the same transaction); a login attempt is counted before the password check (parallel guesses stay limited); a member the owner removed can't rejoin through the same invite; world ids must be UUIDs and a taken id answers `code: "world_id_taken"`; reusing a rotated refresh token more than 30 s after rotation ends all the user's sessions (within 30 s it's just a 401: two windows refreshing at once); a dead invite at sign-up answers 410 and creates no account, even with open sign-up; invite links carry the token in the URL fragment; POST/PUT bodies must be JSON (415; bodyless requests such as logout need no Content-Type); at most 20 refresh tokens per user (plus the newest 50 rotated and 20 access tokens); a refresh chain ends 90 days after the sign-in that started it; logout and refresh-token reuse call the optional `onSessionsRevoked(userId)` hook (for plan 5b to drop live sockets); register checks for a taken username before hashing. Also: role checks run in the same transaction as the write, non-members always get 404, and world names lose control (`\p{Cc}`) and format (`\p{Cf}`: bidi marks, zero-width) characters.

## HTTP API

All bodies are JSON; a POST or PUT with a body (non-zero Content-Length or Transfer-Encoding) but without `Content-Type: application/json` gets 415. Errors are `{ "error": "…" }` with the status shown. Non-members of a world get 404 on every world route.

| Method & path | Auth | Does |
|---|---|---|
| `GET /api/server` | — | `{ openSignup }` |
| `POST /api/auth/register` | — | `{ username, password, invite? }` → 201 `{ user, accessToken, refreshToken, accessExpires, joined? }` (`joined: { worldId, role }` when a valid invite was used up); 403 closed, 409 taken, 410 the invite given is expired, used up or unknown (even with open sign-up) |
| `POST /api/auth/login` | — | `{ username, password }` → tokens; 401, 429 |
| `POST /api/auth/refresh` | — | `{ refreshToken }` → new tokens (old refresh token stops working; reusing it more than 30 s after rotation ends every session of the user); 401 |
| `POST /api/auth/logout` | user | ends every session of the user → 204 |
| `GET /api/me` | user | the user |
| `PUT /api/admin/settings` | admin | `{ openSignup }` |
| `GET /api/worlds` | user | worlds the user is in, with role |
| `POST /api/worlds` | user | `{ id, name }` (id a lowercase UUID) → 201, caller is owner; 409 `{ error, code: "world_id_taken" }` if the id exists |
| `DELETE /api/worlds/:id` | owner | 204 |
| `GET /api/worlds/:id/members` | member | `[{ userId, username, role }]` |
| `PUT /api/worlds/:id/members/:userId` | owner | `{ role: gm|player|viewer }` |
| `DELETE /api/worlds/:id/members/:userId` | owner, or self | 204; the owner can't leave |
| `POST /api/worlds/:id/invites` | owner | `{ role, expiresInHours = 168 (1–720), uses = 1 (1–1000, null = unlimited) }` → 201 with `token` and `url` (`<publicUrl>/invite#<token>`) |
| `GET /api/worlds/:id/invites` | owner | live invites, without tokens |
| `DELETE /api/worlds/:id/invites/:inviteId` | owner | 204 |
| `POST /api/invites/accept` | user | `{ token }` → `{ worldId, role }`; 410 expired/used up, 409 already a member, 403 removed from this world through that invite |

## Conventions for every task

- Work from the repo root on a feature branch. TDD: test, watch it fail, implement, watch it pass, commit.
- End every commit message with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## File structure

```
apps/server/
  package.json        @worldstack/server
  tsconfig.json
  src/
    db.ts             server SQLite schema + migrateServer
    auth.ts           tokens, argon2 passwords, AttemptLimiter
    app.ts            createApp: the HTTP API
    index.ts
  test/
    db.test.ts  auth.test.ts  app.test.ts
```

---

### Task 1: Package and database

**Files:**
- Create: `apps/server/package.json`
- Create: `apps/server/tsconfig.json`
- Create: `apps/server/src/db.ts`
- Create: `apps/server/src/index.ts`
- Test: `apps/server/test/db.test.ts`

- [ ] **Step 1: Package files**

`apps/server/package.json`:

```json
{
  "name": "@worldstack/server",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts"
  },
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc -p ."
  },
  "dependencies": {
    "@hono/node-server": "2.1.11",
    "@node-rs/argon2": "^2.2.2",
    "@worldstack/storage": "workspace:*",
    "hono": "~4.13.24"
  },
  "devDependencies": {
    "@types/node": "^26.6.12",
    "typescript": "^7.0.2",
    "vitest": "^5.1.2"
  }
}
```

`apps/server/tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "types": ["node"] },
  "include": ["src", "test"]
}
```

- [ ] **Step 2: Install**

Run: `pnpm install`

Expected: adds `hono`, `@hono/node-server`, `@node-rs/argon2` and links `@worldstack/storage`; `pnpm-lock.yaml` updates.

- [ ] **Step 3: Write the failing test**

`apps/server/test/db.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { nodePlatform } from '@worldstack/storage/node';
import { SERVER_DB_VERSION, migrateServer } from '../src/index.js';

describe('migrateServer', () => {
  it('creates the schema once, idempotently, with foreign keys on', async () => {
    const db = await nodePlatform.openDb(':memory:');
    await migrateServer(db);
    await migrateServer(db);
    const tables = await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
    expect(tables.map((t) => t.name)).toEqual(['invites', 'members', 'sessions', 'settings', 'users', 'worlds']);
    expect((await db.all<{ user_version: number }>('PRAGMA user_version'))[0]?.user_version).toBe(SERVER_DB_VERSION);
    expect((await db.all<{ foreign_keys: number }>('PRAGMA foreign_keys'))[0]?.foreign_keys).toBe(1);
  });

  it('refuses a database from a newer server', async () => {
    const db = await nodePlatform.openDb(':memory:');
    await db.exec(`PRAGMA user_version = ${SERVER_DB_VERSION + 1}`);
    await expect(migrateServer(db)).rejects.toThrow('newer WorldStack server');
  });
});
```

- [ ] **Step 4: Run and confirm failure**

Run: `pnpm --filter @worldstack/server exec vitest run test/db.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 5: Implement**

`apps/server/src/db.ts`:

```ts
import type { Db } from '@worldstack/storage';

/** Bump with a new step below whenever the server's SQLite layout changes. */
export const SERVER_DB_VERSION = 1;

const V1 = `
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE worlds (id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE members (
  world_id TEXT NOT NULL REFERENCES worlds (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'gm', 'player', 'viewer')),
  PRIMARY KEY (world_id, user_id)
);
CREATE INDEX members_user ON members (user_id);
CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  world_id TEXT NOT NULL REFERENCES worlds (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('gm', 'player', 'viewer')),
  expires INTEGER NOT NULL,
  uses_left INTEGER,
  created_by TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE
);
`;

/** STEPS[v] upgrades layout v to v + 1. */
const STEPS = [V1];

/** Prepares the server database connection and brings its layout up to SERVER_DB_VERSION. */
export async function migrateServer(db: Db): Promise<void> {
  await db.exec('PRAGMA foreign_keys = ON'); // per connection
  await db.exec('PRAGMA journal_mode = WAL');
  await db.exec('PRAGMA synchronous = FULL');
  const [row] = await db.all<{ user_version: number }>('PRAGMA user_version');
  const version = row?.user_version ?? 0;
  if (version > SERVER_DB_VERSION) throw new Error('The server database was written by a newer WorldStack server');
  for (let v = version; v < SERVER_DB_VERSION; v++) {
    await db.exec('BEGIN');
    try {
      await db.exec(STEPS[v]!);
      await db.exec(`PRAGMA user_version = ${v + 1}`);
      await db.exec('COMMIT');
    } catch (e) {
      await db.exec('ROLLBACK').catch(() => {});
      throw e;
    }
  }
}
```

Set `apps/server/src/index.ts` to:

```ts
export * from './db.js';
```

- [ ] **Step 6: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` 265, `@worldstack/storage` 89, `@worldstack/server` **2 passed**.

- [ ] **Step 7: Commit**

```bash
git add apps/server pnpm-lock.yaml
git commit -m "feat(server): package and server database"
```

---

### Task 2: Passwords, tokens and login throttling

**Files:**
- Create: `apps/server/src/auth.ts`
- Modify: `apps/server/src/index.ts`
- Test: `apps/server/test/auth.test.ts`

- [ ] **Step 1: Write the failing test**

`apps/server/test/auth.test.ts`:

```ts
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
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm --filter @worldstack/server exec vitest run test/auth.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`apps/server/src/auth.ts`:

```ts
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

/** Counts failed logins per key and blocks after `max` within `windowMs`. In memory: resets on restart. */
export class AttemptLimiter {
  readonly #failures = new Map<string, number[]>();

  constructor(
    private readonly max = 10,
    private readonly windowMs = 15 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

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
  }

  reset(key: string): void {
    this.#failures.delete(key);
  }
}
```

Set `apps/server/src/index.ts` to:

```ts
export * from './db.js';
export * from './auth.js';
```

- [ ] **Step 4: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` 265, `@worldstack/storage` 89, `@worldstack/server` **5 passed**.

- [ ] **Step 5: Commit**

```bash
git add apps/server
git commit -m "feat(server): passwords, tokens and login throttling"
```

---

### Task 3: HTTP API: accounts, worlds, members, invites

**Files:**
- Create: `apps/server/src/app.ts`
- Modify: `apps/server/src/index.ts`
- Test: `apps/server/test/app.test.ts`

Tests drive the real API through `app.request` against an in-memory SQLite database with a fake clock (token expiry, invite expiry, login window).

- [ ] **Step 1: Write the failing test**

`apps/server/test/app.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { nodePlatform } from '@worldstack/storage/node';
import { ACCESS_TTL_MS, createApp, migrateServer } from '../src/index.js';

const WORLD = '01a27457-f324-753e-acab-59317b345dd6';
const PASSWORD = 'correct horse battery';

async function server() {
  const db = await nodePlatform.openDb(':memory:');
  await migrateServer(db);
  let clock = 1_800_000_000_000;
  const changes: [string, string | null][] = [];
  const app = createApp({ db, publicUrl: 'https://ws.example/', now: () => clock, onAccessChange: (w, u) => changes.push([w, u]) });
  const req = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  };
  const register = async (username: string, extra: Record<string, unknown> = {}) =>
    req('POST', '/api/auth/register', { username, password: PASSWORD, ...extra });
  const tick = (ms: number) => {
    clock += ms;
  };
  return { db, req, register, tick, changes };
}

describe('accounts', () => {
  it('makes the first account admin and closes sign-up after it', async () => {
    const { register, req } = await server();
    const first = await register('gamemaster');
    expect(first.status).toBe(201);
    expect(first.json.user).toMatchObject({ username: 'gamemaster', isAdmin: true });
    expect((await register('stranger')).status).toBe(403);
    expect((await req('GET', '/api/server')).json).toEqual({ openSignup: false });
  });

  it('validates usernames and passwords, and refuses taken names regardless of case', async () => {
    const { register, req } = await server();
    await register('Mara');
    const adminToken = (await req('POST', '/api/auth/login', { username: 'mara', password: PASSWORD })).json.accessToken;
    await req('PUT', '/api/admin/settings', { openSignup: true }, adminToken);
    expect((await register('MARA')).status).toBe(409);
    expect((await register('no')).status).toBe(400);
    expect((await register('bad name!')).status).toBe(400);
    expect((await req('POST', '/api/auth/register', { username: 'okname', password: 'short' })).status).toBe(400);
    expect((await req('POST', '/api/auth/register', 'not json')).status).toBe(400);
  });

  it('lets only the admin open sign-up', async () => {
    const { register, req } = await server();
    const admin = (await register('admin')).json.accessToken;
    expect((await req('PUT', '/api/admin/settings', { openSignup: true }, admin)).status).toBe(200);
    const player = (await register('player')).json.accessToken;
    expect((await req('PUT', '/api/admin/settings', { openSignup: false }, player)).status).toBe(403);
    expect((await req('PUT', '/api/admin/settings', { openSignup: 'yes' }, admin)).status).toBe(400);
  });

  it('stores only hashes of passwords and tokens', async () => {
    const { db, register } = await server();
    const { json } = await register('gamemaster');
    const sessions = await db.all<{ token_hash: string }>('SELECT token_hash FROM sessions');
    expect(sessions.map((s) => s.token_hash)).not.toContain(json.accessToken);
    const [user] = await db.all<{ password_hash: string }>('SELECT password_hash FROM users');
    expect(user!.password_hash).toMatch(/^\$argon2id\$/);
  });
});

describe('sessions', () => {
  it('logs in, rejects wrong passwords and unknown users alike', async () => {
    const { register, req } = await server();
    await register('gamemaster');
    expect((await req('POST', '/api/auth/login', { username: 'gamemaster', password: PASSWORD })).status).toBe(200);
    const wrong = await req('POST', '/api/auth/login', { username: 'gamemaster', password: 'not the password' });
    const unknown = await req('POST', '/api/auth/login', { username: 'nobody', password: PASSWORD });
    expect(wrong).toEqual({ status: 401, json: { error: 'Wrong username or password' } });
    expect(unknown).toEqual(wrong);
  });

  it('blocks a username after 10 failed logins, then recovers after the window', async () => {
    const { register, req, tick } = await server();
    await register('gamemaster');
    for (let i = 0; i < 10; i++) await req('POST', '/api/auth/login', { username: 'gamemaster', password: 'wrong password!' });
    expect((await req('POST', '/api/auth/login', { username: 'gamemaster', password: PASSWORD })).status).toBe(429);
    tick(16 * 60_000);
    expect((await req('POST', '/api/auth/login', { username: 'gamemaster', password: PASSWORD })).status).toBe(200);
  });

  it('expires access tokens and rotates refresh tokens', async () => {
    const { register, req, tick } = await server();
    const { accessToken, refreshToken } = (await register('gamemaster')).json;
    expect((await req('GET', '/api/me', undefined, accessToken)).json).toMatchObject({ username: 'gamemaster' });
    tick(ACCESS_TTL_MS + 1);
    expect((await req('GET', '/api/me', undefined, accessToken)).status).toBe(401);
    const renewed = await req('POST', '/api/auth/refresh', { refreshToken });
    expect(renewed.status).toBe(200);
    expect((await req('GET', '/api/me', undefined, renewed.json.accessToken)).status).toBe(200);
    expect((await req('POST', '/api/auth/refresh', { refreshToken })).status).toBe(401); // used up
  });

  it('logs out every session of the user', async () => {
    const { register, req } = await server();
    const { accessToken, refreshToken } = (await register('gamemaster')).json;
    const other = (await req('POST', '/api/auth/login', { username: 'gamemaster', password: PASSWORD })).json;
    expect((await req('POST', '/api/auth/logout', undefined, accessToken)).status).toBe(204);
    expect((await req('GET', '/api/me', undefined, other.accessToken)).status).toBe(401);
    expect((await req('POST', '/api/auth/refresh', { refreshToken })).status).toBe(401);
  });

  it('refuses oversized request bodies', async () => {
    const { req } = await server();
    const res = await req('POST', '/api/auth/register', { username: 'big', password: 'x'.repeat(100_000) });
    expect(res).toEqual({ status: 413, json: { error: 'Request too large' } });
  });

  it('refuses requests without a valid token', async () => {
    const { req } = await server();
    expect((await req('GET', '/api/me')).status).toBe(401);
    expect((await req('GET', '/api/me', undefined, 'forged')).status).toBe(401);
  });
});

describe('worlds, members and invites', () => {
  async function table() {
    const s = await server();
    const gm = (await s.register('gamemaster')).json.accessToken as string;
    expect((await s.req('POST', '/api/worlds', { id: WORLD, name: 'Ashfall' }, gm)).status).toBe(201);
    const invite = async (body: Record<string, unknown>) => (await s.req('POST', `/api/worlds/${WORLD}/invites`, body, gm)).json;
    const join = async (username: string, token: string) => {
      const reg = await s.register(username, { invite: token });
      expect(reg.status).toBe(201);
      const access = reg.json.accessToken as string;
      return { access, accept: await s.req('POST', '/api/invites/accept', { token }, access), id: reg.json.user.id as string };
    };
    return { ...s, gm, invite, join };
  }

  it('puts a world online once, under its own id, with the caller as owner', async () => {
    const { req, gm } = await table();
    expect((await req('POST', '/api/worlds', { id: WORLD, name: 'Again' }, gm)).status).toBe(409);
    expect((await req('POST', '/api/worlds', { id: 'not-an-id', name: 'X' }, gm)).status).toBe(400);
    expect((await req('POST', '/api/worlds', { id: WORLD.replace('6', '7'), name: '' }, gm)).status).toBe(400);
    expect((await req('GET', '/api/worlds', undefined, gm)).json).toEqual([{ id: WORLD, name: 'Ashfall', role: 'owner' }]);
  });

  it('invites a player who signs up with the link while sign-up is closed', async () => {
    const { req, invite, join } = await table();
    const inv = await invite({ role: 'player' });
    expect(inv.url).toBe(`https://ws.example/invite/${inv.token}`);
    const mara = await join('mara', inv.token);
    expect(mara.accept.json).toEqual({ worldId: WORLD, role: 'player' });
    expect((await req('GET', '/api/worlds', undefined, mara.access)).json).toEqual([{ id: WORLD, name: 'Ashfall', role: 'player' }]);
    // single use by default
    expect((await req('POST', '/api/auth/register', { username: 'third', password: PASSWORD, invite: inv.token })).status).toBe(403);
  });

  it('honours expiry, use counts and revocation, and never lists tokens', async () => {
    const { req, gm, invite, join, tick } = await table();
    const unlimited = await invite({ role: 'viewer', uses: null, expiresInHours: 1 });
    await join('ana1', unlimited.token);
    const b = await join('ben1', unlimited.token);
    expect(b.accept.status).toBe(200);
    expect((await req('POST', '/api/invites/accept', { token: unlimited.token }, b.access)).status).toBe(409);
    const listed = (await req('GET', `/api/worlds/${WORLD}/invites`, undefined, gm)).json;
    expect(JSON.stringify(listed)).not.toContain(unlimited.token);
    const revoked = await invite({ role: 'player', uses: 5 });
    await req('DELETE', `/api/worlds/${WORLD}/invites/${revoked.id}`, undefined, gm);
    expect((await req('POST', '/api/invites/accept', { token: revoked.token }, b.access)).status).toBe(410);
    tick(2 * 3_600_000);
    const c = await req('POST', '/api/auth/register', { username: 'cid1', password: PASSWORD, invite: unlimited.token });
    expect(c.status).toBe(403); // expired
  });

  it('validates invites and refuses inviting owners', async () => {
    const { req, gm } = await table();
    const bad = (body: unknown) => req('POST', `/api/worlds/${WORLD}/invites`, body, gm);
    expect((await bad({ role: 'owner' })).status).toBe(400);
    expect((await bad({ role: 'player', expiresInHours: 0 })).status).toBe(400);
    expect((await bad({ role: 'player', uses: 0 })).status).toBe(400);
    expect((await bad({ role: 'player', uses: 1.5 })).status).toBe(400);
  });

  it('lets only the owner manage members, invites and the world', async () => {
    const { req, gm, invite, join, changes } = await table();
    const mara = await join('mara', (await invite({ role: 'player' })).token);
    expect((await req('POST', `/api/worlds/${WORLD}/invites`, { role: 'player' }, mara.access)).status).toBe(403);
    expect((await req('PUT', `/api/worlds/${WORLD}/members/${mara.id}`, { role: 'gm' }, mara.access)).status).toBe(403);
    expect((await req('DELETE', `/api/worlds/${WORLD}`, undefined, mara.access)).status).toBe(403);

    expect((await req('PUT', `/api/worlds/${WORLD}/members/${mara.id}`, { role: 'gm' }, gm)).json).toEqual({ userId: mara.id, role: 'gm' });
    expect(changes).toEqual([[WORLD, mara.id]]);
    const members = (await req('GET', `/api/worlds/${WORLD}/members`, undefined, mara.access)).json;
    expect(members.map((m: { username: string; role: string }) => [m.username, m.role])).toEqual([['gamemaster', 'owner'], ['mara', 'gm']]);
    const ownerId = members.find((m: { role: string }) => m.role === 'owner').userId;
    expect((await req('PUT', `/api/worlds/${WORLD}/members/${ownerId}`, { role: 'player' }, gm)).status).toBe(409);
    expect((await req('PUT', `/api/worlds/${WORLD}/members/${mara.id}`, { role: 'owner' }, gm)).status).toBe(400);
  });

  it('lets members leave, keeps the owner, and hides worlds from non-members', async () => {
    const { req, gm, invite, join, changes } = await table();
    const mara = await join('mara', (await invite({ role: 'player' })).token);
    const ownerId = (await req('GET', '/api/me', undefined, gm)).json.id;
    expect((await req('DELETE', `/api/worlds/${WORLD}/members/${ownerId}`, undefined, gm)).status).toBe(409);
    expect((await req('DELETE', `/api/worlds/${WORLD}/members/${mara.id}`, undefined, mara.access)).status).toBe(204);
    expect((await req('GET', `/api/worlds/${WORLD}/members`, undefined, mara.access)).status).toBe(404);
    expect(changes).toEqual([[WORLD, mara.id]]);
  });

  it('deletes a world with its members and invites', async () => {
    const { db, req, gm, invite, changes } = await table();
    await invite({ role: 'player' });
    expect((await req('DELETE', `/api/worlds/${WORLD}`, undefined, gm)).status).toBe(204);
    expect(changes).toEqual([[WORLD, null]]);
    expect(await db.all('SELECT * FROM members')).toEqual([]);
    expect(await db.all('SELECT * FROM invites')).toEqual([]);
  });
});

describe('concurrency', () => {
  it('serialises concurrent requests on the single connection', async () => {
    const { register, req } = await server();
    const admin = (await register('admin')).json.accessToken;
    await req('PUT', '/api/admin/settings', { openSignup: true }, admin);
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => register(`user${i}`)));
    expect(results.map((r) => r.status)).toEqual(Array(20).fill(201));
    const clash = await Promise.all([register('same'), register('same')]);
    expect(clash.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm --filter @worldstack/server exec vitest run test/app.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`apps/server/src/app.ts`:

```ts
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Context } from 'hono';
import { Queue } from '@worldstack/storage';
import type { Db } from '@worldstack/storage';
import {
  ACCESS_TTL_MS, AttemptLimiter, REFRESH_TTL_MS, checkPassword, hashPassword, newToken, tokenHash,
} from './auth.js';

export type Role = 'owner' | 'gm' | 'player' | 'viewer';
const INVITABLE: readonly Role[] = ['gm', 'player', 'viewer'];

export interface User {
  id: string;
  username: string;
  isAdmin: boolean;
}

export interface ServerOptions {
  /** The server database (one connection; run migrateServer first). */
  db: Db;
  /** Base URL people open, used to build invite links. */
  publicUrl: string;
  now?: () => number;
  /** Called after a member's role changes or they lose access, so live connections can be closed (plan 5b). */
  onAccessChange?: (worldId: string, userId: string | null) => void;
}

const USERNAME = /^[a-z0-9_.-]{3,32}$/i;
const WORLD_ID = /^[0-9a-f-]{36}$/;
const MIN_PASSWORD = 10;
const MAX_PASSWORD = 1024;

type Env = { Variables: { user: User } };
const fail = (c: Context, status: 400 | 401 | 403 | 404 | 409 | 410 | 429, error: string) => c.json({ error }, status);

async function body(c: Context): Promise<Record<string, unknown> | null> {
  const b: unknown = await c.req.json().catch(() => null);
  return typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
}

/**
 * The server's HTTP API: accounts, sessions, worlds, members and invites (foundation spec §4, features spec §A).
 * Sync and documents are added by plan 5b.
 */
export function createApp(opts: ServerOptions): Hono<Env> {
  const { db } = opts;
  const now = opts.now ?? Date.now;
  // One connection: every database step runs in order so transactions from concurrent requests never interleave.
  const queue = new Queue();
  const run = <T>(fn: () => Promise<T>) => queue.run(fn);
  const tx = <T>(fn: () => Promise<T>) =>
    run(async () => {
      await db.exec('BEGIN');
      try {
        const r = await fn();
        await db.exec('COMMIT');
        return r;
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
      }
    });
  const one = async <T>(sql: string, params: (string | number | null)[] = []) => (await db.all<T>(sql, params))[0];
  const limiter = new AttemptLimiter(10, 15 * 60_000, now);

  const openSignup = async () => (await one<{ value: string }>("SELECT value FROM settings WHERE key = 'open_signup'"))?.value === 'true';

  async function issue(userId: string) {
    const accessToken = newToken();
    const refreshToken = newToken();
    const t = now();
    await db.run('DELETE FROM sessions WHERE expires <= ?', [t]);
    await db.run('INSERT INTO sessions (token_hash, user_id, kind, expires) VALUES (?, ?, ?, ?)', [tokenHash(accessToken), userId, 'access', t + ACCESS_TTL_MS]);
    await db.run('INSERT INTO sessions (token_hash, user_id, kind, expires) VALUES (?, ?, ?, ?)', [tokenHash(refreshToken), userId, 'refresh', t + REFRESH_TTL_MS]);
    return { accessToken, refreshToken, accessExpires: t + ACCESS_TTL_MS };
  }

  const userOf = (r: { id: string; username: string; is_admin: number }): User => ({ id: r.id, username: r.username, isAdmin: r.is_admin === 1 });

  async function validInvite(token: string) {
    return one<{ id: string; world_id: string; role: Role; uses_left: number | null }>(
      'SELECT id, world_id, role, uses_left FROM invites WHERE token_hash = ? AND expires > ? AND (uses_left IS NULL OR uses_left > 0)',
      [tokenHash(token), now()],
    );
  }

  const roleIn = async (worldId: string, userId: string) =>
    (await run(() => one<{ role: Role }>('SELECT role FROM members WHERE world_id = ? AND user_id = ?', [worldId, userId])))?.role;

  const app = new Hono<Env>();
  // Requests here are small JSON; anything bigger is a mistake or an attack.
  app.use('/api/*', bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'Request too large' }, 413) }));

  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: 'Internal server error' }, 500);
  });

  app.get('/api/server', async (c) => c.json({ openSignup: await run(openSignup) }));

  /** First account becomes admin; later ones need open sign-up or a valid invite (consumed on accept). */
  app.post('/api/auth/register', async (c) => {
    const b = await body(c);
    const username = b?.username;
    const password = b?.password;
    if (typeof username !== 'string' || !USERNAME.test(username)) return fail(c, 400, 'Username must be 3–32 letters, digits, ".", "_" or "-"');
    if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
      return fail(c, 400, `Password must be ${MIN_PASSWORD}–${MAX_PASSWORD} characters`);
    }
    const invite = typeof b?.invite === 'string' ? b.invite : undefined;
    const passwordHash = await hashPassword(password); // outside the queue: hashing is slow on purpose
    const result = await tx(async () => {
      const count = (await one<{ n: number }>('SELECT count(*) AS n FROM users'))!.n;
      const allowed = count === 0 || (await openSignup()) || (invite !== undefined && (await validInvite(invite)) !== undefined);
      if (!allowed) return 'closed' as const;
      if (await one('SELECT id FROM users WHERE username = ?', [username])) return 'taken' as const;
      const user: User = { id: randomUUID(), username, isAdmin: count === 0 };
      await db.run('INSERT INTO users (id, username, password_hash, is_admin, created) VALUES (?, ?, ?, ?, ?)', [user.id, username, passwordHash, user.isAdmin ? 1 : 0, now()]);
      return { user, ...(await issue(user.id)) };
    });
    if (result === 'closed') return fail(c, 403, 'Sign-up is closed on this server; ask for an invite link');
    if (result === 'taken') return fail(c, 409, 'That username is taken');
    return c.json(result, 201);
  });

  app.post('/api/auth/login', async (c) => {
    const b = await body(c);
    const username = typeof b?.username === 'string' ? b.username : '';
    const password = typeof b?.password === 'string' ? b.password.slice(0, MAX_PASSWORD) : '';
    const key = username.toLowerCase();
    if (limiter.blocked(key)) return fail(c, 429, 'Too many failed attempts; try again later');
    const row = await run(() => one<{ id: string; username: string; is_admin: number; password_hash: string }>('SELECT * FROM users WHERE username = ?', [username]));
    if (!(await checkPassword(row?.password_hash, password)) || !row) {
      limiter.failed(key);
      return fail(c, 401, 'Wrong username or password');
    }
    limiter.reset(key);
    const tokens = await tx(() => issue(row.id));
    return c.json({ user: userOf(row), ...tokens });
  });

  /** Rotates: the refresh token used here stops working. */
  app.post('/api/auth/refresh', async (c) => {
    const b = await body(c);
    if (typeof b?.refreshToken !== 'string') return fail(c, 400, 'refreshToken is required');
    const h = tokenHash(b.refreshToken);
    const result = await tx(async () => {
      const s = await one<{ user_id: string }>("SELECT user_id FROM sessions WHERE token_hash = ? AND kind = 'refresh' AND expires > ?", [h, now()]);
      if (!s) return undefined;
      await db.run('DELETE FROM sessions WHERE token_hash = ?', [h]);
      const u = await one<{ id: string; username: string; is_admin: number }>('SELECT id, username, is_admin FROM users WHERE id = ?', [s.user_id]);
      return u && { user: userOf(u), ...(await issue(u.id)) };
    });
    return result ? c.json(result) : fail(c, 401, 'Session expired; sign in again');
  });

  // Everything below needs a valid access token.
  const authed = new Hono<Env>();
  authed.use(async (c, next) => {
    const m = /^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '');
    const row = m
      ? await run(() =>
          one<{ id: string; username: string; is_admin: number }>(
            "SELECT u.id, u.username, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.kind = 'access' AND s.expires > ?",
            [tokenHash(m[1]!), now()],
          ),
        )
      : undefined;
    if (!row) return fail(c, 401, 'Sign in first');
    c.set('user', userOf(row));
    await next();
  });

  authed.post('/auth/logout', async (c) => {
    await run(() => db.run('DELETE FROM sessions WHERE user_id = ?', [c.get('user').id]));
    return c.body(null, 204);
  });

  authed.get('/me', (c) => c.json(c.get('user')));

  authed.put('/admin/settings', async (c) => {
    if (!c.get('user').isAdmin) return fail(c, 403, 'Only the server admin can change settings');
    const b = await body(c);
    if (typeof b?.openSignup !== 'boolean') return fail(c, 400, 'openSignup must be true or false');
    await run(() => db.run("INSERT INTO settings (key, value) VALUES ('open_signup', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [String(b.openSignup)]));
    return c.json({ openSignup: b.openSignup });
  });

  authed.get('/worlds', async (c) =>
    c.json(
      await run(() =>
        db.all('SELECT w.id, w.name, m.role FROM members m JOIN worlds w ON w.id = m.world_id WHERE m.user_id = ? ORDER BY w.name', [c.get('user').id]),
      ),
    ),
  );

  /** Puts a world online under the id it already has locally; the caller becomes its owner. */
  authed.post('/worlds', async (c) => {
    const b = await body(c);
    const id = b?.id;
    const name = typeof b?.name === 'string' ? b.name.trim() : '';
    if (typeof id !== 'string' || !WORLD_ID.test(id)) return fail(c, 400, 'id must be the world\'s id');
    if (!name || name.length > 100) return fail(c, 400, 'name must be 1–100 characters');
    const created = await tx(async () => {
      if (await one('SELECT id FROM worlds WHERE id = ?', [id])) return false;
      await db.run('INSERT INTO worlds (id, name, created) VALUES (?, ?, ?)', [id, name, now()]);
      await db.run("INSERT INTO members (world_id, user_id, role) VALUES (?, ?, 'owner')", [id, c.get('user').id]);
      return true;
    });
    return created ? c.json({ id, name, role: 'owner' }, 201) : fail(c, 409, 'This world is already on this server');
  });

  authed.delete('/worlds/:id', async (c) => {
    const id = c.req.param('id');
    if ((await roleIn(id, c.get('user').id)) !== 'owner') return fail(c, 403, 'Only the owner can delete a world');
    await run(() => db.run('DELETE FROM worlds WHERE id = ?', [id]));
    opts.onAccessChange?.(id, null);
    return c.body(null, 204);
  });

  authed.get('/worlds/:id/members', async (c) => {
    const id = c.req.param('id');
    if (!(await roleIn(id, c.get('user').id))) return fail(c, 404, 'No such world');
    return c.json(
      await run(() =>
        db.all('SELECT u.id AS userId, u.username, m.role FROM members m JOIN users u ON u.id = m.user_id WHERE m.world_id = ? ORDER BY u.username', [id]),
      ),
    );
  });

  /** The owner sets another member's role (owner itself can't be granted or removed here). */
  authed.put('/worlds/:id/members/:userId', async (c) => {
    const { id, userId } = c.req.param();
    if ((await roleIn(id, c.get('user').id)) !== 'owner') return fail(c, 403, 'Only the owner can change roles');
    const b = await body(c);
    const role = b?.role as Role;
    if (!INVITABLE.includes(role)) return fail(c, 400, 'role must be gm, player or viewer');
    const current = await roleIn(id, userId);
    if (!current) return fail(c, 404, 'Not a member of this world');
    if (current === 'owner') return fail(c, 409, 'The owner\'s role can\'t be changed');
    await run(() => db.run('UPDATE members SET role = ? WHERE world_id = ? AND user_id = ?', [role, id, userId]));
    opts.onAccessChange?.(id, userId);
    return c.json({ userId, role });
  });

  /** The owner removes a member, or a member leaves. The owner can't leave their own world. */
  authed.delete('/worlds/:id/members/:userId', async (c) => {
    const { id, userId } = c.req.param();
    const me = c.get('user').id;
    const mine = await roleIn(id, me);
    if (!mine) return fail(c, 404, 'No such world');
    if (userId !== me && mine !== 'owner') return fail(c, 403, 'Only the owner can remove members');
    const theirs = await roleIn(id, userId);
    if (!theirs) return fail(c, 404, 'Not a member of this world');
    if (theirs === 'owner') return fail(c, 409, 'The owner can\'t leave; delete the world instead');
    await run(() => db.run('DELETE FROM members WHERE world_id = ? AND user_id = ?', [id, userId]));
    opts.onAccessChange?.(id, userId);
    return c.body(null, 204);
  });

  authed.post('/worlds/:id/invites', async (c) => {
    const id = c.req.param('id');
    if ((await roleIn(id, c.get('user').id)) !== 'owner') return fail(c, 403, 'Only the owner can invite');
    const b = await body(c);
    const role = b?.role as Role;
    const hours = b?.expiresInHours ?? 168;
    const uses = b?.uses === undefined ? 1 : b.uses;
    if (!INVITABLE.includes(role)) return fail(c, 400, 'role must be gm, player or viewer');
    if (!Number.isInteger(hours) || (hours as number) < 1 || (hours as number) > 720) return fail(c, 400, 'expiresInHours must be 1–720');
    if (uses !== null && (!Number.isInteger(uses) || (uses as number) < 1 || (uses as number) > 1000)) return fail(c, 400, 'uses must be 1–1000, or null for unlimited');
    const token = newToken();
    const invite = { id: randomUUID(), role, expires: now() + (hours as number) * 3_600_000, usesLeft: uses as number | null };
    await run(() =>
      db.run('INSERT INTO invites (id, token_hash, world_id, role, expires, uses_left, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)', [
        invite.id, tokenHash(token), id, role, invite.expires, invite.usesLeft, c.get('user').id,
      ]),
    );
    return c.json({ ...invite, token, url: `${opts.publicUrl.replace(/\/$/, '')}/invite/${token}` }, 201);
  });

  authed.get('/worlds/:id/invites', async (c) => {
    const id = c.req.param('id');
    if ((await roleIn(id, c.get('user').id)) !== 'owner') return fail(c, 403, 'Only the owner can see invites');
    return c.json(
      await run(() =>
        db.all('SELECT id, role, expires, uses_left AS usesLeft FROM invites WHERE world_id = ? AND expires > ? ORDER BY expires', [id, now()]),
      ),
    );
  });

  authed.delete('/worlds/:id/invites/:inviteId', async (c) => {
    const { id, inviteId } = c.req.param();
    if ((await roleIn(id, c.get('user').id)) !== 'owner') return fail(c, 403, 'Only the owner can revoke invites');
    await run(() => db.run('DELETE FROM invites WHERE id = ? AND world_id = ?', [inviteId, id]));
    return c.body(null, 204);
  });

  authed.post('/invites/accept', async (c) => {
    const b = await body(c);
    if (typeof b?.token !== 'string') return fail(c, 400, 'token is required');
    const token = b.token;
    const me = c.get('user').id;
    const result = await tx(async () => {
      const inv = await validInvite(token);
      if (!inv) return 'gone' as const;
      if (await one('SELECT role FROM members WHERE world_id = ? AND user_id = ?', [inv.world_id, me])) return 'member' as const;
      await db.run('INSERT INTO members (world_id, user_id, role) VALUES (?, ?, ?)', [inv.world_id, me, inv.role]);
      if (inv.uses_left !== null) await db.run('UPDATE invites SET uses_left = uses_left - 1 WHERE id = ?', [inv.id]);
      return { worldId: inv.world_id, role: inv.role };
    });
    if (result === 'gone') return fail(c, 410, 'This invite has expired or been used up');
    if (result === 'member') return fail(c, 409, 'You are already in this world');
    return c.json(result);
  });

  app.route('/api', authed);
  return app;
}
```

Set `apps/server/src/index.ts` to:

```ts
export * from './db.js';
export * from './auth.js';
export * from './app.js';
```

- [ ] **Step 4: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` 265, `@worldstack/storage` 89, `@worldstack/server` **23 passed**.

- [ ] **Step 5: Commit**

```bash
git add apps/server
git commit -m "feat(server): http api for accounts, worlds, members and invites"
```

---

## Done when

- `pnpm typecheck && pnpm test` is clean: core 265, storage 89, server 23.
- CI is green on the PR.
