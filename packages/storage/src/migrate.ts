import { StorageError } from './ports.js';
import type { Db } from './ports.js';

/** `meta` key: every entity must be reindexed (derived tables were added). */
export const REINDEX_PENDING = 'reindex_pending';

/** Bump with a new step below whenever the SQLite layout changes. */
export const DB_VERSION = 6;

const V1 = `
CREATE TABLE updates (id INTEGER PRIMARY KEY AUTOINCREMENT, doc TEXT NOT NULL, data BLOB NOT NULL);
CREATE INDEX updates_doc ON updates (doc, id);
CREATE TABLE links (src TEXT NOT NULL, dst TEXT NOT NULL, PRIMARY KEY (src, dst));
CREATE INDEX links_dst ON links (dst);
CREATE VIRTUAL TABLE search USING fts5(id UNINDEXED, name, body, tokenize = 'unicode61 remove_diacritics 2');
CREATE TABLE trash (id TEXT PRIMARY KEY, type_id TEXT NOT NULL, name TEXT NOT NULL, deleted_at INTEGER NOT NULL);
CREATE TABLE assets (hash TEXT PRIMARY KEY, ext TEXT NOT NULL, size INTEGER NOT NULL);
`;

/**
 * Which entity facts are anchored to which event (features spec §T: an Event lists the changes it caused).
 * `meta` holds small flags about the database itself; `reindex_pending` asks the next read-write open to
 * rebuild every derived table (the anchors table starts empty), and stays until that rebuild has fully succeeded.
 */
const V2 = `
CREATE TABLE anchors (event TEXT NOT NULL, src TEXT NOT NULL, place TEXT NOT NULL, PRIMARY KEY (event, src, place));
CREATE INDEX anchors_src ON anchors (src);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO meta (key, value) VALUES ('${REINDEX_PENDING}', '1');
`;

/** What the Markdown mirror last wrote to each file (path relative to the world folder), so edits can be told apart. */
const V3 = `
CREATE TABLE mirror (path TEXT PRIMARY KEY, entity TEXT NOT NULL, text TEXT NOT NULL);
`;

/** Battle maps (Plan 10): GM-only, kept on this computer, never synced or mirrored. `data` is a core BattleMap as JSON. */
const V4 = `
CREATE TABLE battlemaps (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);
`;

/**
 * Rows kept on this computer only, never synced or mirrored (Plan 8: proposals, generation history, settings).
 * `data` is JSON; `seq` keeps insertion order.
 */
const V5 = `
CREATE TABLE local (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (kind, id));
`;

/** Saved assistant conversations: kept on this computer only, never synced or mirrored. `data` is JSON. */
const V6 = `
CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL);
`;

/** STEPS[v] upgrades layout v to v + 1. */
const STEPS = [V1, V2, V3, V4, V5, V6];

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
 * Returns the version the file had before (0 for a new file). Rebuilding derived tables is driven by the
 * `reindex_pending` flag instead, so it survives read-only opens and failed reindexes.
 */
export async function migrate(db: Db): Promise<number> {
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
  for (let v = version; v < DB_VERSION; v++) {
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
  return version;
}
