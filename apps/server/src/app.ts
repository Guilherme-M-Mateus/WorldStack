import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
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
  extraDocs?: (world: string, user: string, role: Role) => Promise<string[]>;
  publicImage?: (world: string, entity: string, hash: string) => Promise<boolean>;
  /** The server database (one connection; run migrateServer first). */
  db: Db;
  /** Base URL people open, used to build invite links. */
  publicUrl: string;
  adminSetupToken: string;
  now?: () => number;
  /**
   * Called after a member's role changes or they lose access, so live connections can be closed (plan 5b); with
   * userId null the world was deleted, and the API waits for the hook (its documents are deleted).
   */
  onAccessChange?: (worldId: string, userId: string | null) => void | Promise<void>;
  /** Called after every session of a user ends (logout, or a stolen refresh token), so live connections can be closed (plan 5b). */
  onSessionsRevoked?: (userId: string) => void;
  /** Defaults to argon2id (auth.ts); tests can count calls. */
  hashPassword?: (password: string) => Promise<string>;
  /** The queue every server-database step runs on; share it with the sync server so their steps never interleave. */
  queue?: Queue;
  /** Called after a member turns "GM can read my notes" on or off, so GMs reading them can be disconnected (plan 5b). */
  onNotesShareChange?: (worldId: string, userId: string) => void;
}

/** The signed-in user an access token belongs to, if it is valid now. Run it on the server queue. */
export function lookupAccessToken(db: Db, token: string, now: number): Promise<User | undefined> {
  return lookupAccessTokenHash(db, tokenHash(token), now);
}

/** Same, by the token's hash (what the sync server keeps to re-check open connections). */
export async function lookupAccessTokenHash(db: Db, hash: string, now: number): Promise<User | undefined> {
  const [row] = await db.all<{ id: string; username: string; is_admin: number }>(
    "SELECT u.id, u.username, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.kind = 'access' AND s.expires > ?",
    [hash, now],
  );
  return row && { id: row.id, username: row.username, isAdmin: row.is_admin === 1 };
}

const USERNAME = /^[a-z0-9_.-]{3,32}$/i;
const WORLD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MIN_PASSWORD = 10;
const MAX_PASSWORD = 1024;
/** Live sign-ins (refresh), rotated tokens kept for reuse detection (used), and access tokens, per user. */
const KEEP_PER_USER = [['refresh', 20], ['used', 50], ['access', 20]] as const;
const REUSE_GRACE_MS = 30_000;
const SESSION_MAX_MS = 90 * 86_400_000;

type Env = { Variables: { user: User } };
const fail = (c: Context, status: 400 | 401 | 403 | 404 | 409 | 410 | 415 | 429, error: string) => c.json({ error }, status);

/** Ends the request with `{ error }`; safe inside tx() (the transaction rolls back). */
const stop = (status: 400 | 403 | 404 | 409 | 410, error: string): never => {
  throw new HTTPException(status, { res: Response.json({ error }, { status }) });
};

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
  const queue = opts.queue ?? new Queue();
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
  const setupHash = opts.adminSetupToken && Buffer.from(tokenHash(opts.adminSetupToken), 'hex');
  const hash = opts.hashPassword ?? hashPassword;
  /** Hooks run after the change is committed: a failing hook is logged, never turned into a 500. */
  const safely = async (hook: () => void | Promise<void>) => {
    try {
      await hook();
    } catch (e) {
      console.error(e);
    }
  };
  const accessChanged = (worldId: string, userId: string | null) => safely(() => opts.onAccessChange?.(worldId, userId));
  const sessionsRevoked = (userId: string) => safely(() => opts.onSessionsRevoked?.(userId));
  const notesShareChanged = (worldId: string, userId: string) => safely(() => opts.onNotesShareChange?.(worldId, userId));

  /** `started`: when the sign-in this session continues happened (a refresh carries it forward). */
  async function issue(userId: string, started = now()) {
    const accessToken = newToken();
    const refreshToken = newToken();
    const t = now();
    await db.run('DELETE FROM sessions WHERE expires <= ?', [t]);
    const add = 'INSERT INTO sessions (token_hash, user_id, kind, expires, started) VALUES (?, ?, ?, ?, ?)';
    await db.run(add, [tokenHash(accessToken), userId, 'access', t + ACCESS_TTL_MS, started]);
    await db.run(add, [tokenHash(refreshToken), userId, 'refresh', t + REFRESH_TTL_MS, started]);
    // keep each user's rows bounded: drop the oldest of each kind (rowid breaks ties within one millisecond)
    for (const [kind, keep] of KEEP_PER_USER) {
      await db.run(
        'DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE user_id = ? AND kind = ? ORDER BY expires DESC, rowid DESC LIMIT -1 OFFSET ?)',
        [userId, kind, keep],
      );
    }
    return { accessToken, refreshToken, accessExpires: t + ACCESS_TTL_MS };
  }

  const userOf = (r: { id: string; username: string; is_admin: number }): User => ({ id: r.id, username: r.username, isAdmin: r.is_admin === 1 });

  async function validInvite(token: string) {
    return one<{ id: string; world_id: string; role: Role; uses_left: number | null }>(
      'SELECT id, world_id, role, uses_left FROM invites WHERE token_hash = ? AND expires > ? AND (uses_left IS NULL OR uses_left > 0)',
      [tokenHash(token), now()],
    );
  }

  /** Inside tx(): adds the user to the invite's world and uses up one of its uses. */
  async function join(inv: { id: string; world_id: string; role: Role; uses_left: number | null }, userId: string) {
    if (await one('SELECT 1 FROM removed WHERE invite_id = ? AND user_id = ?', [inv.id, userId])) {
      stop(403, 'You were removed from this world; ask the owner for a new invite');
    }
    await db.run('INSERT INTO members (world_id, user_id, role, invite_id) VALUES (?, ?, ?, ?)', [inv.world_id, userId, inv.role, inv.id]);
    if (inv.uses_left !== null) await db.run('UPDATE invites SET uses_left = uses_left - 1 WHERE id = ?', [inv.id]);
    return { worldId: inv.world_id, role: inv.role };
  }

  const roleIn = async (worldId: string, userId: string) =>
    (await one<{ role: Role }>('SELECT role FROM members WHERE world_id = ? AND user_id = ?', [worldId, userId]))?.role;

  /**
   * Use inside tx()/run() so the check and the write it guards can't be split by another request.
   * Non-members get 404 (a world's existence stays hidden); with `ownerOnly`, other members get 403 with that message.
   */
  async function requireRole(worldId: string, userId: string, ownerOnly?: string): Promise<Role> {
    const role = await roleIn(worldId, userId);
    if (!role) return stop(404, 'No such world');
    if (ownerOnly && role !== 'owner') return stop(403, ownerOnly);
    return role;
  }

  const app = new Hono<Env>();
  const small = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'Request too large' }, 413) });
  // bodies must be JSON (keeps out cross-site form and text/plain posts); bodyless POSTs like logout need no header
  app.use('/api/*', async (c, next) => {
    if (c.req.method === 'PUT' && /^\/api\/worlds\/[^/]+\/assets\/[a-f0-9]{64}$/.test(c.req.path)) {
      if (c.req.header('content-type') !== 'application/octet-stream') return fail(c, 415, 'Expected binary asset');
      return next();
    }
    const writes = c.req.method === 'POST' || c.req.method === 'PUT';
    const hasBody = Number(c.req.header('content-length') ?? 0) > 0 || c.req.header('transfer-encoding') !== undefined;
    if (writes && hasBody && !/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')) {
      return c.json({ error: 'Send JSON (Content-Type: application/json)' }, 415);
    }
    return small(c, next);
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    console.error(err);
    return c.json({ error: 'Internal server error' }, 500);
  });

  app.get('/api/server', async (c) => c.json({ openSignup: await run(openSignup) }));

  /** First account becomes admin; later ones need open sign-up or a valid invite. A valid invite is used up here and joins its world. */
  app.post('/api/auth/register', async (c) => {
    const b = await body(c);
    const username = b?.username;
    const password = b?.password;
    if (typeof username !== 'string' || !USERNAME.test(username)) return fail(c, 400, 'Username must be 3–32 letters, digits, ".", "_" or "-"');
    if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
      return fail(c, 400, `Password must be ${MIN_PASSWORD}–${MAX_PASSWORD} characters`);
    }
    const invite = typeof b?.invite === 'string' ? b.invite : undefined;
    const allowed = async () => {
      const count = (await one<{ n: number }>('SELECT count(*) AS n FROM users'))!.n;
      if (count === 0 && (!setupHash || typeof b?.setupToken !== 'string' ||
          !timingSafeEqual(setupHash, Buffer.from(tokenHash(b.setupToken), 'hex')))) {
        stop(403, 'A valid admin setup token is required');
      }
      const inv = invite === undefined ? undefined : await validInvite(invite);
      // a dead link is reported even where sign-up is open, so people learn it no longer works
      if (invite !== undefined && !inv) stop(410, 'This invite has expired or been used up');
      if (count !== 0 && !(await openSignup()) && !inv) stop(403, 'Sign-up is closed on this server; ask for an invite link');
      if (await one('SELECT id FROM users WHERE username = ?', [username])) stop(409, 'That username is taken');
      return { count, inv };
    };
    await run(allowed); // before the slow hash so a closed server or taken name can't be made to burn CPU; again in the transaction
    const passwordHash = await hash(password); // outside the queue: hashing is slow on purpose
    const result = await tx(async () => {
      const { count, inv } = await allowed();
      const user: User = { id: randomUUID(), username, isAdmin: count === 0 };
      await db.run('INSERT INTO users (id, username, password_hash, is_admin, created) VALUES (?, ?, ?, ?, ?)', [user.id, username, passwordHash, user.isAdmin ? 1 : 0, now()]);
      return { user, ...(await issue(user.id)), ...(inv && { joined: await join(inv, user.id) }) };
    });
    return c.json(result, 201);
  });

  app.post('/api/auth/login', async (c) => {
    const b = await body(c);
    const username = typeof b?.username === 'string' ? b.username : '';
    const password = typeof b?.password === 'string' ? b.password.slice(0, MAX_PASSWORD) : '';
    if (!USERNAME.test(username)) {
      // a name that can't exist: same work and answer as a wrong password, but no limiter entry (keeps its memory bounded)
      await checkPassword(undefined, password);
      return fail(c, 401, 'Wrong username or password');
    }
    const key = username.toLowerCase();
    if (limiter.blocked(key)) return fail(c, 429, 'Too many failed attempts; try again later');
    limiter.failed(key); // counted before the slow check, so parallel guesses can't all slip past the limit
    const row = await run(() => one<{ id: string; username: string; is_admin: number; password_hash: string }>('SELECT * FROM users WHERE username = ?', [username]));
    if (!(await checkPassword(row?.password_hash, password)) || !row) return fail(c, 401, 'Wrong username or password');
    limiter.reset(key);
    const tokens = await tx(() => issue(row.id));
    return c.json({ user: userOf(row), ...tokens });
  });

  /** Rotates: the refresh token used here stops working. Using it again more than 30 s later ends every session of the user (it was stolen). */
  app.post('/api/auth/refresh', async (c) => {
    const b = await body(c);
    if (typeof b?.refreshToken !== 'string') return fail(c, 400, 'refreshToken is required');
    const h = tokenHash(b.refreshToken);
    const result = await tx(async () => {
      const s = await one<{ user_id: string; kind: string; rotated: number | null; started: number }>("SELECT user_id, kind, rotated, started FROM sessions WHERE token_hash = ? AND kind IN ('refresh', 'used') AND expires > ?", [h, now()]);
      if (!s) return undefined;
      if (s.kind === 'used') {
        // within the grace window it's most likely a second window of the same user refreshing at once
        if (now() - s.rotated! < REUSE_GRACE_MS) return undefined;
        await db.run('DELETE FROM sessions WHERE user_id = ?', [s.user_id]);
        return { revoked: s.user_id };
      }
      if (now() - s.started >= SESSION_MAX_MS) return undefined; // sign in again at least every 90 days
      await db.run("UPDATE sessions SET kind = 'used', rotated = ? WHERE token_hash = ?", [now(), h]);
      const u = await one<{ id: string; username: string; is_admin: number }>('SELECT id, username, is_admin FROM users WHERE id = ?', [s.user_id]);
      return u && { user: userOf(u), ...(await issue(u.id, s.started)) };
    });
    if (result && 'revoked' in result) sessionsRevoked(result.revoked);
    return result && 'user' in result ? c.json(result) : fail(c, 401, 'Session expired; sign in again');
  });

  // Everything below needs a valid access token.
  const authed = new Hono<Env>();
  authed.use(async (c, next) => {
    const m = /^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '');
    const user = m ? await run(() => lookupAccessToken(db, m[1]!, now())) : undefined;
    if (!user) return fail(c, 401, 'Sign in first');
    c.set('user', user);
    await next();
  });

  authed.post('/auth/logout', async (c) => {
    await run(() => db.run('DELETE FROM sessions WHERE user_id = ?', [c.get('user').id]));
    sessionsRevoked(c.get('user').id);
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
    // control and format characters (bidi marks/overrides, zero-width) could disguise the name in other members' lists;
    // the zero-width joiner stays because it holds combined emoji together
    const name = typeof b?.name === 'string' ? b.name.replace(/(?!\u200D)[\p{Cc}\p{Cf}]/gu, '').trim() : '';
    if (typeof id !== 'string' || !WORLD_ID.test(id)) return fail(c, 400, 'id must be the world\'s id');
    if (!name || name.length > 100) return fail(c, 400, 'name must be 1–100 characters');
    const created = await tx(async () => {
      if (await one('SELECT id FROM worlds WHERE id = ?', [id])) return false;
      await db.run('INSERT INTO worlds (id, name, created) VALUES (?, ?, ?)', [id, name, now()]);
      await db.run("INSERT INTO members (world_id, user_id, role) VALUES (?, ?, 'owner')", [id, c.get('user').id]);
      return true;
    });
    // the code lets the client give its local world a new id and try again
    return created ? c.json({ id, name, role: 'owner' }, 201) : c.json({ error: 'This world is already on this server', code: 'world_id_taken' }, 409);
  });

  authed.delete('/worlds/:id', async (c) => {
    const id = c.req.param('id');
    await tx(async () => {
      await requireRole(id, c.get('user').id, 'Only the owner can delete a world');
      await db.run('DELETE FROM worlds WHERE id = ?', [id]);
    });
    await accessChanged(id, null);
    return c.body(null, 204);
  });

  authed.get('/worlds/:id/members', async (c) => {
    const id = c.req.param('id');
    return c.json(
      await run(async () => {
        await requireRole(id, c.get('user').id);
        const rows = await db.all<{ userId: string; username: string; role: Role; notesShared: number }>(
          'SELECT u.id AS userId, u.username, m.role, m.notes_shared AS notesShared FROM members m JOIN users u ON u.id = m.user_id WHERE m.world_id = ? ORDER BY u.username',
          [id],
        );
        return rows.map((r) => ({ ...r, notesShared: r.notesShared === 1 }));
      }),
    );
  });

  /** The owner sets another member's role (owner itself can't be granted or removed here). */
  authed.put('/worlds/:id/members/:userId', async (c) => {
    const { id, userId } = c.req.param();
    const b = await body(c);
    const role = b?.role as Role;
    await tx(async () => {
      await requireRole(id, c.get('user').id, 'Only the owner can change roles');
      if (!INVITABLE.includes(role)) stop(400, 'role must be gm, player or viewer');
      const current = await roleIn(id, userId);
      if (!current) stop(404, 'Not a member of this world');
      if (current === 'owner') stop(409, 'The owner\'s role can\'t be changed');
      await db.run('UPDATE members SET role = ? WHERE world_id = ? AND user_id = ?', [role, id, userId]);
    });
    accessChanged(id, userId);
    return c.json({ userId, role });
  });

  /** The owner removes a member, or a member leaves. The owner can't leave their own world. */
  authed.delete('/worlds/:id/members/:userId', async (c) => {
    const { id, userId } = c.req.param();
    const me = c.get('user').id;
    await tx(async () => {
      await requireRole(id, me, userId === me ? undefined : 'Only the owner can remove members');
      const theirs = await roleIn(id, userId);
      if (!theirs) stop(404, 'Not a member of this world');
      if (theirs === 'owner') stop(409, 'The owner can\'t leave; delete the world instead');
      if (userId !== me) {
        await db.run('INSERT OR IGNORE INTO removed (invite_id, user_id) SELECT invite_id, user_id FROM members WHERE world_id = ? AND user_id = ? AND invite_id IS NOT NULL', [id, userId]);
      }
      await db.run('DELETE FROM members WHERE world_id = ? AND user_id = ?', [id, userId]);
    });
    accessChanged(id, userId);
    return c.body(null, 204);
  });

  authed.post('/worlds/:id/invites', async (c) => {
    const id = c.req.param('id');
    const b = await body(c);
    const role = b?.role as Role;
    const hours = b?.expiresInHours ?? 168;
    const uses = b?.uses === undefined ? 1 : b.uses;
    const token = newToken();
    const invite = { id: randomUUID(), role, expires: now() + (hours as number) * 3_600_000, usesLeft: uses as number | null };
    await tx(async () => {
      await requireRole(id, c.get('user').id, 'Only the owner can invite');
      if (!INVITABLE.includes(role)) stop(400, 'role must be gm, player or viewer');
      if (!Number.isInteger(hours) || (hours as number) < 1 || (hours as number) > 720) stop(400, 'expiresInHours must be 1–720');
      if (uses !== null && (!Number.isInteger(uses) || (uses as number) < 1 || (uses as number) > 1000)) stop(400, 'uses must be 1–1000, or null for unlimited');
      await db.run('INSERT INTO invites (id, token_hash, world_id, role, expires, uses_left, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)', [
        invite.id, tokenHash(token), id, role, invite.expires, invite.usesLeft, c.get('user').id,
      ]);
    });
    return c.json({ ...invite, token, url: `${opts.publicUrl.replace(/\/$/, '')}/invite#${token}` }, 201);
  });

  authed.get('/worlds/:id/invites', async (c) => {
    const id = c.req.param('id');
    return c.json(
      await run(async () => {
        await requireRole(id, c.get('user').id, 'Only the owner can see invites');
        return db.all('SELECT id, role, expires, uses_left AS usesLeft FROM invites WHERE world_id = ? AND expires > ? ORDER BY expires', [id, now()]);
      }),
    );
  });

  authed.delete('/worlds/:id/invites/:inviteId', async (c) => {
    const { id, inviteId } = c.req.param();
    await tx(async () => {
      await requireRole(id, c.get('user').id, 'Only the owner can revoke invites');
      await db.run('DELETE FROM invites WHERE id = ? AND world_id = ?', [inviteId, id]);
    });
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
      return join(inv, me);
    });
    if (result === 'gone') return fail(c, 410, 'This invite has expired or been used up');
    if (result === 'member') return fail(c, 409, 'You are already in this world');
    return c.json(result);
  });

  /** A member's own settings in a world. */
  authed.put('/worlds/:id/me', async (c) => {
    const id = c.req.param('id');
    const me = c.get('user').id;
    const b = await body(c);
    if (typeof b?.notesShared !== 'boolean') return fail(c, 400, 'notesShared must be true or false');
    const notesShared = b.notesShared;
    await tx(async () => {
      await requireRole(id, me);
      await db.run('UPDATE members SET notes_shared = ? WHERE world_id = ? AND user_id = ?', [notesShared ? 1 : 0, id, me]);
    });
    notesShareChanged(id, me);
    return c.json({ notesShared });
  });

  authed.get('/worlds/:id/sync', async c => {
    const id = c.req.param('id'), user = c.get('user').id;
    const role = await run(() => requireRole(id, user));
    const extra = await opts.extraDocs?.(id, user, role) ?? [];
    if (await run(() => requireRole(id, user)) !== role) return fail(c, 403, 'Access changed');
    return c.json({ role, extra });
  });

  const library = async (id: string, user: string) => {
    const role = await requireRole(id, user);
    if (role !== 'gm' && role !== 'owner') stop(403, 'Only GMs can manage assets');
  };
  authed.get('/worlds/:id/assets', async c => {
    const id = c.req.param('id');
    return c.json(await run(async () => {
      await library(id, c.get('user').id);
      return db.all('SELECT hash FROM assets WHERE world_id = ?', [id]);
    }));
  });

  authed.put('/worlds/:id/assets/:hash', async (c, next) => {
    await run(() => library(c.req.param('id'), c.get('user').id));
    return bodyLimit({ maxSize: 16 * 1024 * 1024 })(c, next);
  }, async c => {
    const { id, hash } = c.req.param();
    const ext = c.req.header('x-asset-extension') ?? '';
    if (c.req.header('content-type') !== 'application/octet-stream') return fail(c, 415, 'Expected binary asset');
    if (!/^[a-z0-9]{1,8}$/.test(ext)) return fail(c, 400, 'Invalid extension');
    const data = new Uint8Array(await c.req.arrayBuffer());
    if (createHash('sha256').update(data).digest('hex') !== hash) return fail(c, 400, 'Asset hash mismatch');
    await run(async () => {
      const active = await lookupAccessToken(db, c.req.header('authorization')!.slice(7), now());
      if (active?.id !== c.get('user').id) return stop(403, 'Session ended');
      await library(id, active.id);
      await db.run('INSERT OR IGNORE INTO assets(world_id,hash,ext,data) VALUES(?,?,?,?)', [id, hash, ext, data]);
    });
    return c.body(null, 204);
  });

  authed.get('/worlds/:id/assets/:hash', async c => {
    const { id, hash } = c.req.param();
    const user = c.get('user').id;
    if (!/^[0-9a-f]{64}$/.test(hash)) return fail(c, 404, 'No such asset');
    const role = await run(() => requireRole(id, user));
    const entity = c.req.query('entity');
    const privileged = role === 'owner' || role === 'gm';
    if (!privileged && (!entity || !WORLD_ID.test(entity) || !await opts.publicImage?.(id, entity, hash)))
      return fail(c, 404, 'No such asset');
    const row = await run(async () => {
      if (await requireRole(id, user) !== role) return undefined;
      return one<{ data: Uint8Array; ext: string }>('SELECT data,ext FROM assets WHERE world_id=? AND hash=?', [id, hash]);
    });
    if (!row) return fail(c, 404, 'No such asset');
    return c.body(row.data as Uint8Array<ArrayBuffer>, 200, {
      'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment',
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'X-Asset-Extension': row.ext,
    });
  });

  app.route('/api', authed);
  return app;
}
