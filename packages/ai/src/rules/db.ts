// packages/ai/src/rules/db.ts
import type { Db } from '@worldstack/storage';

export const RULES_VERSION = 1;
const SCHEMA = `
CREATE TABLE documents (key TEXT PRIMARY KEY, name TEXT NOT NULL, short TEXT NOT NULL, gamesystem TEXT NOT NULL,
  publisher TEXT NOT NULL, licenses TEXT NOT NULL, permalink TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, fetched INTEGER);
CREATE TABLE entries (id TEXT PRIMARY KEY, document TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
  cr REAL, xp INTEGER, type TEXT, size TEXT, environments TEXT, rarity TEXT, category TEXT, json TEXT NOT NULL);
CREATE INDEX entries_document ON entries (document);
CREATE INDEX entries_kind_cr ON entries (kind, cr);
CREATE VIRTUAL TABLE rules_search USING fts5(id UNINDEXED, name, body, tokenize = 'unicode61 remove_diacritics 2');
`;

export interface RulesDocument {
  key: string;
  name: string;
  short: string;
  gamesystem: string;
  publisher: string;
  licenses: string;
  permalink: string;
  enabled: boolean;
  fetched: number | null;
}

/** Creates the schema on first open. A file from a newer schema is rebuilt: it only holds downloaded data. */
export async function openRules(db: Db): Promise<Db> {
  const [row] = await db.all<{ user_version: number }>('PRAGMA user_version');
  const version = row?.user_version ?? 0;
  if (version === RULES_VERSION) return db;
  await db.exec('BEGIN');
  try {
    if (version !== 0) await db.exec('DROP TABLE IF EXISTS documents; DROP TABLE IF EXISTS entries; DROP TABLE IF EXISTS rules_search;');
    await db.exec(SCHEMA);
    await db.exec(`PRAGMA user_version = ${RULES_VERSION}`);
    await db.exec('COMMIT');
  } catch (e) {
    await db.exec('ROLLBACK').catch(() => {});
    throw e;
  }
  return db;
}

export async function listDocuments(db: Db): Promise<RulesDocument[]> {
  const rows = await db.all<Omit<RulesDocument, 'enabled'> & { enabled: number }>('SELECT * FROM documents ORDER BY gamesystem DESC, name');
  return rows.map((r) => ({ ...r, enabled: r.enabled === 1, fetched: r.fetched ?? null }));
}

export async function setEnabled(db: Db, key: string, on: boolean): Promise<void> {
  await db.run('UPDATE documents SET enabled = ? WHERE key = ?', [on ? 1 : 0, key]);
}
