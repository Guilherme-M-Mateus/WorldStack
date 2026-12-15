import { describe, expect, it } from 'vitest';
import { nodePlatform } from '@worldstack/storage/node';
import { SERVER_DB_VERSION, migrateServer } from '../src/index.js';

describe('migrateServer', () => {
  it('creates the schema once, idempotently, with foreign keys on', async () => {
    const db = await nodePlatform.openDb(':memory:');
    await migrateServer(db);
    await migrateServer(db);
    const tables = await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
    expect(tables.map((t) => t.name)).toEqual(['assets', 'invites', 'members', 'removed', 'sessions', 'settings', 'users', 'worlds']);
    expect((await db.all<{ user_version: number }>('PRAGMA user_version'))[0]?.user_version).toBe(SERVER_DB_VERSION);
    expect((await db.all<{ foreign_keys: number }>('PRAGMA foreign_keys'))[0]?.foreign_keys).toBe(1);
  });

  it('refuses a database from a newer server', async () => {
    const db = await nodePlatform.openDb(':memory:');
    await db.exec(`PRAGMA user_version = ${SERVER_DB_VERSION + 1}`);
    await expect(migrateServer(db)).rejects.toThrow('newer WorldStack server');
  });
});
