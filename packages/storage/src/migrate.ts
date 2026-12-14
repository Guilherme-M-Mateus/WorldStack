import { StorageError } from './ports.js';
import type { Db } from './ports.js';

/** Bump with a new step below whenever the SQLite layout changes. */
export const DB_VERSION = 1;

const V1 = `
CREATE TABLE updates (id INTEGER PRIMARY KEY AUTOINCREMENT, doc TEXT NOT NULL, data BLOB NOT NULL);
CREATE INDEX updates_doc ON updates (doc, id);
CREATE TABLE links (src TEXT NOT NULL, dst TEXT NOT NULL, PRIMARY KEY (src, dst));
CREATE INDEX links_dst ON links (dst);
CREATE VIRTUAL TABLE search USING fts5(id UNINDEXED, name, body, tokenize = 'unicode61 remove_diacritics 2');
CREATE TABLE trash (id TEXT PRIMARY KEY, type_id TEXT NOT NULL, name TEXT NOT NULL, deleted_at INTEGER NOT NULL);
CREATE TABLE assets (hash TEXT PRIMARY KEY, ext TEXT NOT NULL, size INTEGER NOT NULL);
`;

/** Holding the file lock is what makes the second open fail; engines report it as "database is locked" (SQLITE_BUSY). */
const isLocked = (e: unknown) => /database is locked|SQLITE_BUSY/i.test(e instanceof Error ? e.message : String(e));

/** Runs `step`, reporting a lock held by another connection as the world being open elsewhere. */
async function unlessLocked<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (e) {
    if (isLocked(e)) throw new StorageError('This world is open in another window', { cause: e });
    throw e;
  }
}

/**
 * Prepares a freshly opened connection and brings the layout up to DB_VERSION.
 * A layout from a newer DB_VERSION refuses to open at all; the read-only rule for newer worlds
 * applies to the Yjs schemaVersion (core's worldAccess), not to this SQLite layout.
 */
export async function migrate(db: Db): Promise<void> {
  const version = await unlessLocked(async () => {
    // One writer per world: the first read takes the file lock and keeps it until close, so another
    // app instance can't open the same world and diverge.
    await db.exec('PRAGMA locking_mode = EXCLUSIVE');
    const [row] = await db.all<{ user_version: number }>('PRAGMA user_version');
    return row?.user_version ?? 0;
  });
  if (version > DB_VERSION) throw new StorageError('This world was saved by a newer WorldStack; update to open it');
  // Switching to WAL needs the write lock, which another connection that read the file first may hold.
  await unlessLocked(() => db.exec('PRAGMA journal_mode = WAL'));
  await db.exec('PRAGMA synchronous = FULL'); // per connection: a commit is on disk before it returns
  if (version < 1) {
    await db.exec('BEGIN');
    try {
      await db.exec(V1);
      await db.exec('PRAGMA user_version = 1');
      await db.exec('COMMIT');
    } catch (e) {
      await db.exec('ROLLBACK');
      throw e;
    }
  }
}
