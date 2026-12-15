# Plan 2 — `storage` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `@worldstack/storage`: persist a world folder on disk (Yjs updates in SQLite), with full-text search, backlinks, trash, content-addressed assets and snapshots, so a world survives restarts and crashes.

**Architecture:** Storage logic is plain TypeScript written against two small async *ports*: `Db` (SQLite) and `Fs` (files). `@worldstack/storage/node` implements them with Node's built-in `node:sqlite` and `node:fs` (used by tests, and later the server and CLI); plan 4 adds a Tauri implementation for the desktop app. Every Yjs update becomes one row in `updates`; loads merge the rows and compact docs that have grown past 500 rows. All writes go through one ordered queue. Search uses SQLite FTS5; backlinks and the search index are rebuilt for an entity whenever its doc changes. Spec: `docs/superpowers/specs/2026-12-14-worldstack-foundation-design.md` §3 (folder layout, storage) and §5 (data safety: WAL, snapshots 7 daily + 4 weekly, restore as a new world, corrupt docs fail alone, read-only for newer schema).

**Tech Stack:** Node ≥ 24 (`node:sqlite`, `crypto.subtle`), Yjs 13.6, `@worldstack/core`, Vitest 5, TypeScript 7.

---

## Decisions made in this plan

> Historical numbering. The [current roadmap](../../HANDOFF.md) places interactive maps (§C) and terrain generation (§D) after the desktop editor and before the Markdown mirror (Plan 7).

- **Ports instead of a SQLite package.** The desktop UI runs in a Tauri webview, which cannot open SQLite files directly. Writing storage against `Db`/`Fs` keeps it TypeScript-only (the foundation's "TypeScript everywhere") and testable in Node with zero extra dependencies. **Plan 4 must check** that the Tauri SQL plugin's bundled SQLite has FTS5 enabled; if not, it needs a SQLite build that does.
- **The Markdown mirror is not here.** The folder's readable `.md` files are plan 5; this plan owns only `.worldstack/`.
- **Two small `core` additions** (Task 1): `restoreEntry` (trash needs to re-add an index entry; `syncEntry` must never resurrect entries someone deleted) and `forkWorld` (a restored snapshot gets a new world id).

## Conventions for every task

- Work from the repo root `~/Documents/WorldStack`, on a feature branch.
- TDD: write the test, watch it fail, implement, watch it pass, commit.
- End every commit message with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Tests use real SQLite files in temp directories (`test/helpers.ts`), never mocks.

## File structure

```
packages/core/src/entity.ts      + restoreEntry
packages/core/src/world.ts       + forkWorld
packages/core/test/fork-restore.test.ts
packages/storage/
  package.json                   exports "." (platform-free) and "./node" (Node adapter)
  tsconfig.json
  src/
    ports.ts                     Db, Fs, Platform interfaces; join(); StorageError, EntityLoadError
    node.ts                      nodePlatform (node:sqlite + node:fs)
    migrate.ts                   SQLite schema + versioning (PRAGMA user_version), WAL
    queue.ts                     ordered async write queue; idle() and flush()
    docstore.ts                  Y.Doc <-> `updates` rows; compaction
    text.ts                      plain text of bodies, searchable text, safe FTS query
    snapshots.ts                 snapshot file names and the retention rule
    world-store.ts               WorldStore: the world folder API used by the app
    index.ts                     re-exports (not node.ts)
  test/                          one file per module + helpers.ts
```

World folder on disk:

```
My World/
  .worldstack/
    world.sqlite                 tables: updates, links, search (FTS5), trash, assets
    assets/<sha256>.<ext>
    snapshots/<UTC timestamp>.sqlite
```

---

### Task 1: `core` additions — `restoreEntry` and `forkWorld`

**Files:**
- Modify: `packages/core/src/entity.ts` (insert before `removeEntity`)
- Modify: `packages/core/src/world.ts` (append)
- Test: `packages/core/test/fork-restore.test.ts`

- [ ] **Step 1: Write the failing test**

`packages/core/test/fork-restore.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  ValidationError, addType, createEntity, forkWorld, getEntry, getWorldMeta, initWorld, removeEntity, removeType,
  restoreEntry,
} from '../src/index.js';

describe('forkWorld', () => {
  it('gives the world a new id and name, keeping the rest', () => {
    const index = new Y.Doc();
    const before = initWorld(index, { name: 'Ashfall', description: 'Ash and salt' });
    const after = forkWorld(index, 'Ashfall (restored)');
    expect(after.id).not.toBe(before.id);
    expect(after).toMatchObject({ name: 'Ashfall (restored)', description: 'Ash and salt', created: before.created });
    expect(getWorldMeta(index)).toEqual(after);
  });

  it('rejects an empty name or an uninitialised world', () => {
    const index = new Y.Doc();
    expect(() => forkWorld(index, 'X')).toThrow(ValidationError);
    initWorld(index, { name: 'Ashfall' });
    expect(() => forkWorld(index, ' ')).toThrow(ValidationError);
  });
});

describe('restoreEntry', () => {
  it('re-adds a removed entry from the entity doc', () => {
    const index = new Y.Doc();
    const t = addType(index, { name: 'Character', icon: '', color: '', fields: [] });
    const { entry, doc } = createEntity(index, t.id, 'Aria');
    removeEntity(index, entry.id);
    expect(getEntry(index, entry.id)).toBeUndefined();
    expect(restoreEntry(index, doc)).toMatchObject({ id: entry.id, typeId: t.id, name: 'Aria', owners: [] });
    expect(getEntry(index, entry.id)?.name).toBe('Aria');
  });

  it('refuses when the entry exists or the type is gone', () => {
    const index = new Y.Doc();
    const t = addType(index, { name: 'Character', icon: '', color: '', fields: [] });
    const { entry, doc } = createEntity(index, t.id, 'Aria');
    expect(() => restoreEntry(index, doc)).toThrow('already in index');
    removeEntity(index, entry.id);
    removeType(index, t.id);
    expect(() => restoreEntry(index, doc)).toThrow('Unknown type');
  });
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm --filter @worldstack/core exec vitest run test/fork-restore.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

In `packages/core/src/entity.ts`, insert directly above the `/** Removes the index entry. …` comment of `removeEntity`:

```ts
/**
 * Re-adds the index entry of an entity whose entry was removed (restoring from trash).
 * Owners are not kept across trash and restore; the GM reassigns them.
 */
export function restoreEntry(index: Y.Doc, doc: Y.Doc): IndexEntry {
  const { id, typeId, name } = entityMeta(doc);
  if (entriesOf(index).has(id)) throw new ValidationError(`Entity already in index: ${id}`);
  if (!getType(index, typeId)) throw new ValidationError(`Unknown type: ${typeId}`);
  const e = new Y.Map<unknown>();
  index.transact(() => {
    entriesOf(index).set(id, e);
    e.set('typeId', typeId);
    e.set('name', name);
    e.set('updated', Date.now());
    e.set('owners', []);
  });
  return readEntry(id, e);
}
```

Append to `packages/core/src/world.ts`:

```ts
/** Gives a copied world (e.g. a restored snapshot) a new id and name so it never collides with the original. */
export function forkWorld(index: Y.Doc, name: string): WorldMeta {
  if (typeof name !== 'string' || !name.trim()) throw new ValidationError('World name is required');
  getWorldMeta(index);
  const meta = index.getMap<unknown>('meta');
  index.transact(() => {
    meta.set('id', newId());
    meta.set('name', name.trim());
  });
  return getWorldMeta(index);
}
```

(`index.ts` already re-exports both modules.)

- [ ] **Step 4: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; **80 passed**.

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): restoreEntry and forkWorld"
```

---

### Task 2: Package scaffold, ports, Node adapter and write queue

**Files:**
- Create: `packages/storage/package.json`
- Create: `packages/storage/tsconfig.json`
- Create: `packages/storage/src/ports.ts`
- Create: `packages/storage/src/node.ts`
- Create: `packages/storage/src/queue.ts`
- Create: `packages/storage/src/index.ts`
- Test: `packages/storage/test/queue.test.ts`

- [ ] **Step 1: Package files**

`packages/storage/package.json`:

```json
{
  "name": "@worldstack/storage",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts",
    "./node": "./src/node.ts"
  },
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc -p ."
  },
  "dependencies": {
    "@worldstack/core": "workspace:*",
    "yjs": "^13.6.33"
  },
  "devDependencies": {
    "@types/node": "^26.6.12",
    "typescript": "^7.0.2",
    "vitest": "^5.1.2"
  }
}
```

`packages/storage/tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "types": ["node"] },
  "include": ["src", "test"]
}
```

Run: `pnpm install`

Expected: links `@worldstack/core` into the new package and updates `pnpm-lock.yaml`.

- [ ] **Step 2: Platform ports and the Node adapter**

These have no logic of their own to unit-test; the Node adapter is exercised by every later test.

`packages/storage/src/ports.ts`:

```ts
/** Platform boundary: storage logic is plain TypeScript; Node (tests, server, CLI) and Tauri (desktop) supply these. */

export type SqlValue = string | number | bigint | null | Uint8Array;

export interface Db {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: readonly SqlValue[]): Promise<void>;
  all<T>(sql: string, params?: readonly SqlValue[]): Promise<T[]>;
  close(): Promise<void>;
}

export interface Fs {
  /** Recursive; succeeds if the directory already exists. */
  mkdir(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  readdir(path: string): Promise<string[]>;
  copyFile(from: string, to: string): Promise<void>;
  /** Recursive; succeeds if the path does not exist. */
  remove(path: string): Promise<void>;
}

export interface Platform {
  fs: Fs;
  openDb(path: string): Promise<Db>;
}

/** Forward slashes work on every platform both Node and Tauri run on. */
export const join = (...parts: string[]): string => parts.join('/').replace(/\/{2,}/g, '/');

export class StorageError extends Error {
  override name = 'StorageError';
}

/** One entity doc could not be decoded; the rest of the world still works. */
export class EntityLoadError extends StorageError {
  override name = 'EntityLoadError';
  constructor(readonly entityId: string, cause: unknown) {
    super(`Entity ${entityId} could not be loaded`, { cause });
  }
}
```

`packages/storage/src/node.ts`:

```ts
import * as fsp from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import type { Platform } from './ports.js';

/** Node implementation of the storage ports (tests, server, CLI). Uses the built-in node:sqlite. */
export const nodePlatform: Platform = {
  fs: {
    mkdir: async (p) => {
      await fsp.mkdir(p, { recursive: true });
    },
    exists: (p) => fsp.access(p).then(() => true, () => false),
    readFile: async (p) => new Uint8Array(await fsp.readFile(p)),
    writeFile: (p, data) => fsp.writeFile(p, data),
    readdir: (p) => fsp.readdir(p),
    copyFile: (from, to) => fsp.copyFile(from, to),
    remove: (p) => fsp.rm(p, { recursive: true, force: true }),
  },
  async openDb(path) {
    const db = new DatabaseSync(path);
    const args = (params: readonly unknown[] = []) => params as SQLInputValue[];
    return {
      exec: async (sql) => {
        db.exec(sql);
      },
      run: async (sql, params) => {
        db.prepare(sql).run(...args(params));
      },
      all: async <T>(sql: string, params?: readonly unknown[]) => db.prepare(sql).all(...args(params)) as T[],
      close: async () => {
        db.close();
      },
    };
  },
};
```

- [ ] **Step 3: Write the failing test**

`packages/storage/test/queue.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { Queue } from '../src/index.js';

describe('Queue', () => {
  it('runs tasks in order even when earlier ones are slower', async () => {
    const q = new Queue();
    const seen: number[] = [];
    q.push(async () => {
      await new Promise((r) => setTimeout(r, 10));
      seen.push(1);
    });
    q.push(async () => {
      seen.push(2);
    });
    await q.flush();
    expect(seen).toEqual([1, 2]);
  });

  it('keeps running after a failure, reports it once on flush and to onError', async () => {
    const reported: unknown[] = [];
    const q = new Queue((e) => reported.push(e));
    const seen: string[] = [];
    q.push(async () => {
      throw new Error('disk full');
    });
    q.push(async () => {
      seen.push('after');
    });
    await expect(q.flush()).rejects.toThrow('disk full');
    expect(seen).toEqual(['after']);
    expect(reported).toHaveLength(1);
    await expect(q.flush()).resolves.toBeUndefined();
  });

  it('idle waits for queued tasks without consuming errors', async () => {
    const q = new Queue();
    let done = false;
    q.push(async () => {
      await new Promise((r) => setTimeout(r, 5));
      done = true;
      throw new Error('boom');
    });
    await q.idle();
    expect(done).toBe(true);
    await expect(q.flush()).rejects.toThrow('boom');
  });
});
```

- [ ] **Step 4: Run and confirm failure**

Run: `pnpm --filter @worldstack/storage exec vitest run test/queue.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 5: Implement**

`packages/storage/src/queue.ts`:

```ts
/** Runs async tasks strictly in order (SQLite writes must not interleave). Errors are kept until the next flush. */
export class Queue {
  #tail: Promise<void> = Promise.resolve();
  #errors: unknown[] = [];

  constructor(private readonly onError: (e: unknown) => void = () => {}) {}

  push(task: () => Promise<void>): void {
    this.#tail = this.#tail.then(task).catch((e: unknown) => {
      this.#errors.push(e);
      this.onError(e);
    });
  }

  /** Resolves when every task queued so far has run, without consuming errors (use before reads). */
  async idle(): Promise<void> {
    await this.#tail;
  }

  /** Resolves when every queued task has run; rejects with the first error since the last flush. */
  async flush(): Promise<void> {
    await this.#tail;
    const [first] = this.#errors.splice(0);
    if (first !== undefined) throw first;
  }
}
```

Set `packages/storage/src/index.ts` to:

```ts
export * from './ports.js';
export * from './queue.js';
```

- [ ] **Step 6: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` **80 passed**, `@worldstack/storage` **3 passed**.

- [ ] **Step 7: Commit**

```bash
git add packages/storage pnpm-lock.yaml
git commit -m "feat(storage): package scaffold, platform ports and write queue"
```

---

### Task 3: SQLite schema and migrations

**Files:**
- Create: `packages/storage/src/migrate.ts`
- Modify: `packages/storage/src/index.ts`
- Test: `packages/storage/test/helpers.ts`
- Test: `packages/storage/test/migrate.test.ts`

`test/helpers.ts` gives each test a temp directory that is deleted afterwards; later tasks reuse it.

- [ ] **Step 1: Write the failing tests**

`packages/storage/test/helpers.ts`:

```ts
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

/** A fresh temp directory, deleted after the test. */
export async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'worldstack-'));
  dirs.push(d);
  return d;
}
```

`packages/storage/test/migrate.test.ts`:

```ts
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
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm --filter @worldstack/storage exec vitest run test/migrate.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`packages/storage/src/migrate.ts`:

```ts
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
```

Set `packages/storage/src/index.ts` to:

```ts
export * from './ports.js';
export * from './migrate.js';
export * from './queue.js';
```

- [ ] **Step 4: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` **80 passed**, `@worldstack/storage` **5 passed**.

- [ ] **Step 5: Commit**

```bash
git add packages/storage
git commit -m "feat(storage): sqlite schema and migrations"
```

---

### Task 4: Doc persistence and compaction

**Files:**
- Create: `packages/storage/src/docstore.ts`
- Modify: `packages/storage/src/index.ts`
- Test: `packages/storage/test/docstore.test.ts`

- [ ] **Step 1: Write the failing test**

`packages/storage/test/docstore.test.ts`:

```ts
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

  it('throws on undecodable data', async () => {
    const { db, store } = await setup();
    await db.run('INSERT INTO updates (doc, data) VALUES (?, ?)', ['d', new Uint8Array([255, 1, 2, 3])]);
    await expect(store.load('d', new Y.Doc())).rejects.toThrow();
  });
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm --filter @worldstack/storage exec vitest run test/docstore.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`packages/storage/src/docstore.ts`:

```ts
import * as Y from 'yjs';
import type { Db } from './ports.js';
import type { Queue } from './queue.js';

/** Origin used when applying stored updates, so they are not written back. */
export const FROM_STORAGE = Symbol('from-storage');

/** Merge a doc's rows into one once it has more than this many. */
export const COMPACT_AFTER = 500;

/** Persists Y.Doc updates as rows in the `updates` table, one row per update. */
export class DocStore {
  constructor(private readonly db: Db, private readonly queue: Queue) {}

  /** Applies every stored update for `name` to `doc`. Throws if the stored data cannot be decoded. */
  async load(name: string, doc: Y.Doc): Promise<number> {
    const rows = await this.db.all<{ data: Uint8Array }>('SELECT data FROM updates WHERE doc = ? ORDER BY id', [name]);
    if (rows.length > 0) Y.applyUpdate(doc, Y.mergeUpdates(rows.map((r) => r.data)), FROM_STORAGE);
    if (rows.length > COMPACT_AFTER) this.compact(name, doc);
    return rows.length;
  }

  /** Persists every future update of `doc`. Returns a function that stops persisting. */
  attach(name: string, doc: Y.Doc): () => void {
    const onUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === FROM_STORAGE) return;
      this.queue.push(() => this.db.run('INSERT INTO updates (doc, data) VALUES (?, ?)', [name, update]));
    };
    doc.on('update', onUpdate);
    return () => doc.off('update', onUpdate);
  }

  /** Writes the doc's full state as one row (used for docs created in memory). */
  saveFull(name: string, doc: Y.Doc): void {
    const state = Y.encodeStateAsUpdate(doc);
    this.queue.push(() => this.db.run('INSERT INTO updates (doc, data) VALUES (?, ?)', [name, state]));
  }

  /** Replaces all rows of `name` with one row holding the full state. Queued after pending writes. */
  compact(name: string, doc: Y.Doc): void {
    this.queue.push(async () => {
      const state = Y.encodeStateAsUpdate(doc);
      await this.db.exec('BEGIN');
      try {
        await this.db.run('DELETE FROM updates WHERE doc = ?', [name]);
        await this.db.run('INSERT INTO updates (doc, data) VALUES (?, ?)', [name, state]);
        await this.db.exec('COMMIT');
      } catch (e) {
        await this.db.exec('ROLLBACK');
        throw e;
      }
    });
  }

  /** Deletes every stored row of `name`. */
  purge(name: string): void {
    this.queue.push(() => this.db.run('DELETE FROM updates WHERE doc = ?', [name]));
  }
}
```

Set `packages/storage/src/index.ts` to:

```ts
export * from './ports.js';
export * from './migrate.js';
export * from './queue.js';
export * from './docstore.js';
```

- [ ] **Step 4: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` **80 passed**, `@worldstack/storage` **9 passed**.

- [ ] **Step 5: Commit**

```bash
git add packages/storage
git commit -m "feat(storage): persist yjs docs as update rows"
```

---

### Task 5: Searchable text

**Files:**
- Create: `packages/storage/src/text.ts`
- Modify: `packages/storage/src/index.ts`
- Test: `packages/storage/test/text.test.ts`

- [ ] **Step 1: Write the failing test**

`packages/storage/test/text.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { addType, createEntity, entityBody, setField } from '@worldstack/core';
import { ftsQuery, plainText, searchableText } from '../src/index.js';

describe('plainText', () => {
  it('joins text from nested blocks and ignores formatting', () => {
    const frag = new Y.Doc().getXmlFragment('body');
    const p = new Y.XmlElement('paragraph');
    const t = new Y.XmlText();
    p.insert(0, [t]);
    const quote = new Y.XmlElement('blockquote');
    const inner = new Y.XmlElement('paragraph');
    inner.insert(0, [new Y.XmlText('Deep')]);
    quote.insert(0, [inner]);
    frag.insert(0, [p, quote]);
    t.insert(0, 'Heir of ');
    t.insert(8, 'Port Sel', { bold: true });
    expect(plainText(frag)).toBe('Heir of Port Sel\nDeep');
  });
});

describe('searchableText', () => {
  it('includes text-like fields and the body, not link ids or image hashes', () => {
    const index = new Y.Doc();
    const place = addType(index, { name: 'Place', icon: '', color: '', fields: [] });
    const t = addType(index, {
      name: 'Character', icon: '', color: '',
      fields: [
        { label: 'Title', kind: 'text' },
        { label: 'Aliases', kind: 'list' },
        { label: 'Home', kind: 'link' },
        { label: 'Portrait', kind: 'image' },
      ],
    });
    const home = createEntity(index, place.id, 'Port Sel').entry;
    const { doc } = createEntity(index, t.id, 'Aria');
    const [title, aliases, link, image] = t.fields.map((f) => f.id) as [string, string, string, string];
    setField(index, doc, title, 'Tide-Reader');
    setField(index, doc, aliases, ['The Drowned Heir', 'Ari']);
    setField(index, doc, link, [home.id]);
    setField(index, doc, image, 'b'.repeat(64));
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText('Keeper of secrets')]);
    entityBody(doc).insert(0, [p]);
    const text = searchableText(index, doc);
    expect(text).toContain('Tide-Reader');
    expect(text).toContain('The Drowned Heir, Ari');
    expect(text).toContain('Keeper of secrets');
    expect(text).not.toContain(home.id);
    expect(text).not.toContain('b'.repeat(64));
  });
});

describe('ftsQuery', () => {
  it('makes every word a quoted prefix term', () => {
    expect(ftsQuery('  port  se ')).toBe('"port"* "se"*');
  });
  it('strips quotes so input cannot break the query', () => {
    expect(ftsQuery('a"b OR "')).toBe('"ab"* "OR"*');
  });
  it('returns null for blank input', () => {
    expect(ftsQuery('   ')).toBeNull();
  });
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm --filter @worldstack/storage exec vitest run test/text.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`packages/storage/src/text.ts`:

```ts
import * as Y from 'yjs';
import { entityBody, entityMeta, getFieldValues, getType } from '@worldstack/core';

/** Plain text of an XML fragment, blocks separated by newlines (for full-text search). */
export function plainText(node: Y.XmlFragment | Y.XmlElement): string {
  const parts: string[] = [];
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlText) {
      const delta = child.toDelta() as { insert?: unknown }[];
      parts.push(delta.map((op) => (typeof op.insert === 'string' ? op.insert : '')).join(''));
    } else if (child instanceof Y.XmlElement) {
      parts.push(plainText(child));
    }
  }
  return parts.join('\n');
}

/** Everything searchable in an entity besides its name: text-like field values and the body. */
export function searchableText(index: Y.Doc, doc: Y.Doc): string {
  const values = getFieldValues(doc);
  const fields = getType(index, entityMeta(doc).typeId)?.fields ?? [];
  const parts: string[] = [];
  for (const f of fields) {
    const v = values[f.id];
    if ((f.kind === 'text' || f.kind === 'date' || f.kind === 'select') && typeof v === 'string') parts.push(v);
    if (f.kind === 'list' && Array.isArray(v)) parts.push(v.join(', '));
  }
  parts.push(plainText(entityBody(doc)));
  return parts.join('\n');
}

/** Turns user input into a safe FTS5 query: every word must match, as a prefix. */
export function ftsQuery(input: string): string | null {
  const terms = input
    .split(/\s+/)
    .map((t) => t.replace(/"/g, ''))
    .filter(Boolean);
  return terms.length ? terms.map((t) => `"${t}"*`).join(' ') : null;
}
```

Set `packages/storage/src/index.ts` to:

```ts
export * from './ports.js';
export * from './migrate.js';
export * from './queue.js';
export * from './docstore.js';
export * from './text.js';
```

- [ ] **Step 4: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` **80 passed**, `@worldstack/storage` **14 passed**.

- [ ] **Step 5: Commit**

```bash
git add packages/storage
git commit -m "feat(storage): searchable text and safe fts queries"
```

---

### Task 6: Snapshot names and retention

**Files:**
- Create: `packages/storage/src/snapshots.ts`
- Modify: `packages/storage/src/index.ts`
- Test: `packages/storage/test/snapshots.test.ts`

Retention: the newest snapshot of each of the 7 most recent days that have one, plus the newest of each of the 4 most recent weeks (weeks start Monday, UTC). Files with other names are never deleted.

- [ ] **Step 1: Write the failing test**

`packages/storage/test/snapshots.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { snapshotName, snapshotTime, snapshotsToKeep } from '../src/index.js';

const DAY = 86_400_000;

describe('snapshot names', () => {
  it('round-trips a timestamp', () => {
    const at = new Date('2026-12-14T10:30:05.123Z');
    expect(snapshotName(at)).toBe('2026-12-14T10-30-05-123Z.sqlite');
    expect(snapshotTime(snapshotName(at))).toEqual(at);
    expect(snapshotTime('notes.txt')).toBeUndefined();
  });
});

describe('snapshotsToKeep', () => {
  it('keeps the newest per day for 7 days plus the newest per week for 4 weeks', () => {
    const now = new Date('2026-12-14T12:00:00Z').getTime(); // a Monday
    const names: string[] = [];
    for (let d = 0; d < 60; d++) {
      names.push(snapshotName(new Date(now - d * DAY)));
      names.push(snapshotName(new Date(now - d * DAY - 3_600_000))); // an older one the same day
    }
    const keep = snapshotsToKeep(names);
    const days = [...keep].map((n) => snapshotTime(n)!.toISOString().slice(0, 10)).sort();
    // 7 most recent days, plus the newest of the 4 most recent weeks (3 earlier weeks beyond this one)
    expect(days).toEqual([
      '2026-11-29', '2026-12-06', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14',
    ].sort());
    expect(keep.size).toBe(9);
    for (const n of keep) expect(snapshotTime(n)!.getUTCHours()).toBe(12); // never the older same-day copy
  });

  it('keeps everything when there are few snapshots, and never deletes unknown files', () => {
    const names = [snapshotName(new Date('2026-12-14T00:00:00Z')), 'manual-backup.sqlite'];
    expect(snapshotsToKeep(names)).toEqual(new Set(names));
  });
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm --filter @worldstack/storage exec vitest run test/snapshots.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`packages/storage/src/snapshots.ts`:

```ts
/** Snapshot file names are UTC timestamps, e.g. 2026-12-14T10-30-00-000Z.sqlite, so they sort by time. */
export function snapshotName(at: Date): string {
  return `${at.toISOString().replace(/:/g, '-').replace('.', '-')}.sqlite`;
}

export function snapshotTime(name: string): Date | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.sqlite$/.exec(name);
  return m ? new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : undefined;
}

const dayKey = (d: Date) => d.toISOString().slice(0, 10);
/** Monday (UTC) of the date's week. */
const weekKey = (d: Date) => dayKey(new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86_400_000));

/**
 * Retention: the newest snapshot of each of the 7 most recent days that have one,
 * plus the newest of each of the 4 most recent weeks that have one. Unparseable names are kept.
 */
export function snapshotsToKeep(names: readonly string[]): Set<string> {
  const dated = names
    .map((name) => ({ name, at: snapshotTime(name) }))
    .filter((s): s is { name: string; at: Date } => s.at !== undefined)
    .sort((a, b) => b.at.getTime() - a.at.getTime());
  const keep = new Set(names.filter((n) => snapshotTime(n) === undefined));
  const newestPer = (key: (d: Date) => string, count: number) => {
    const seen = new Set<string>();
    for (const s of dated) {
      const k = key(s.at);
      if (seen.has(k)) continue;
      seen.add(k);
      keep.add(s.name);
      if (seen.size === count) break;
    }
  };
  newestPer(dayKey, 7);
  newestPer(weekKey, 4);
  return keep;
}
```

Set `packages/storage/src/index.ts` to:

```ts
export * from './ports.js';
export * from './migrate.js';
export * from './queue.js';
export * from './docstore.js';
export * from './text.js';
export * from './snapshots.js';
```

- [ ] **Step 4: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` **80 passed**, `@worldstack/storage` **17 passed**.

- [ ] **Step 5: Commit**

```bash
git add packages/storage
git commit -m "feat(storage): snapshot naming and retention rule"
```

---

### Task 7: WorldStore

**Files:**
- Create: `packages/storage/src/world-store.ts`
- Modify: `packages/storage/src/index.ts`
- Test: `packages/storage/test/world-store.test.ts`

The public API the app uses. Key behaviours, all tested:

- `create` / `open` / `restoreSnapshot` (restore copies a snapshot plus assets into a new folder and gives it a new world id; the source is untouched). `open` takes and prunes a snapshot unless `snapshotOnOpen: false`.
- Entity docs load on demand, wait for pending writes first (`queue.idle()`), and a corrupt doc throws `EntityLoadError` without affecting others.
- Every entity change re-syncs the index entry (`core.syncEntry`) and rebuilds that entity's links and search rows in one transaction.
- Trash keeps the doc; restore re-adds the entry with `core.restoreEntry`; purge deletes the stored rows permanently.
- Writes are refused when the world is read-only (newer schema).

- [ ] **Step 1: Write the failing test**

`packages/storage/test/world-store.test.ts`:

```ts
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  SCHEMA_VERSION, addType, entityBody, entityMeta, getEntry, getWorldMeta, listEntries, setField,
} from '@worldstack/core';
import { EntityLoadError, StorageError, WorldStore } from '../src/index.js';
import { nodePlatform } from '../src/node.js';
import { tempDir } from './helpers.js';

const quiet = { snapshotOnOpen: false };

async function newWorld(dir?: string) {
  const d = dir ?? (await tempDir());
  const world = await WorldStore.create(d, { name: 'Ashfall' }, nodePlatform);
  const place = addType(world.index, { name: 'Location', icon: '', color: '', fields: [] });
  const person = addType(world.index, {
    name: 'Character', icon: '', color: '',
    fields: [{ label: 'Home', kind: 'link' }, { label: 'Title', kind: 'text' }],
  });
  return { dir: d, world, place, person };
}

function write(doc: Y.Doc, text: string, mentionId?: string): void {
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(text)]);
  if (mentionId) {
    const m = new Y.XmlElement('mention');
    m.setAttribute('entityId', mentionId);
    p.insert(1, [m]);
  }
  entityBody(doc).insert(entityBody(doc).length, [p]);
}

describe('WorldStore lifecycle', () => {
  it('creates a world and reopens it with index and entities intact', async () => {
    const { dir, world, person } = await newWorld();
    const aria = await world.createEntity(person.id, 'Aria Varn');
    setField(world.index, aria, person.fields[1]!.id, 'Tide-Reader');
    write(aria, 'Heir of the drowned estates.');
    const id = entityMeta(aria).id;
    await world.close();

    const again = await WorldStore.open(dir, nodePlatform, quiet);
    expect(getWorldMeta(again.index).name).toBe('Ashfall');
    expect(listEntries(again.index).map((e) => e.name)).toEqual(['Aria Varn']);
    const doc = await again.entity(id);
    expect(entityBody(doc).toString()).toContain('Heir of the drowned estates.');
    await again.close();
  });

  it('refuses to create over an existing world or open a folder without one', async () => {
    const { dir, world } = await newWorld();
    await world.close();
    await expect(WorldStore.create(dir, { name: 'Again' }, nodePlatform)).rejects.toThrow(StorageError);
    await expect(WorldStore.open(await tempDir(), nodePlatform)).rejects.toThrow('No world');
  });

  it('returns the same loaded doc, and reloads after release', async () => {
    const { world, person } = await newWorld();
    const id = entityMeta(await world.createEntity(person.id, 'Aria')).id;
    expect(await world.entity(id)).toBe(await world.entity(id));
    const before = await world.entity(id);
    world.releaseEntity(id);
    const after = await world.entity(id);
    expect(after).not.toBe(before);
    expect(entityMeta(after).name).toBe('Aria');
    await world.close();
  });

  it('opens a world from a newer schema read-only', async () => {
    const { dir, world, person } = await newWorld();
    world.index.getMap('meta').set('schemaVersion', SCHEMA_VERSION + 1);
    await world.close();
    const again = await WorldStore.open(dir, nodePlatform, quiet);
    expect(again.access).toBe('readonly');
    await expect(again.createEntity(person.id, 'Nope')).rejects.toThrow('update to edit');
    await again.close();
  });
});

describe('search and backlinks', () => {
  it('finds entities by name, field text and body, ignoring accents', async () => {
    const { world, person } = await newWorld();
    const aria = await world.createEntity(person.id, 'Aria Varn');
    setField(world.index, aria, person.fields[1]!.id, 'Tide-Reader');
    write(aria, 'She was born in Port Sél.');
    await world.createEntity(person.id, 'Corin Hale');
    expect((await world.search('aria')).map((h) => h.name)).toEqual(['Aria Varn']);
    expect((await world.search('tide')).map((h) => h.name)).toEqual(['Aria Varn']);
    const [hit] = await world.search('port sel');
    expect(hit?.snippet).toContain('[Sél]');
    expect(await world.search('')).toEqual([]);
    expect(await world.search('nobody')).toEqual([]);
    await world.close();
  });

  it('tracks backlinks from link fields and mentions, and updates them on edit', async () => {
    const { world, place, person } = await newWorld();
    const portSel = await world.createEntity(place.id, 'Port Sel');
    const portId = entityMeta(portSel).id;
    const aria = await world.createEntity(person.id, 'Aria');
    const corin = await world.createEntity(person.id, 'Corin');
    setField(world.index, aria, person.fields[0]!.id, [portId]);
    write(corin, 'Sails from ', portId);
    expect(await world.backlinks(portId)).toEqual([entityMeta(aria).id, entityMeta(corin).id].sort());
    setField(world.index, aria, person.fields[0]!.id, null);
    expect(await world.backlinks(portId)).toEqual([entityMeta(corin).id]);
    await world.close();
  });

  it('keeps the index name in step when the entity doc is renamed directly (e.g. by a remote update)', async () => {
    const { world, person } = await newWorld();
    const aria = await world.createEntity(person.id, 'Aria');
    aria.getMap('meta').set('name', 'Aria Varn');
    await world.flush();
    expect(getEntry(world.index, entityMeta(aria).id)?.name).toBe('Aria Varn');
    expect((await world.search('varn')).map((h) => h.name)).toEqual(['Aria Varn']);
    await world.close();
  });
});

describe('trash', () => {
  it('trashes, restores and purges an entity', async () => {
    const { world, person } = await newWorld();
    const id = entityMeta(await world.createEntity(person.id, 'Aria')).id;
    await world.trashEntity(id);
    expect(getEntry(world.index, id)).toBeUndefined();
    expect(await world.search('aria')).toEqual([]);
    expect((await world.listTrash()).map((t) => t.name)).toEqual(['Aria']);

    await world.restoreEntity(id);
    expect(getEntry(world.index, id)?.name).toBe('Aria');
    expect(await world.listTrash()).toEqual([]);
    expect((await world.search('aria')).map((h) => h.id)).toEqual([id]);

    await expect(world.purgeEntity(id)).rejects.toThrow('Only trashed');
    await world.trashEntity(id);
    await world.purgeEntity(id);
    expect(await world.listTrash()).toEqual([]);
    await expect(world.entity(id)).rejects.toThrow(EntityLoadError);
    await world.close();
  });
});

describe('corrupt data', () => {
  it('fails only the corrupt entity', async () => {
    const { dir, world, person } = await newWorld();
    const good = entityMeta(await world.createEntity(person.id, 'Good')).id;
    const bad = entityMeta(await world.createEntity(person.id, 'Bad')).id;
    await world.close();
    const db = await nodePlatform.openDb(join(dir, '.worldstack', 'world.sqlite'));
    await db.run('UPDATE updates SET data = ? WHERE doc = ?', [new Uint8Array([255, 0, 1]), `entity/${bad}`]);
    await db.close();

    const again = await WorldStore.open(dir, nodePlatform, quiet);
    await expect(again.entity(bad)).rejects.toBeInstanceOf(EntityLoadError);
    expect(entityMeta(await again.entity(good)).name).toBe('Good');
    const { docs, failed } = await again.entityDocsOfType(person.id);
    expect(docs.map((d) => entityMeta(d).name)).toEqual(['Good']);
    expect(failed.map((f) => f.entityId)).toEqual([bad]);
    await again.close();
  });
});

describe('assets', () => {
  it('stores each content once under its sha256', async () => {
    const { dir, world } = await newWorld();
    const bytes = new TextEncoder().encode('not really a png');
    const h1 = await world.putAsset(bytes, 'png');
    const h2 = await world.putAsset(bytes, 'png');
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(await world.assetPath(h1)).toBe(join(dir, '.worldstack', 'assets', `${h1}.png`));
    expect(await readdir(join(dir, '.worldstack', 'assets'))).toEqual([`${h1}.png`]);
    expect(await world.assetPath('0'.repeat(64))).toBeUndefined();
    await expect(world.putAsset(bytes, '../x')).rejects.toThrow('Bad asset extension');
    await world.close();
  });
});

describe('snapshots', () => {
  it('snapshots on open and restores a snapshot as a new world', async () => {
    const { dir, world, person } = await newWorld();
    await world.createEntity(person.id, 'Aria');
    const hash = await world.putAsset(new Uint8Array([1, 2, 3]), 'png');
    const originalId = getWorldMeta(world.index).id;
    await world.close();

    const opened = await WorldStore.open(dir, nodePlatform);
    const [snap] = await opened.listSnapshots();
    expect(snap).toMatch(/\.sqlite$/);
    await opened.createEntity(person.id, 'Added after the snapshot');
    await opened.close();

    const target = await tempDir();
    const restored = await WorldStore.restoreSnapshot(dir, snap!, target, nodePlatform);
    const meta = getWorldMeta(restored.index);
    expect(meta.id).not.toBe(originalId);
    expect(meta.name).toBe('Ashfall (restored)');
    expect(listEntries(restored.index).map((e) => e.name)).toEqual(['Aria']);
    expect(await restored.assetPath(hash)).toBe(join(target, '.worldstack', 'assets', `${hash}.png`));
    await restored.close();

    const original = await WorldStore.open(dir, nodePlatform, quiet);
    expect(getWorldMeta(original.index).id).toBe(originalId);
    expect(listEntries(original.index)).toHaveLength(2);
    await original.close();
  });

  it('prunes snapshots outside the retention policy', async () => {
    const { world } = await newWorld();
    const base = new Date('2026-12-14T12:00:00Z').getTime();
    for (let d = 0; d < 40; d++) await world.snapshot(new Date(base - d * 86_400_000));
    const removed = await world.pruneSnapshots();
    expect(removed.length).toBeGreaterThan(0);
    expect((await world.listSnapshots()).length).toBe(40 - removed.length);
    expect((await world.listSnapshots()).length).toBeLessThanOrEqual(11);
    await world.close();
  });
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm --filter @worldstack/storage exec vitest run test/world-store.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`packages/storage/src/world-store.ts`:

```ts
import * as Y from 'yjs';
import {
  createEntity, entityMeta, extractLinks, forkWorld, getEntry, getWorldMeta, initWorld, listEntries, removeEntity,
  restoreEntry, syncEntry, worldAccess,
} from '@worldstack/core';
import { DocStore, FROM_STORAGE } from './docstore.js';
import { migrate } from './migrate.js';
import { EntityLoadError, StorageError, join } from './ports.js';
import type { Db, Platform } from './ports.js';
import { Queue } from './queue.js';
import { snapshotName, snapshotsToKeep } from './snapshots.js';
import { ftsQuery, searchableText } from './text.js';

export interface SearchHit {
  id: string;
  name: string;
  snippet: string;
}

export interface TrashItem {
  id: string;
  typeId: string;
  name: string;
  deletedAt: number;
}

export interface OpenOptions {
  /** Called for every failed background write, in addition to `flush()` rejecting. */
  onError?: (e: unknown) => void;
  /** Take and prune a snapshot when opening (default true). */
  snapshotOnOpen?: boolean;
}

const INDEX = 'index';
const entityDocName = (id: string) => `entity/${id}`;
const internal = (dir: string) => join(dir, '.worldstack');

/**
 * One world folder on disk: `.worldstack/world.sqlite` (Yjs updates, search, links, trash),
 * `.worldstack/assets/`, `.worldstack/snapshots/`. Loads the index doc eagerly and entity docs on demand.
 */
export class WorldStore {
  readonly #docs = new Map<string, { doc: Y.Doc; detach: () => void }>();
  readonly #reindexPending = new Set<string>();

  private constructor(
    readonly dir: string,
    readonly index: Y.Doc,
    private readonly platform: Platform,
    private readonly db: Db,
    private readonly queue: Queue,
    private readonly store: DocStore,
    private readonly detachIndex: () => void,
  ) {}

  /** Creates a new, empty world in `dir` (which must not already contain one). */
  static async create(dir: string, opts: { name: string; description?: string }, platform: Platform, options: OpenOptions = {}): Promise<WorldStore> {
    if (await platform.fs.exists(join(internal(dir), 'world.sqlite'))) throw new StorageError(`A world already exists in ${dir}`);
    const world = await WorldStore.#openDb(dir, platform, options);
    initWorld(world.index, opts);
    return world;
  }

  /** Opens an existing world folder. */
  static async open(dir: string, platform: Platform, options: OpenOptions = {}): Promise<WorldStore> {
    if (!(await platform.fs.exists(join(internal(dir), 'world.sqlite')))) throw new StorageError(`No world in ${dir}`);
    const world = await WorldStore.#openDb(dir, platform, options);
    getWorldMeta(world.index); // throws if the index is missing or empty
    if (options.snapshotOnOpen ?? true) {
      await world.snapshot();
      await world.pruneSnapshots();
    }
    return world;
  }

  /** Copies a snapshot into `newDir` as a separate world with a new id. Never touches the source world. */
  static async restoreSnapshot(sourceDir: string, snapshot: string, newDir: string, platform: Platform, options: OpenOptions = {}): Promise<WorldStore> {
    const { fs } = platform;
    if (await fs.exists(join(internal(newDir), 'world.sqlite'))) throw new StorageError(`A world already exists in ${newDir}`);
    await fs.mkdir(join(internal(newDir), 'assets'));
    await fs.copyFile(join(internal(sourceDir), 'snapshots', snapshot), join(internal(newDir), 'world.sqlite'));
    const assetsDir = join(internal(sourceDir), 'assets');
    if (await fs.exists(assetsDir)) {
      for (const f of await fs.readdir(assetsDir)) await fs.copyFile(join(assetsDir, f), join(internal(newDir), 'assets', f));
    }
    const world = await WorldStore.open(newDir, platform, { ...options, snapshotOnOpen: false });
    forkWorld(world.index, `${getWorldMeta(world.index).name} (restored)`);
    return world;
  }

  static async #openDb(dir: string, platform: Platform, options: OpenOptions): Promise<WorldStore> {
    await platform.fs.mkdir(join(internal(dir), 'assets'));
    await platform.fs.mkdir(join(internal(dir), 'snapshots'));
    const db = await platform.openDb(join(internal(dir), 'world.sqlite'));
    await migrate(db);
    const queue = new Queue(options.onError);
    const store = new DocStore(db, queue);
    const index = new Y.Doc();
    await store.load(INDEX, index);
    const detach = store.attach(INDEX, index);
    return new WorldStore(dir, index, platform, db, queue, store, detach);
  }

  get access(): 'readwrite' | 'readonly' {
    return worldAccess(this.index);
  }

  #assertWritable(): void {
    if (this.access === 'readonly') throw new StorageError('This world was saved by a newer WorldStack; update to edit it');
  }

  /** Loads (or returns the already-loaded) entity doc. Throws EntityLoadError if its data is corrupt. */
  async entity(id: string): Promise<Y.Doc> {
    const open = this.#docs.get(id);
    if (open) return open.doc;
    await this.queue.idle(); // a just-created or just-edited doc may still be waiting to be written
    const raced = this.#docs.get(id);
    if (raced) return raced.doc;
    const doc = new Y.Doc();
    try {
      const rows = await this.store.load(entityDocName(id), doc);
      if (rows === 0) throw new StorageError('No stored data');
      entityMeta(doc);
    } catch (e) {
      doc.destroy();
      throw new EntityLoadError(id, e);
    }
    this.#track(id, doc);
    return doc;
  }

  #track(id: string, doc: Y.Doc): void {
    const detachStore = this.store.attach(entityDocName(id), doc);
    const onUpdate = (_u: Uint8Array, origin: unknown) => {
      if (origin !== FROM_STORAGE) this.#scheduleReindex(id, doc);
    };
    doc.on('update', onUpdate);
    this.#docs.set(id, {
      doc,
      detach: () => {
        detachStore();
        doc.off('update', onUpdate);
      },
    });
  }

  /** Creates an entity of `typeId`, persists it and indexes it. */
  async createEntity(typeId: string, name: string): Promise<Y.Doc> {
    this.#assertWritable();
    const { entry, doc } = createEntity(this.index, typeId, name);
    this.store.saveFull(entityDocName(entry.id), doc);
    this.#track(entry.id, doc);
    this.#scheduleReindex(entry.id, doc);
    return doc;
  }

  /** Stops tracking a loaded entity doc and frees its memory. Pending writes still complete. */
  releaseEntity(id: string): void {
    const open = this.#docs.get(id);
    if (!open) return;
    open.detach();
    open.doc.destroy();
    this.#docs.delete(id);
  }

  /** Loads every entity doc of a type (e.g. for core's changeFieldKind). Corrupt docs are skipped and reported. */
  async entityDocsOfType(typeId: string): Promise<{ docs: Y.Doc[]; failed: EntityLoadError[] }> {
    const docs: Y.Doc[] = [];
    const failed: EntityLoadError[] = [];
    for (const e of listEntries(this.index, typeId)) {
      try {
        docs.push(await this.entity(e.id));
      } catch (err) {
        if (err instanceof EntityLoadError) failed.push(err);
        else throw err;
      }
    }
    return { docs, failed };
  }

  #scheduleReindex(id: string, doc: Y.Doc): void {
    if (this.#reindexPending.has(id)) return;
    this.#reindexPending.add(id);
    this.queue.push(async () => {
      this.#reindexPending.delete(id);
      if (!getEntry(this.index, id)) return; // trashed meanwhile
      if (this.access === 'readwrite') syncEntry(this.index, doc);
      const { name } = entityMeta(doc);
      await this.db.exec('BEGIN');
      try {
        await this.db.run('DELETE FROM links WHERE src = ?', [id]);
        for (const dst of extractLinks(this.index, doc)) await this.db.run('INSERT INTO links (src, dst) VALUES (?, ?)', [id, dst]);
        await this.db.run('DELETE FROM search WHERE id = ?', [id]);
        await this.db.run('INSERT INTO search (id, name, body) VALUES (?, ?, ?)', [id, name, searchableText(this.index, doc)]);
        await this.db.exec('COMMIT');
      } catch (e) {
        await this.db.exec('ROLLBACK');
        throw e;
      }
    });
  }

  /** Full-text search over names, text fields and bodies. Every word must match as a prefix. */
  async search(input: string, limit = 20): Promise<SearchHit[]> {
    const q = ftsQuery(input);
    if (!q) return [];
    await this.flush();
    return this.db.all<SearchHit>(
      `SELECT id, name, snippet(search, 2, '[', ']', '…', 8) AS snippet FROM search WHERE search MATCH ? ORDER BY rank LIMIT ?`,
      [q, limit],
    );
  }

  /** Ids of entities that link to or mention `id`. */
  async backlinks(id: string): Promise<string[]> {
    await this.flush();
    const rows = await this.db.all<{ src: string }>('SELECT src FROM links WHERE dst = ? ORDER BY src', [id]);
    return rows.map((r) => r.src);
  }

  /** Removes the entity from the index into the trash. Its doc is kept so it can be restored. */
  async trashEntity(id: string): Promise<void> {
    this.#assertWritable();
    const entry = getEntry(this.index, id);
    if (!entry) throw new StorageError(`No entity ${id}`);
    removeEntity(this.index, id);
    this.releaseEntity(id);
    this.queue.push(async () => {
      await this.db.run('INSERT OR REPLACE INTO trash (id, type_id, name, deleted_at) VALUES (?, ?, ?, ?)', [id, entry.typeId, entry.name, Date.now()]);
      await this.db.run('DELETE FROM links WHERE src = ?', [id]);
      await this.db.run('DELETE FROM search WHERE id = ?', [id]);
    });
    await this.flush();
  }

  async listTrash(): Promise<TrashItem[]> {
    await this.flush();
    return this.db.all<TrashItem>('SELECT id, type_id AS typeId, name, deleted_at AS deletedAt FROM trash ORDER BY deleted_at DESC');
  }

  async restoreEntity(id: string): Promise<Y.Doc> {
    this.#assertWritable();
    const doc = await this.entity(id);
    restoreEntry(this.index, doc);
    this.queue.push(() => this.db.run('DELETE FROM trash WHERE id = ?', [id]));
    this.#scheduleReindex(id, doc);
    await this.flush();
    return doc;
  }

  /** Permanently deletes a trashed entity's stored data. Cannot be undone. */
  async purgeEntity(id: string): Promise<void> {
    this.#assertWritable();
    if (getEntry(this.index, id)) throw new StorageError('Only trashed entities can be purged');
    this.releaseEntity(id);
    this.store.purge(entityDocName(id));
    this.queue.push(() => this.db.run('DELETE FROM trash WHERE id = ?', [id]));
    await this.flush();
  }

  /** Stores bytes once under their sha256 and returns the hash (the value image fields hold). */
  async putAsset(bytes: Uint8Array, ext: string): Promise<string> {
    if (!/^[a-z0-9]{1,8}$/.test(ext)) throw new StorageError(`Bad asset extension: ${ext}`);
    const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
    const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const path = join(internal(this.dir), 'assets', `${hash}.${ext}`);
    if (!(await this.platform.fs.exists(path))) await this.platform.fs.writeFile(path, bytes);
    this.queue.push(() => this.db.run('INSERT OR IGNORE INTO assets (hash, ext, size) VALUES (?, ?, ?)', [hash, ext, bytes.length]));
    await this.flush();
    return hash;
  }

  /** Absolute path of a stored asset, or undefined if this world doesn't have it. */
  async assetPath(hash: string): Promise<string | undefined> {
    const [row] = await this.db.all<{ ext: string }>('SELECT ext FROM assets WHERE hash = ?', [hash]);
    return row ? join(internal(this.dir), 'assets', `${hash}.${row.ext}`) : undefined;
  }

  /** Writes a consistent copy of world.sqlite into `.worldstack/snapshots/` and returns its file name. */
  async snapshot(at: Date = new Date()): Promise<string> {
    await this.flush();
    const name = snapshotName(at);
    const path = join(internal(this.dir), 'snapshots', name);
    await this.db.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
    return name;
  }

  async listSnapshots(): Promise<string[]> {
    const files = await this.platform.fs.readdir(join(internal(this.dir), 'snapshots'));
    return files.filter((f) => f.endsWith('.sqlite')).sort();
  }

  /** Deletes snapshots outside the retention policy (7 daily + 4 weekly). */
  async pruneSnapshots(): Promise<string[]> {
    const names = await this.listSnapshots();
    const keep = snapshotsToKeep(names);
    const removed = names.filter((n) => !keep.has(n));
    for (const n of removed) await this.platform.fs.remove(join(internal(this.dir), 'snapshots', n));
    return removed;
  }

  /** Waits for all pending writes; rejects with the first failed write since the last flush. */
  flush(): Promise<void> {
    return this.queue.flush();
  }

  async close(): Promise<void> {
    for (const id of [...this.#docs.keys()]) this.releaseEntity(id);
    this.detachIndex();
    await this.flush();
    await this.db.close();
    this.index.destroy();
  }
}
```

Set `packages/storage/src/index.ts` to:

```ts
export * from './ports.js';
export * from './migrate.js';
export * from './queue.js';
export * from './docstore.js';
export * from './text.js';
export * from './snapshots.js';
export * from './world-store.js';
```

- [ ] **Step 4: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` **80 passed**, `@worldstack/storage` **29 passed**.

- [ ] **Step 5: Commit**

```bash
git add packages/storage
git commit -m "feat(storage): world store with search, backlinks, trash, assets and snapshots"
```

---

## Done when

> Post-review fixes (see `git log` on `feat/plan-2-storage`) reworked parts of this plan's code: failed writes keep their bytes and are retried (`DocStore` heal, `WorldStore.health`), concurrent loads share one doc, `syncEntry` runs synchronously, read-only worlds never persist, assets are written atomically, the DB holds an exclusive lock with `synchronous = FULL`, explicit writes use `Queue.run`, and indexing/assets moved to `indexer.ts`/`assets.ts`. `Fs` gained `rename` and `size`. The code in the tasks above is the pre-review version; final count is storage 68 tests.

- `pnpm typecheck && pnpm test` is clean: `@worldstack/core` 80 passed, `@worldstack/storage` 29 passed (68 after review fixes).
- CI is green on the PR.

## Deliberately not in this plan

- Tauri adapter for `Db`/`Fs` (plan 4) and the FTS5 check that goes with it.
- The daily snapshot timer: `open()` covers "on launch"; the running app (plan 4) calls `snapshot()` + `pruneSnapshots()` once a day.
- Markdown mirror and file watching (plan 5).
- Sync: `WorldStore` exposes plain `Y.Doc`s, so plan 3's sync client attaches providers to the same docs; remote updates trigger the same re-indexing.
- GM docs (`entity/<id>/gm`, `gm-index`) and per-player docs: stored the same way once plan 3/7 define them (doc names are free-form strings).
- Asset garbage collection (assets are never deleted yet).
