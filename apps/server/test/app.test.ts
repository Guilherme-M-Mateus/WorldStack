import { describe, expect, it, vi } from 'vitest';
import { nodePlatform } from '@worldstack/storage/node';
import { ACCESS_TTL_MS, createApp, hashPassword, migrateServer } from '../src/index.js';

const WORLD = '01a27457-f324-753e-acab-59317b345dd6';
const PASSWORD = 'correct horse battery';

async function server() {
  const db = await nodePlatform.openDb(':memory:');
  await migrateServer(db);
  let clock = 1_800_000_000_000;
  const changes: [string, string | null][] = [];
  const revoked: string[] = [];
  const app = createApp({
    db, adminSetupToken: 'test-setup', publicUrl: 'https://ws.example/', now: () => clock, onAccessChange: (w, u) => { changes.push([w, u]); }, onSessionsRevoked: (u) => revoked.push(u),
  });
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
    req('POST', '/api/auth/register', { username, password: PASSWORD, setupToken: 'test-setup', ...extra });
  const tick = (ms: number) => {
    clock += ms;
  };
  return { db, req, register, tick, changes, revoked };
}

describe('accounts', () => {
  it('makes the first account admin and closes sign-up after it', async () => {
    const { register, req } = await server();
    expect((await register('stranger', { setupToken: undefined })).status).toBe(403);
    expect((await register('stranger', { setupToken: 'wrong' })).status).toBe(403);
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
      return { access: reg.json.accessToken as string, joined: reg.json.joined, id: reg.json.user.id as string };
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
    expect(inv.url).toBe(`https://ws.example/invite#${inv.token}`); // a fragment never reaches the server or its logs
    const mara = await join('mara', inv.token);
    expect(mara.joined).toEqual({ worldId: WORLD, role: 'player' });
    expect((await req('GET', '/api/worlds', undefined, mara.access)).json).toEqual([{ id: WORLD, name: 'Ashfall', role: 'player' }]);
    // single use by default
    expect((await req('POST', '/api/auth/register', { username: 'third', password: PASSWORD, invite: inv.token })).status).toBe(410);
  });

  it('honours expiry, use counts and revocation, and never lists tokens', async () => {
    const { req, gm, invite, join, tick } = await table();
    const unlimited = await invite({ role: 'viewer', uses: null, expiresInHours: 1 });
    await join('ana1', unlimited.token);
    const b = await join('ben1', unlimited.token);
    expect(b.joined).toEqual({ worldId: WORLD, role: 'viewer' });
    expect((await req('POST', '/api/invites/accept', { token: unlimited.token }, b.access)).status).toBe(409);
    const listed = (await req('GET', `/api/worlds/${WORLD}/invites`, undefined, gm)).json;
    expect(JSON.stringify(listed)).not.toContain(unlimited.token);
    const revoked = await invite({ role: 'player', uses: 5 });
    await req('DELETE', `/api/worlds/${WORLD}/invites/${revoked.id}`, undefined, gm);
    expect((await req('POST', '/api/invites/accept', { token: revoked.token }, b.access)).status).toBe(410);
    tick(2 * 3_600_000);
    const c = await req('POST', '/api/auth/register', { username: 'cid1', password: PASSWORD, invite: unlimited.token });
    expect(c.status).toBe(410); // expired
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

describe('member settings', () => {
  it('lets a member share their notes with GMs, shown in the member list, and validates input', async () => {
    const { register, req } = await server();
    const owner = (await register('gamemaster')).json.accessToken;
    await req('POST', '/api/worlds', { id: WORLD, name: 'Ashfall' }, owner);
    const invite = (await req('POST', `/api/worlds/${WORLD}/invites`, { role: 'player' }, owner)).json.token;
    const mara = (await register('mara', { invite })).json.accessToken;
    const shared = async () => (await req('GET', `/api/worlds/${WORLD}/members`, undefined, owner)).json.find((m: { username: string }) => m.username === 'mara').notesShared;
    expect(await shared()).toBe(false);
    expect((await req('PUT', `/api/worlds/${WORLD}/me`, { notesShared: true }, mara)).json).toEqual({ notesShared: true });
    expect(await shared()).toBe(true);
    expect((await req('PUT', `/api/worlds/${WORLD}/me`, { notesShared: 'yes' }, mara)).status).toBe(400);
    const stranger = (await req('PUT', '/api/admin/settings', { openSignup: true }, owner)) && (await register('stranger')).json.accessToken;
    expect((await req('PUT', `/api/worlds/${WORLD}/me`, { notesShared: true }, stranger)).status).toBe(404);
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

describe('review fixes', () => {
  async function owned() {
    const s = await server();
    const owner = (await s.register('owner')).json as { accessToken: string; user: { id: string } };
    expect((await s.req('POST', '/api/worlds', { id: WORLD, name: 'W' }, owner.accessToken)).status).toBe(201);
    const invite = async (body: Record<string, unknown>) => (await s.req('POST', `/api/worlds/${WORLD}/invites`, body, owner.accessToken)).json;
    return { ...s, owner: owner.accessToken, ownerId: owner.user.id, invite };
  }

  it('checks the role and writes in one transaction (invite vs world deletion never 500s)', async () => {
    const { req, owner } = await owned();
    const [inv, del] = await Promise.all([
      req('POST', `/api/worlds/${WORLD}/invites`, { role: 'player' }, owner),
      req('DELETE', `/api/worlds/${WORLD}`, undefined, owner),
    ]);
    expect(del.status).toBe(204);
    expect([201, 404]).toContain(inv.status);
  });

  it('reserves a login attempt before the slow password check (parallel guesses stay limited)', async () => {
    const { register, req } = await server();
    await register('victim');
    const res = await Promise.all(Array.from({ length: 40 }, () => req('POST', '/api/auth/login', { username: 'victim', password: 'wrong wrong wrong' })));
    expect(res.filter((r) => r.status !== 429).length).toBeLessThanOrEqual(10);
  }, 60_000);

  it('answers malformed usernames with the same 401 and never adds them to the limiter', async () => {
    const { register, req } = await server();
    await register('admin');
    for (let i = 0; i < 12; i++) {
      expect(await req('POST', '/api/auth/login', { username: 'x'.repeat(60_000), password: 'p' })).toEqual({ status: 401, json: { error: 'Wrong username or password' } });
    }
  }, 60_000);

  it('keeps a removed member from rejoining through the same invite, but not through a new one', async () => {
    const { req, register, invite, owner } = await owned();
    const { token } = await invite({ role: 'player', uses: null });
    const p = (await register('ppp', { invite: token })).json;
    expect((await req('DELETE', `/api/worlds/${WORLD}/members/${p.user.id}`, undefined, owner)).status).toBe(204);
    expect(await req('POST', '/api/invites/accept', { token }, p.accessToken)).toEqual({
      status: 403, json: { error: 'You were removed from this world; ask the owner for a new invite' },
    });
    const fresh = await invite({ role: 'viewer' });
    expect((await req('POST', '/api/invites/accept', { token: fresh.token }, p.accessToken)).json).toEqual({ worldId: WORLD, role: 'viewer' });
  });

  it('accepts only real UUIDs as world ids and tags a taken id for re-keying', async () => {
    const { req, owner } = await owned();
    expect((await req('POST', '/api/worlds', { id: '-'.repeat(36), name: 'X' }, owner)).status).toBe(400);
    expect((await req('POST', '/api/worlds', { id: WORLD.toUpperCase(), name: 'X' }, owner)).status).toBe(400);
    expect(await req('POST', '/api/worlds', { id: WORLD, name: 'X' }, owner)).toEqual({
      status: 409, json: { error: 'This world is already on this server', code: 'world_id_taken' },
    });
  });

  it('never hashes a password when sign-up is closed', async () => {
    const db = await nodePlatform.openDb(':memory:');
    await migrateServer(db);
    let hashes = 0;
    const app = createApp({ db, adminSetupToken: 'test-setup', publicUrl: 'https://ws.example', hashPassword: (p) => (hashes++, hashPassword(p)) });
    const reg = (username: string) =>
      app.request('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ setupToken: 'test-setup', username, password: PASSWORD }) });
    expect((await reg('admin')).status).toBe(201);
    expect((await reg('stranger')).status).toBe(403);
    expect(hashes).toBe(1);
  });

  it('never hashes a password for a taken username', async () => {
    const db = await nodePlatform.openDb(':memory:');
    await migrateServer(db);
    let hashes = 0;
    const app = createApp({ db, adminSetupToken: 'test-setup', publicUrl: 'https://ws.example', hashPassword: (p) => (hashes++, hashPassword(p)) });
    const reg = (username: string) =>
      app.request('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ setupToken: 'test-setup', username, password: PASSWORD }) });
    const admin = await (await reg('admin')).json();
    await app.request('/api/admin/settings', { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.accessToken}` }, body: '{"openSignup":true}' });
    expect((await reg('ADMIN')).status).toBe(409);
    expect(hashes).toBe(1);
  });

  it('treats a reused refresh token as stolen and ends every session of the user', async () => {
    const { register, req, tick } = await server();
    const { refreshToken: stolen } = (await register('victim')).json;
    const other = (await req('POST', '/api/auth/login', { username: 'victim', password: PASSWORD })).json;
    const rotated = (await req('POST', '/api/auth/refresh', { refreshToken: stolen })).json;
    tick(31_000); // past the grace window
    expect((await req('POST', '/api/auth/refresh', { refreshToken: stolen })).status).toBe(401);
    expect((await req('POST', '/api/auth/refresh', { refreshToken: rotated.refreshToken })).status).toBe(401);
    expect((await req('GET', '/api/me', undefined, rotated.accessToken)).status).toBe(401);
    expect((await req('GET', '/api/me', undefined, other.accessToken)).status).toBe(401);
  });

  it('lets a just-rotated refresh token fail quietly for 30 s (two windows refreshing at once)', async () => {
    const { register, req, tick } = await server();
    const { refreshToken } = (await register('twotabs')).json;
    const rotated = (await req('POST', '/api/auth/refresh', { refreshToken })).json;
    tick(29_000);
    expect((await req('POST', '/api/auth/refresh', { refreshToken })).status).toBe(401);
    expect((await req('GET', '/api/me', undefined, rotated.accessToken)).status).toBe(200);
    expect((await req('POST', '/api/auth/refresh', { refreshToken: rotated.refreshToken })).status).toBe(200);
  });

  it('bounds used and access rows per user across long refresh chains', async () => {
    const { db, register, req, tick } = await server();
    let { refreshToken, accessToken } = (await register('chain')).json;
    let previous = '';
    for (let i = 0; i < 300; i++) {
      previous = refreshToken;
      ({ refreshToken, accessToken } = (await req('POST', '/api/auth/refresh', { refreshToken })).json);
    }
    const kinds = Object.fromEntries((await db.all<{ kind: string; n: number }>('SELECT kind, count(*) AS n FROM sessions GROUP BY kind')).map((r) => [r.kind, r.n]));
    expect(kinds).toEqual({ access: 20, refresh: 1, used: 50 });
    expect((await req('GET', '/api/me', undefined, accessToken)).status).toBe(200);
    tick(31_000);
    expect((await req('POST', '/api/auth/refresh', { refreshToken: previous })).status).toBe(401); // reuse detected
    expect((await req('POST', '/api/auth/refresh', { refreshToken })).status).toBe(401); // so the newest is revoked too
  });

  it('ends a refresh chain 90 days after the sign-in that started it', async () => {
    const { register, req, tick } = await server();
    let { refreshToken } = (await register('longlived')).json;
    for (let i = 0; i < 3; i++) {
      tick(29 * 86_400_000);
      const r = await req('POST', '/api/auth/refresh', { refreshToken });
      expect(r.status).toBe(200);
      refreshToken = r.json.refreshToken;
    }
    tick(4 * 86_400_000); // 91 days in
    expect((await req('POST', '/api/auth/refresh', { refreshToken })).status).toBe(401);
    expect((await req('POST', '/api/auth/login', { username: 'longlived', password: PASSWORD })).status).toBe(200);
  });

  it('reports revoked sessions (reuse after the grace window, and logout) through onSessionsRevoked', async () => {
    const { register, req, tick, revoked } = await server();
    const { user, refreshToken } = (await register('watched')).json;
    const rotated = (await req('POST', '/api/auth/refresh', { refreshToken })).json;
    await req('POST', '/api/auth/refresh', { refreshToken }); // within the grace window: no revocation
    expect(revoked).toEqual([]);
    tick(31_000);
    await req('POST', '/api/auth/refresh', { refreshToken });
    expect(revoked).toEqual([user.id]);
    const again = (await req('POST', '/api/auth/login', { username: 'watched', password: PASSWORD })).json;
    expect((await req('POST', '/api/auth/logout', undefined, again.accessToken)).status).toBe(204);
    expect(revoked).toEqual([user.id, user.id]);
    expect(rotated.user.id).toBe(user.id);
  });

  it('keeps the response when onSessionsRevoked throws', async () => {
    const db = await nodePlatform.openDb(':memory:');
    await migrateServer(db);
    const app = createApp({ db, adminSetupToken: 'test-setup', publicUrl: 'https://ws.example', onSessionsRevoked: () => { throw new Error('hook broke'); } });
    const reg = await app.request('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '1' }, body: JSON.stringify({ setupToken: 'test-setup', username: 'abcd', password: PASSWORD }) });
    const { accessToken } = await reg.json();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await app.request('/api/auth/logout', { method: 'POST', headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(204);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it('keeps at most 20 refresh tokens per user, dropping the oldest', async () => {
    const { register, req } = await server();
    const oldest = (await register('busy')).json.refreshToken;
    let newest = '';
    for (let i = 0; i < 20; i++) newest = (await req('POST', '/api/auth/login', { username: 'busy', password: PASSWORD })).json.refreshToken;
    expect((await req('POST', '/api/auth/refresh', { refreshToken: oldest })).status).toBe(401);
    expect((await req('POST', '/api/auth/refresh', { refreshToken: newest })).status).toBe(200);
  }, 60_000);

  it('refuses POST and PUT bodies that are not JSON, but lets bodyless POSTs through', async () => {
    const { app } = await (async () => {
      const db = await nodePlatform.openDb(':memory:');
      await migrateServer(db);
      return { app: createApp({ db, adminSetupToken: 'test-setup', publicUrl: 'https://ws.example' }) };
    })();
    const json = JSON.stringify({ setupToken: 'test-setup', username: 'abcd', password: PASSWORD });
    const send = (method: string, headers: Record<string, string>) => app.request('/api/auth/register', { method, headers, body: json });
    const sized = { 'content-length': String(json.length) };
    const res = await send('POST', { ...sized, 'content-type': 'text/plain' });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'Send JSON (Content-Type: application/json)' });
    expect((await send('POST', sized)).status).toBe(415);
    expect((await send('POST', { 'transfer-encoding': 'chunked' })).status).toBe(415);
    expect((await send('PUT', { ...sized, 'content-type': 'application/x-www-form-urlencoded' })).status).toBe(415);
    const ok = await send('POST', { ...sized, 'content-type': 'application/json; charset=utf-8' });
    expect(ok.status).toBe(201);
    const { accessToken } = await ok.json();
    const logout = await app.request('/api/auth/logout', { method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-length': '0' } });
    expect(logout.status).toBe(204);
    expect((await app.request('/api/auth/logout', { method: 'POST', headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(401); // got past 415
  });

  it('strips control and bidi-override characters from world names', async () => {
    const { req, owner } = await owned();
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    expect((await req('POST', '/api/worlds', { id, name: '\u202Eevil\u0000 \u2066map\u2069' }, owner)).json).toEqual({ id, name: 'evil map', role: 'owner' });
    expect((await req('POST', '/api/worlds', { id: id.replace('a', 'b'), name: '\u202A\u0007\u2068 ' }, owner)).status).toBe(400);
    const id2 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    expect((await req('POST', '/api/worlds', { id: id2, name: 'Ash\u200Ffall\u061C\u200B' }, owner)).json.name).toBe('Ashfall'); // RLM, ALM, ZWSP
    expect((await req('POST', '/api/worlds', { id: id2.replace('c', 'd'), name: '\u200F\u200B' }, owner)).status).toBe(400);
    // the zero-width joiner holds combined emoji together, so it stays
    expect((await req('POST', '/api/worlds', { id: id2.replace('c', 'e'), name: 'House \u{1F468}\u200D\u{1F469}\u200D\u{1F467}' }, owner)).json.name).toBe('House \u{1F468}\u200D\u{1F469}\u200D\u{1F467}');
  });

  it('keeps a committed change when onAccessChange throws', async () => {
    const db = await nodePlatform.openDb(':memory:');
    await migrateServer(db);
    const app = createApp({ db, adminSetupToken: 'test-setup', publicUrl: 'https://ws.example', onAccessChange: () => { throw new Error('hook broke'); } });
    const call = async (method: string, path: string, body?: unknown, token?: string) =>
      app.request(path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const owner = await (await call('POST', '/api/auth/register', { setupToken: 'test-setup', username: 'owner', password: PASSWORD })).json();
    await call('POST', '/api/worlds', { id: WORLD, name: 'W' }, owner.accessToken);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await call('DELETE', `/api/worlds/${WORLD}`, undefined, owner.accessToken)).status).toBe(204);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
    expect(await db.all('SELECT * FROM worlds')).toEqual([]);
  });

  it('consumes the invite at sign-up: a 1-use invite admits exactly one account', async () => {
    const { req, register, invite } = await owned();
    const { token } = await invite({ role: 'viewer', uses: 1 });
    const first = await register('first', { invite: token });
    expect(first.status).toBe(201);
    expect(first.json.joined).toEqual({ worldId: WORLD, role: 'viewer' });
    expect((await req('GET', '/api/worlds', undefined, first.json.accessToken)).json).toEqual([{ id: WORLD, name: 'W', role: 'viewer' }]);
    expect((await register('second', { invite: token })).status).toBe(410);
  });

  it('answers a dead invite at sign-up with 410 and no account, even when sign-up is open', async () => {
    const { db, req, register, invite, owner } = await owned();
    await req('PUT', '/api/admin/settings', { openSignup: true }, owner);
    const { token } = await invite({ role: 'player' });
    await register('used', { invite: token });
    expect(await register('late', { invite: token })).toEqual({ status: 410, json: { error: 'This invite has expired or been used up' } });
    expect(await register('forged', { invite: 'nonsense' })).toEqual({ status: 410, json: { error: 'This invite has expired or been used up' } });
    expect((await db.all<{ username: string }>('SELECT username FROM users ORDER BY username')).map((u) => u.username)).toEqual(['owner', 'used']);
  });

  it('joins via the invite even when sign-up is open', async () => {
    const { req, register, invite, owner } = await owned();
    await req('PUT', '/api/admin/settings', { openSignup: true }, owner);
    const { token } = await invite({ role: 'gm' });
    expect((await register('newbie', { invite: token })).json.joined).toEqual({ worldId: WORLD, role: 'gm' });
    expect((await register('plain')).json.joined).toBeUndefined();
  });

  it('hides worlds from non-members with 404 everywhere', async () => {
    const { req, register, owner } = await owned();
    await req('PUT', '/api/admin/settings', { openSignup: true }, owner);
    const other = (await register('outsider')).json.accessToken;
    for (const [m, p, b] of [
      ['DELETE', `/api/worlds/${WORLD}`],
      ['POST', `/api/worlds/${WORLD}/invites`, { role: 'player' }],
      ['GET', `/api/worlds/${WORLD}/invites`],
      ['PUT', `/api/worlds/${WORLD}/members/x`, { role: 'gm' }],
    ] as [string, string, unknown?][]) {
      expect((await req(m, p, b, other)).json).toEqual({ error: 'No such world' });
    }
  });
});
