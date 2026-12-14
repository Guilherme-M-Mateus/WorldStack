import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { COMPACT_AFTER, DocStore, Queue, migrate } from '../src/index.js';
import type { Db } from '../src/index.js';
import { nodePlatform } from '../src/node.js';
import { tempDir } from './helpers.js';

async function setup(): Promise<{ db: Db; queue: Queue; store: DocStore }> {
  const db = await nodePlatform.openDb(join(await tempDir(), 'w.sqlite'));
  await migrate(db);
  const queue = new Queue();
  return { db, queue, store: new DocStore(db, queue) };
}

const rowCount = async (db: Db, doc: string) =>
  (await db.all<{ n: number }>('SELECT count(*) AS n FROM updates WHERE doc = ?', [doc]))[0]?.n;

describe('DocStore', () => {
  it('persists updates and reloads them into a new doc', async () => {
    const { db, queue, store } = await setup();
    const a = new Y.Doc();
    store.attach('d', a);
    a.getMap('m').set('x', 1);
    a.getMap('m').set('y', 2);
    await queue.flush();
    expect(await rowCount(db, 'd')).toBe(2);
    const b = new Y.Doc();
    expect(await store.load('d', b)).toBe(2);
    expect(b.getMap('m').toJSON()).toEqual({ x: 1, y: 2 });
  });

  it('does not write loaded updates back', async () => {
    const { db, queue, store } = await setup();
    const a = new Y.Doc();
    store.attach('d', a);
    a.getMap('m').set('x', 1);
    await queue.flush();
    const b = new Y.Doc();
    store.attach('d', b);
    await store.load('d', b);
    await queue.flush();
    expect(await rowCount(db, 'd')).toBe(1);
  });

  it('compacts a doc with many rows into one on load', async () => {
    const { db, queue, store } = await setup();
    const a = new Y.Doc();
    store.attach('d', a);
    for (let i = 0; i <= COMPACT_AFTER; i++) a.getMap('m').set('k', i);
    await queue.flush();
    expect(await rowCount(db, 'd')).toBe(COMPACT_AFTER + 1);
    const b = new Y.Doc();
    await store.load('d', b);
    await queue.flush();
    expect(await rowCount(db, 'd')).toBe(1);
    const c = new Y.Doc();
    await store.load('d', c);
    expect(c.getMap('m').get('k')).toBe(COMPACT_AFTER);
  });

  it('does not bring purged data back when healing (C2b)', async () => {
    const { db, queue } = await setup();
    let failing = true;
    const flaky: Db = { ...db, run: async (sql, params) => { if (failing) throw new Error('injected'); return db.run(sql, params); } };
    const store = new DocStore(flaky, queue);
    const a = new Y.Doc();
    store.attach('d', a);
    a.getMap('m').set('x', 1);
    await expect(queue.flush()).rejects.toThrow('injected');
    failing = false;
    await store.purge('d');
    store.heal();
    await queue.flush();
    expect(await rowCount(db, 'd')).toBe(0);
  });

  it('throws on undecodable data', async () => {
    const { db, store } = await setup();
    await db.run('INSERT INTO updates (doc, data) VALUES (?, ?)', ['d', new Uint8Array([255, 1, 2, 3])]);
    await expect(store.load('d', new Y.Doc())).rejects.toThrow();
  });
});
