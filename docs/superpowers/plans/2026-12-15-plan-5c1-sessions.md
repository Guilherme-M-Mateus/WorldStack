# Desktop sync sessions implementation plan

**Goal** — Implement [Plan 5c.1](../specs/2026-12-15-sync-client-sessions-design.md) on top of a0dbdc8.

**Architecture** — One Session per window and server, with an exclusive keychain slot supplied by the host. Native fetch, AbortController and TypeScript suffice. The server harness exercises the production API over loopback. The desktop host must await close before reassigning a slot.

## Task 1 — Session and recovery

- [ ] Create the package files and unit tests below. Apply the lockfile patch with `git apply`. Run `pnpm install --frozen-lockfile`.
- [ ] Run `pnpm --filter @worldstack/sync-client test` before adding the implementation. Expect a missing module.
- [ ] Add src/index.ts and run the package typecheck and tests. Expect 14 tests passing.
- [ ] Commit the package and lockfile as `feat(sync-client): isolate window sessions and persist refresh markers`.

### Create `packages/sync-client/package.json`

```json
{
  "name": "@worldstack/sync-client",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc -p ."
  },
  "devDependencies": {
    "typescript": "^7.0.2",
    "vitest": "^5.1.2"
  }
}
```

### Create `packages/sync-client/tsconfig.json`

```json
{"extends":"../../tsconfig.base.json","compilerOptions":{"types":[]},"include":["src"]}
```

### Modify `pnpm-lock.yaml`

```diff
diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml
index 28a4a16..7d8d8f6 100644
--- a/pnpm-lock.yaml
+++ b/pnpm-lock.yaml
@@ -272,6 +272,15 @@ importers:
         specifier: ^5.1.2
         version: 5.1.2(@types/node@26.6.12)(vite@8.4.2(@types/node@26.6.12))

+  packages/sync-client:
+    devDependencies:
+      typescript:
+        specifier: ^7.0.2
+        version: 7.0.2
+      vitest:
+        specifier: ^5.1.2
+        version: 5.1.2(@types/node@26.6.12)(vite@8.4.2(@types/node@26.6.12))
+
 packages:

   '@hocuspocus/common@4.10.0':
```

### Create `packages/sync-client/test/session.test.ts`

```ts
import { expect, it, vi } from 'vitest';
import { Session, type Entry } from '../src/index.js';

const user = { id: crypto.randomUUID(), username: 'alice', isAdmin: false };
const pair = (letter: string) => ({
  user, accessToken: letter.repeat(43), refreshToken: letter.toUpperCase().repeat(43), accessExpires: Date.now() + 60000,
});
const old = pair('a'), fresh = pair('b');
const credentials = { username: 'alice', password: 'a password' };

function fixture(expired = true) {
  let saved: Entry = { userId: user.id, ...old, accessExpires: expired ? 1 : old.accessExpires };
  const slot = {
    read: async () => saved,
    write: vi.fn(async (_key: string, value: Entry) => { saved = value; }),
  };
  const rotate = vi.fn(async () => Response.json(fresh));
  const probe = vi.fn(async () => Response.json({ openSignup: false }));
  const api = vi.fn(async (_token: string) => new Response());
  const send = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe('error');
    if (url.endsWith('/server')) return probe();
    if (url.endsWith('/auth/refresh')) {
      expect(saved).toEqual({ userId: user.id });
      return rotate();
    }
    if (url.endsWith('/auth/login')) return Response.json(fresh);
    return api(new Headers(init.headers).get('authorization')!);
  });
  const open = () => Session.open('https://example.org', 'window-1', slot, send);
  return { open, slot, rotate, probe, api, send, saved: () => saved };
}

it('shares a refresh across HTTP and provider callers and persists before returning', async () => {
  const f = fixture(), s = await f.open();
  const [a, b] = await Promise.all([s.token(), s.token(), s.request('/api/me')]);
  expect(a).toBe(fresh.accessToken);
  expect(b).toBe(a);
  expect(f.api).toHaveBeenCalledWith('Bearer ' + a);
  expect(f.rotate).toHaveBeenCalledTimes(1);
  expect(f.saved()).toMatchObject({ refreshToken: fresh.refreshToken });
  expect(f.slot.write.mock.calls[0]![0]).toContain('https://example.org');
});

it('leaves the keychain intact offline and retries on recovery', async () => {
  const f = fixture(), s = await f.open();
  f.probe.mockRejectedValueOnce(Error(old.refreshToken));
  await expect(s.token()).rejects.toThrow(/^offline$/);
  expect(s.status).toBe('offline');
  expect(f.slot.write).not.toHaveBeenCalled();
  expect(await s.token()).toBe(fresh.accessToken);
  expect(s.status).toBe('signed-in');
});

it('does not send if the marker cannot be saved', async () => {
  const f = fixture(), s = await f.open();
  f.slot.write.mockRejectedValueOnce(Error(old.refreshToken));
  await expect(s.token()).rejects.toThrow(/^keychain$/);
  expect(f.rotate).not.toHaveBeenCalled();
  expect(f.saved()).toMatchObject({ refreshToken: old.refreshToken });
});

it.each(['lost', 'wrong account', 'malformed', 'replacement write'])('requires login after %s', async mode => {
  const f = fixture(), s = await f.open();
  f.rotate.mockImplementationOnce(async () => {
    if (mode === 'lost') throw Error(old.refreshToken);
    if (mode === 'replacement write') f.slot.write.mockRejectedValueOnce(Error(old.refreshToken));
    if (mode === 'wrong account') return Response.json({ ...fresh, user: { ...user, id: crypto.randomUUID() } });
    return Response.json(mode === 'malformed' ? {} : fresh);
  });
  await expect(s.token()).rejects.toThrow(/^sign-in-required$/);
  expect(s.status).toBe('sign-in-required');
  await s.close();
  const resumed = await f.open();
  await expect(resumed.token()).rejects.toThrow('sign-in-required');
  expect(f.rotate).toHaveBeenCalledTimes(1);
  await resumed.login(credentials);
  expect(await resumed.token()).toBe(fresh.accessToken);
});

it('reuses the replacement on a delayed 401 and never retries twice', async () => {
  const f = fixture(false), s = await f.open();
  const late = Promise.withResolvers<Response>();
  f.api.mockImplementationOnce(() => late.promise).mockImplementation(async () => new Response(null, { status: 401 }));
  const pending = s.request('/api/me');
  await vi.waitFor(() => expect(f.api).toHaveBeenCalledOnce());
  expect((await s.request('/api/me')).status).toBe(401);
  late.resolve(new Response(null, { status: 401 }));
  expect((await pending).status).toBe(401);
  expect(f.api).toHaveBeenCalledTimes(4);
  expect(f.rotate).toHaveBeenCalledOnce();
});

it('rejects foreign URLs and passes through 403 without rotating', async () => {
  const f = fixture(false), s = await f.open();
  await expect(s.request('//other.example/api/me')).rejects.toThrow();
  expect(f.send).not.toHaveBeenCalled();
  f.api.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect((await s.request('/api/me')).status).toBe(403);
  expect(f.rotate).not.toHaveBeenCalled();
});

it('ignores a late refresh after close and re-login', async () => {
  const f = fixture(), s = await f.open();
  const late = Promise.withResolvers<Response>();
  f.rotate.mockReturnValueOnce(late.promise);
  const pending = s.token();
  await vi.waitFor(() => expect(f.rotate).toHaveBeenCalledOnce());
  await s.close();
  const next = await f.open();
  await next.login(credentials);
  late.resolve(Response.json(pair('c')));
  await expect(pending).rejects.toThrow();
  expect(f.saved()).toMatchObject({ refreshToken: fresh.refreshToken });
});

it('stops before dispatch when closed during the marker write', async () => {
  const f = fixture(), s = await f.open();
  const gate = Promise.withResolvers<void>();
  const write = f.slot.write.getMockImplementation()!;
  f.slot.write.mockImplementationOnce(async (key, value) => {
    await gate.promise;
    await write(key, value);
  });
  const result = expect(s.token()).rejects.toThrow();
  await vi.waitFor(() => expect(f.slot.write).toHaveBeenCalledOnce());
  const closing = s.close();
  gate.resolve();
  await Promise.all([closing, result]);
  expect(f.rotate).not.toHaveBeenCalled();
  expect((await f.open()).status).toBe('sign-in-required');
});

it('blocks concurrent rotation during logout and requires server confirmation', async () => {
  const f = fixture(false), s = await f.open();
  f.api.mockResolvedValueOnce(new Response(null, { status: 503 }));
  const logout = s.signOutEverywhere();
  await expect(s.token()).rejects.toThrow('session in use');
  await expect(logout).rejects.toThrow('HTTP 503');
  expect(s.status).toBe('signed-in');
  expect(f.slot.write).not.toHaveBeenCalled();
});

it('sets redirect policy on authenticated requests and rejects non-local cleartext servers', async () => {
  const f = fixture(false), s = await f.open();
  await s.request('/api/me');
  expect(f.send.mock.calls[0]![1].redirect).toBe('error');
  await expect(Session.open('http://example.org', 'window', f.slot)).rejects.toThrow('invalid server');
});

it('resumes saved tokens without contacting the server', async () => {
  const f = fixture(false), s = await f.open();
  await s.close();
  expect(await (await f.open()).token()).toBe(old.accessToken);
  expect(f.send).not.toHaveBeenCalled();
});
```

### Create `packages/sync-client/src/index.ts`

```ts
interface Tokens {
  accessToken: string;
  refreshToken: string;
  accessExpires: number;
}
export type Entry = { userId: string } & (Tokens | { accessToken?: never });
export interface Keychain {
  read(key: string): Promise<Entry | undefined>;
  /** Atomically replace one entry. The desktop grants each slot to one window at a time. */
  write(key: string, value: Entry): Promise<void>;
}
interface Credentials { username: string; password: string }
interface Joined { worldId: string; role: 'gm' | 'player' | 'viewer' }
type Send = (url: string, init: RequestInit) => Promise<Response>;

const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
function valid(t: Partial<Tokens>): t is Tokens {
  return typeof t.accessToken === 'string' && tokenPattern.test(t.accessToken)
    && typeof t.refreshToken === 'string' && tokenPattern.test(t.refreshToken)
    && t.refreshToken !== t.accessToken && Number.isSafeInteger(t.accessExpires);
}

async function parse(response: Response, expected?: string) {
  if (!response.ok) throw Error('HTTP ' + response.status);
  const data = await response.json().catch(() => null);
  const userId = data?.user?.id;
  const joined: Joined | undefined = data?.joined;
  if (typeof userId !== 'string' || !userId || (expected && expected !== userId) || !valid(data))
    throw Error('invalid session');
  if (joined !== undefined && (typeof joined?.worldId !== 'string' || !joined.worldId
    || !['gm', 'player', 'viewer'].includes(joined.role))) throw Error('invalid invite');
  const { accessToken, refreshToken, accessExpires } = data;
  return { entry: { userId, accessToken, refreshToken, accessExpires }, joined };
}

export class Session {
  #stop = new AbortController();
  #pending: Promise<string> | undefined;
  #writing?: Promise<void>;
  #offline = false;
  #busy = false;
  #entry: Entry | undefined;

  private constructor(private origin: string, private key: string, private store: Keychain, private send: Send) {}

  static async open(server: string, slot: string, store: Keychain, send: Send = fetch) {
    const url = new URL(server);
    if (!slot || url.username || url.password || url.href !== url.origin + '/'
      || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))))
      throw Error('invalid server or slot');
    const key = url.origin + '/' + slot;
    const session = new Session(url.origin, key, store, send);
    let entry;
    try { entry = await store.read(key); } catch { throw Error('keychain'); }
    if (entry && (!entry.userId || typeof entry.userId !== 'string' || ('accessToken' in entry && !valid(entry))))
      throw Error('keychain');
    session.#entry = entry;
    return session;
  }

  get status() {
    if (this.#stop.signal.aborted) return 'closed';
    if (this.#offline) return 'offline';
    return this.#entry?.accessToken ? 'signed-in' : 'sign-in-required';
  }

  get userId() { return this.#entry?.userId; }

  async close() {
    this.#stop.abort();
    // The operation that started the write reports its error. Close only waits for slot release.
    await this.#writing?.catch(() => {});
  }

  async #save(entry: Entry) {
    this.#stop.signal.throwIfAborted();
    try {
      this.#writing = this.store.write(this.key, entry);
      await this.#writing;
    } catch { throw Error('keychain'); }
    this.#stop.signal.throwIfAborted();
    this.#entry = entry;
  }

  async #http(path: string, init: RequestInit = {}) {
    this.#stop.signal.throwIfAborted();
    const url = new URL(path, this.origin);
    try {
      const response = await this.send(url.href, {
        ...init, credentials: 'omit', redirect: 'error', cache: 'no-store',
        signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(15000)]),
      });
      this.#stop.signal.throwIfAborted();
      this.#offline = false;
      return response;
    } catch {
      this.#stop.signal.throwIfAborted();
      this.#offline = true;
      throw Error('offline');
    }
  }

  #post(action: string, body: object) {
    return this.#http('/api/auth/' + action, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
  }

  login(credentials: Credentials) { return this.#signIn('login', credentials); }
  register(credentials: Credentials & { invite?: string }) { return this.#signIn('register', credentials); }

  async #signIn(action: string, credentials: Credentials) {
    if (this.#busy || this.#pending || this.#entry?.accessToken || (action === 'register' && this.userId))
      throw Error('session in use');
    this.#busy = true;
    try {
      const { entry, joined } = await parse(await this.#post(action, credentials), this.userId);
      await this.#save(entry);
      return joined;
    } finally { this.#busy = false; }
  }

  async token(): Promise<string> {
    if (this.#busy) throw Error('session in use');
    return this.#token();
  }

  async #token(rejected?: string): Promise<string> {
    this.#stop.signal.throwIfAborted();
    if (this.#pending) return this.#pending;
    const current = this.#entry;
    if (!current?.accessToken) throw Error('sign-in-required');
    if (current.accessToken !== rejected && current.accessExpires > Date.now()) return current.accessToken;
    this.#pending = this.#rotate(current).finally(() => { this.#pending = undefined; });
    return this.#pending;
  }

  async #rotate(current: Tokens & { userId: string }) {
    const probe = await this.#http('/api/server');
    if (!probe.ok || typeof (await probe.json().catch(() => null))?.openSignup !== 'boolean') {
      this.#offline = true;
      throw Error('offline');
    }
    // A replay after the server's grace period revokes every window.
    await this.#save({ userId: current.userId });
    try {
      const response = await this.#post('refresh', { refreshToken: current.refreshToken });
      const { entry } = await parse(response, current.userId);
      if (entry.refreshToken === current.refreshToken) throw Error('invalid rotation');
      await this.#save(entry);
      return entry.accessToken;
    } catch {
      this.#offline = false;
      throw Error('sign-in-required');
    }
  }

  async request(path: string, init: { method?: string; body?: string; headers?: HeadersInit } = {}) {
    if (this.#busy) throw Error('session in use');
    const url = new URL(path, this.origin);
    if (url.origin !== this.origin || !url.pathname.startsWith('/api/') || url.pathname.startsWith('/api/auth/'))
      throw Error('invalid API path');
    return this.#request(url.href, init);
  }

  async #request(path: string, init: RequestInit) {
    const attempt = (token: string) => {
      const headers = new Headers(init.headers);
      headers.set('authorization', 'Bearer ' + token);
      return this.#http(path, { ...init, headers });
    };
    const token = await this.#token();
    const response = await attempt(token);
    if (response.status !== 401) return response;
    if (this.#busy && path !== '/api/auth/logout') return response;
    void response.body?.cancel().catch(() => {});
    return attempt(await this.#token(token));
  }

  async signOutEverywhere() {
    if (this.#busy) throw Error('session in use');
    this.#busy = true;
    try {
      const response = await this.#request('/api/auth/logout', { method: 'POST' });
      if (response.status !== 204) throw Error('HTTP ' + response.status);
      const marker = { userId: this.userId! };
      this.#entry = marker;
      await this.#save(marker);
    } finally { this.#busy = false; }
  }
}
```

## Task 2 — Server compatibility

- [ ] Add the integration test. Run `pnpm --filter @worldstack/sync-client test` with localhost sockets available. Expect 15 tests.
- [ ] Run `pnpm typecheck && pnpm test` from the root. Expect 307 core, 89 storage, 104 server and 15 session tests.
- [ ] Commit as `test(sync-client): verify session isolation and global logout over HTTP`.

### Create `packages/sync-client/test/server.test.ts`

```ts
import { expect, it } from 'vitest';
import { PASSWORD, startServer } from '../../../apps/server/test/sync-harness.js';
import { ACCESS_TTL_MS } from '../../../apps/server/src/auth.js';
import { Session, type Entry } from '../src/index.js';

it('isolates two windows through lost rotation, restart, invitation and global logout', async () => {
  let now = Date.now();
  const server = await startServer({ now: () => now });
  try {
    const origin = new URL(server.syncUrl.replace('ws:', 'http:')).origin;
    const entries = new Map<string, Entry>();
    const store = {
      read: async (key: string) => entries.get(key),
      write: async (key: string, value: Entry) => { entries.set(key, value); },
    };
    const credentials = { username: 'owner', password: PASSWORD };
    let rotations = 0;
    const open = () => Session.open(origin, 'first', store, async (url, init) => {
      const response = await fetch(url, init);
      if (url.endsWith('/refresh')) {
        expect(response.status).toBe(200);
        rotations++;
        throw Error('lost response');
      }
      return response;
    });
    const first = await open(), second = await Session.open(origin, 'second', store);
    await first.register(credentials);
    await second.login(credentials);
    expect(entries.size).toBe(2);
    expect(await first.token()).not.toBe(await second.token());
    now += ACCESS_TTL_MS + 1;
    await expect(first.request('/api/me')).rejects.toThrow('sign-in-required');
    await first.close();
    expect((await second.request('/api/me')).status).toBe(200);
    now += 31000;
    const resumed = await open();
    await expect(resumed.token()).rejects.toThrow('sign-in-required');
    expect(rotations).toBe(1);
    expect((await second.request('/api/me')).status).toBe(200);

    const worldId = '01a27457-f324-753e-acab-59317b345dd6';
    const post = (path: string, data: object) => second.request(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    expect((await post('/api/worlds', { id: worldId, name: 'Ashfall' })).status).toBe(201);
    const { token } = await (await post('/api/worlds/' + worldId + '/invites', { role: 'player' })).json();
    const guest = await Session.open(origin, 'guest', store);
    const player = { username: 'player', password: PASSWORD };
    expect(await guest.register({ ...player, invite: token })).toEqual({ worldId, role: 'player' });
    await expect(resumed.login(player)).rejects.toThrow('invalid session');
    await resumed.login(credentials);
    await resumed.signOutEverywhere();
    expect(resumed.status).toBe('sign-in-required');
    await expect(second.request('/api/me')).rejects.toThrow('sign-in-required');
    expect((await guest.request('/api/me')).status).toBe(200);
  } finally { await server.stop(); }
});
```

## Done when

All 515 tests pass and the implementation matches the prototype. Review before merging. The keychain adapter is a host contract. This slice uses an in-memory test double and leaves native storage, document sync, world transfer and assets to subsequent work. Cleartext HTTP is limited to loopback during development.
