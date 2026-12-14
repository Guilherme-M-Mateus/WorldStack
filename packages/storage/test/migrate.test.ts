import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DB_VERSION, StorageError, migrate } from '../src/index.js';
import type { Db } from '../src/index.js';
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

  it('syncs fully on every commit', async () => {
    const db = await nodePlatform.openDb(join(await tempDir(), 'w.sqlite'));
    await migrate(db);
    const [row] = await db.all<{ synchronous: number }>('PRAGMA synchronous');
    expect(row?.synchronous).toBe(2);
    await db.close();
  });

  it('rolls the first migration back when it fails', async () => {
    const db = await nodePlatform.openDb(join(await tempDir(), 'w.sqlite'));
    await db.exec('CREATE TABLE links (x)'); // makes V1 fail half-way
    await expect(migrate(db)).rejects.toThrow();
    const tables = await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
    expect(tables.map((t) => t.name)).toEqual(['links']);
    const [v] = await db.all<{ user_version: number }>('PRAGMA user_version');
    expect(v?.user_version).toBe(0);
    await db.close();
  });

  it('refuses a database from a newer version', async () => {
    const db = await nodePlatform.openDb(join(await tempDir(), 'w.sqlite'));
    await db.exec(`PRAGMA user_version = ${DB_VERSION + 1}`);
    await expect(migrate(db)).rejects.toThrow('newer WorldStack');
    const [mode] = await db.all<{ journal_mode: string }>('PRAGMA journal_mode');
    expect(mode?.journal_mode).not.toBe('wal'); // left as the newer version wrote it
    await db.close();
  });

  it('reports a lock taken by another window while switching to WAL', async () => {
    const db = await nodePlatform.openDb(join(await tempDir(), 'w.sqlite'));
    const locked: Db = {
      ...db,
      exec: async (sql) => {
        if (sql.includes('journal_mode')) throw new Error('database is locked');
        return db.exec(sql);
      },
    };
    const err = await migrate(locked).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageError);
    expect((err as Error).message).toBe('This world is open in another window');
    await db.close();
  });
});
