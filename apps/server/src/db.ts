import type { Db } from '@worldstack/storage';

/** Bump with a new step below whenever the server's SQLite layout changes. */
export const SERVER_DB_VERSION = 3;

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
  -- 'used': a rotated refresh token, kept until it expires so a replay can be caught
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh', 'used')),
  expires INTEGER NOT NULL,
  started INTEGER NOT NULL, -- when the sign-in this token descends from happened (refresh chains end 90 days later)
  rotated INTEGER -- when a 'used' token was rotated
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expires ON sessions (expires);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE worlds (id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE members (
  world_id TEXT NOT NULL REFERENCES worlds (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'gm', 'player', 'viewer')),
  invite_id TEXT REFERENCES invites (id) ON DELETE SET NULL,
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
-- members the owner removed, by the invite they came in with: that invite can't admit them again
CREATE TABLE removed (
  invite_id TEXT NOT NULL REFERENCES invites (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  PRIMARY KEY (invite_id, user_id)
);
`;

/** "GM can read my notes" (features spec §B), off by default. */
const V2 = `ALTER TABLE members ADD COLUMN notes_shared INTEGER NOT NULL DEFAULT 0;`;

const V3 = `CREATE TABLE assets (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  hash TEXT NOT NULL, ext TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(world_id, hash)
)`;

/** STEPS[v] upgrades layout v to v + 1. */
const STEPS = [V1, V2, V3];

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
