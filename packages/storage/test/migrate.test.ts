import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DB_VERSION, migrate } from '../src/index.js';
import { nodePlatform } from '../src/node.js';
import { tempDir } from './helpers.js';

describe('migrate', () => {
  it('creates the schema once and is idempotent', async () => {
    const db = await nodePlatform.openDb(join(await tempDir(), 'w.sqlite'));
    await migrate(db);
    await migrate(db);
    const [v] = await db.all<{ user_version: number }>('PRAGMA user_version');
    expect(v?.user_version).toBe(DB_VERSION);
    const tables = await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
    expect(tables.map((t) => t.name)).toEqual(expect.arrayContaining(['assets', 'links', 'search', 'trash', 'updates']));
    const [mode] = await db.all<{ journal_mode: string }>('PRAGMA journal_mode');
    expect(mode?.journal_mode).toBe('wal');
    await db.close();
  });

  it('refuses a database from a newer version', async () => {
    const db = await nodePlatform.openDb(join(await tempDir(), 'w.sqlite'));
    await db.exec(`PRAGMA user_version = ${DB_VERSION + 1}`);
    await expect(migrate(db)).rejects.toThrow('newer WorldStack');
    await db.close();
  });
});
