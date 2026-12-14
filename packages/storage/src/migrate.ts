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

export async function migrate(db: Db): Promise<void> {
  await db.exec('PRAGMA journal_mode = WAL');
  const [row] = await db.all<{ user_version: number }>('PRAGMA user_version');
  const version = row?.user_version ?? 0;
  if (version > DB_VERSION) throw new StorageError('This world was saved by a newer WorldStack; update to open it');
  if (version < 1) await db.exec(`BEGIN; ${V1} PRAGMA user_version = 1; COMMIT;`);
}
