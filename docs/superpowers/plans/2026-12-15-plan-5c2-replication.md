# Plan 5c.2 — Replication, transfers and assets

**Goal** — Connect WorldStore to a signed-in server and replicate the documents and assets the account can access.

**Starting point** — Apply [5c.1](2026-12-15-plan-5c1-sessions.md) first. The session implementation is commit 7d70597 on the feature branch.

## Task 1 — Persist updates and authorize asset transfers

- [ ] Apply the following patch, including the updated migration test.
- [ ] Run `pnpm --filter @worldstack/server typecheck` and `pnpm --filter @worldstack/server test`. Expect 104 server tests.
- [ ] Commit as `feat: persist sync metadata and authorize world assets`.

```diff
diff --git a/apps/server/src/app.ts b/apps/server/src/app.ts
index f39341a..71b7ead 100644
--- a/apps/server/src/app.ts
+++ b/apps/server/src/app.ts
@@ -1,4 +1,4 @@
-import { randomUUID } from 'node:crypto';
+import { createHash, randomUUID } from 'node:crypto';
 import { Hono } from 'hono';
 import { bodyLimit } from 'hono/body-limit';
 import { HTTPException } from 'hono/http-exception';
@@ -19,6 +19,8 @@ export interface User {
 }

 export interface ServerOptions {
+  extraDocs?: (world: string, user: string, role: Role) => Promise<string[]>;
+  publicImage?: (world: string, entity: string, hash: string) => Promise<boolean>;
   /** The server database (one connection; run migrateServer first). */
   db: Db;
   /** Base URL people open, used to build invite links. */
@@ -63,7 +65,7 @@ const REUSE_GRACE_MS = 30_000;
 const SESSION_MAX_MS = 90 * 86_400_000;

 type Env = { Variables: { user: User } };
-const fail = (c: Context, status: 400 | 401 | 403 | 404 | 409 | 410 | 429, error: string) => c.json({ error }, status);
+const fail = (c: Context, status: 400 | 401 | 403 | 404 | 409 | 410 | 415 | 429, error: string) => c.json({ error }, status);

 /** Ends the request with `{ error }`; safe inside tx() (the transaction rolls back). */
 const stop = (status: 400 | 403 | 404 | 409 | 410, error: string): never => {
@@ -167,16 +169,19 @@ export function createApp(opts: ServerOptions): Hono<Env> {
   }

   const app = new Hono<Env>();
-  // Requests here are small JSON; anything bigger is a mistake or an attack.
-  app.use('/api/*', bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'Request too large' }, 413) }));
+  const small = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'Request too large' }, 413) });
   // bodies must be JSON (keeps out cross-site form and text/plain posts); bodyless POSTs like logout need no header
   app.use('/api/*', async (c, next) => {
+    if (c.req.method === 'PUT' && /^\/api\/worlds\/[^/]+\/assets\/[a-f0-9]{64}$/.test(c.req.path)) {
+      if (c.req.header('content-type') !== 'application/octet-stream') return fail(c, 415, 'Expected binary asset');
+      return next();
+    }
     const writes = c.req.method === 'POST' || c.req.method === 'PUT';
     const hasBody = Number(c.req.header('content-length') ?? 0) > 0 || c.req.header('transfer-encoding') !== undefined;
     if (writes && hasBody && !/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')) {
       return c.json({ error: 'Send JSON (Content-Type: application/json)' }, 415);
     }
-    await next();
+    return small(c, next);
   });

   app.onError((err, c) => {
@@ -441,6 +446,65 @@ export function createApp(opts: ServerOptions): Hono<Env> {
     return c.json({ notesShared });
   });

+  authed.get('/worlds/:id/sync', async c => {
+    const id = c.req.param('id'), user = c.get('user').id;
+    const role = await run(() => requireRole(id, user));
+    const extra = await opts.extraDocs?.(id, user, role) ?? [];
+    if (await run(() => requireRole(id, user)) !== role) return fail(c, 403, 'Access changed');
+    return c.json({ role, extra });
+  });
+
+  const library = async (id: string, user: string) => {
+    const role = await requireRole(id, user);
+    if (role !== 'gm' && role !== 'owner') stop(403, 'Only GMs can manage assets');
+  };
+  authed.get('/worlds/:id/assets', async c => {
+    const id = c.req.param('id');
+    return c.json(await run(async () => {
+      await library(id, c.get('user').id);
+      return db.all('SELECT hash FROM assets WHERE world_id = ?', [id]);
+    }));
+  });
+
+  authed.put('/worlds/:id/assets/:hash', async (c, next) => {
+    await run(() => library(c.req.param('id'), c.get('user').id));
+    return bodyLimit({ maxSize: 16 * 1024 * 1024 })(c, next);
+  }, async c => {
+    const { id, hash } = c.req.param();
+    const ext = c.req.header('x-asset-extension') ?? '';
+    if (c.req.header('content-type') !== 'application/octet-stream') return fail(c, 415, 'Expected binary asset');
+    if (!/^[a-z0-9]{1,8}$/.test(ext)) return fail(c, 400, 'Invalid extension');
+    const data = new Uint8Array(await c.req.arrayBuffer());
+    if (createHash('sha256').update(data).digest('hex') !== hash) return fail(c, 400, 'Asset hash mismatch');
+    await run(async () => {
+      const active = await lookupAccessToken(db, c.req.header('authorization')!.slice(7), now());
+      if (active?.id !== c.get('user').id) return stop(403, 'Session ended');
+      await library(id, active.id);
+      await db.run('INSERT OR IGNORE INTO assets(world_id,hash,ext,data) VALUES(?,?,?,?)', [id, hash, ext, data]);
+    });
+    return c.body(null, 204);
+  });
+
+  authed.get('/worlds/:id/assets/:hash', async c => {
+    const { id, hash } = c.req.param();
+    const user = c.get('user').id;
+    if (!/^[0-9a-f]{64}$/.test(hash)) return fail(c, 404, 'No such asset');
+    const role = await run(() => requireRole(id, user));
+    const entity = c.req.query('entity');
+    const privileged = role === 'owner' || role === 'gm';
+    if (!privileged && (!entity || !WORLD_ID.test(entity) || !await opts.publicImage?.(id, entity, hash)))
+      return fail(c, 404, 'No such asset');
+    const row = await run(async () => {
+      if (await requireRole(id, user) !== role) return undefined;
+      return one<{ data: Uint8Array; ext: string }>('SELECT data,ext FROM assets WHERE world_id=? AND hash=?', [id, hash]);
+    });
+    if (!row) return fail(c, 404, 'No such asset');
+    return c.body(row.data as Uint8Array<ArrayBuffer>, 200, {
+      'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment',
+      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'X-Asset-Extension': row.ext,
+    });
+  });
+
   app.route('/api', authed);
   return app;
 }
diff --git a/apps/server/src/db.ts b/apps/server/src/db.ts
index 6094f8d..059b3ba 100644
--- a/apps/server/src/db.ts
+++ b/apps/server/src/db.ts
@@ -1,7 +1,7 @@
 import type { Db } from '@worldstack/storage';

 /** Bump with a new step below whenever the server's SQLite layout changes. */
-export const SERVER_DB_VERSION = 2;
+export const SERVER_DB_VERSION = 3;

 const V1 = `
 CREATE TABLE users (
@@ -52,8 +52,13 @@ CREATE TABLE removed (
 /** "GM can read my notes" (features spec §B), off by default. */
 const V2 = `ALTER TABLE members ADD COLUMN notes_shared INTEGER NOT NULL DEFAULT 0;`;

+const V3 = `CREATE TABLE assets (
+  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
+  hash TEXT NOT NULL, ext TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(world_id, hash)
+)`;
+
 /** STEPS[v] upgrades layout v to v + 1. */
-const STEPS = [V1, V2];
+const STEPS = [V1, V2, V3];

 /** Prepares the server database connection and brings its layout up to SERVER_DB_VERSION. */
 export async function migrateServer(db: Db): Promise<void> {
diff --git a/apps/server/src/server.ts b/apps/server/src/server.ts
index 99970d5..d6d1ed2 100644
--- a/apps/server/src/server.ts
+++ b/apps/server/src/server.ts
@@ -29,6 +29,8 @@ export function createWorldStackServer(opts: WorldStackServerOptions): {
   const app = createApp({
     ...opts,
     queue,
+    publicImage: sync.publicImage,
+    extraDocs: sync.extraDocs,
     onAccessChange: (w, u) => sync.onAccessChange(w, u),
     onSessionsRevoked: (u) => sync.onSessionsRevoked(u),
     onNotesShareChange: (w, u) => sync.onNotesShareChange(w, u),
diff --git a/apps/server/src/sync.ts b/apps/server/src/sync.ts
index a23494a..fa8943f 100644
--- a/apps/server/src/sync.ts
+++ b/apps/server/src/sync.ts
@@ -5,7 +5,7 @@ import { Hocuspocus } from '@hocuspocus/server';
 import type { Connection, Document, Extension } from '@hocuspocus/server';
 import crossws from 'crossws/adapters/node';
 import * as Y from 'yjs';
-import { checkEntityDoc, checkIndexDoc, syncEntry } from '@worldstack/core';
+import { checkEntityDoc, checkIndexDoc, getType, imageHashes, syncEntry } from '@worldstack/core';
 import type { Db, Platform, Queue } from '@worldstack/storage';
 import { lookupAccessTokenHash } from './app.js';
 import type { Role } from './app.js';
@@ -48,6 +48,8 @@ export interface SyncOptions {
 }

 export interface Sync {
+  extraDocs(world: string, user: string, role: Role): Promise<string[]>;
+  publicImage(world: string, entity: string, hash: string): Promise<boolean>;
   hocuspocus: Hocuspocus<SyncContext>;
   /** Serves sync on `path` of an existing HTTP server (the HTTP API keeps every other path). */
   attach(server: Server, path?: string): void;
@@ -111,7 +113,9 @@ export function createSync(opts: SyncOptions): Sync {
       const entry = index.getMap<unknown>('entities').get(entityId);
       if (!(entry instanceof Y.Map)) return undefined;
       const owners: unknown = entry.get('owners');
-      return { owners: Array.isArray(owners) ? owners.filter((o): o is string => typeof o === 'string') : [], typeId: entry.get('typeId') };
+      const typeId = entry.get('typeId');
+      const type = typeof typeId === 'string' ? getType(index, typeId) : undefined;
+      return { type, owners: Array.isArray(owners) ? owners.filter((o): o is string => typeof o === 'string') : [], typeId };
     });
   const seesPublicOnly = (role: Role) => role === 'player' || role === 'viewer';

@@ -324,6 +328,12 @@ export function createSync(opts: SyncOptions): Sync {
         // Structs or deletions that can't apply yet (a gap in some client's clock) would apply later, inside whoever's
         // update fills the gap, with that sender's rights and no check of their own: refuse them now.
         problems = after.store.pendingStructs || after.store.pendingDs ? ['update depends on changes the server does not have'] : (check?.(after) ?? []);
+        // Only a GM may publish a new image. A player must not grant access by supplying a hash.
+        if (access === 'own' && !problems.length) {
+          const before = imageHashes(document, entry?.type);
+          if ([...imageHashes(after, entry?.type)].some(hash => !before.has(hash)))
+            problems.push('Only a GM can publish an image');
+        }
         // the GM sets the type (in the index entry, even before the entity doc reaches the server)
         const typeAfter = after.getMap('meta').get('typeId');
         if (access === 'own' && typeAfter !== document.getMap('meta').get('typeId') && typeAfter !== entry?.typeId) {
@@ -466,6 +476,30 @@ export function createSync(opts: SyncOptions): Sync {
       });
     },

+    async extraDocs(world, user, role) {
+      const result: string[] = [];
+      const shared = await run(() => opts.db.all<{ user_id: string }>(
+        'SELECT user_id FROM members WHERE world_id=? AND notes_shared=1', [world]));
+      for (const { doc: name } of await docs.names(world)) {
+        const doc = parseDocName(name);
+        if (!doc || doc.world !== world || doc.kind === 'index' || doc.kind === 'entity') continue;
+        if (docAccess(role, user, doc, { notesShared: shared.some(u => u.user_id === doc.id) }))
+          result.push(name.slice(world.length + 1));
+      }
+      return result;
+    },
+
+    async publicImage(world, entity, hash) {
+      if (!await entryOf(world, entity)) return false;
+      const conn = await hocuspocus.openDirectConnection(world + '/entity/' + entity);
+      try {
+        return await readIndex(world, index => {
+          const type = index.getMap<Y.Map<string>>('entities').get(entity)?.get('typeId');
+          return !!type && imageHashes(conn.document!, getType(index, type)).has(hash);
+        });
+      } finally { await conn.disconnect(); }
+    },
+
     onAccessChange(worldId, userId) {
       if (userId === null) return deleteWorld(worldId).catch((e) => console.error(e));
       closeWhere((name, ctx) => name.startsWith(`${worldId}/`) && ctx.userId === userId);
diff --git a/apps/server/src/world-docs.ts b/apps/server/src/world-docs.ts
index c6f55e0..0f58fef 100644
--- a/apps/server/src/world-docs.ts
+++ b/apps/server/src/world-docs.ts
@@ -62,6 +62,11 @@ export class WorldDocs {
     return store.attach(name, doc);
   }

+  async names(world: string) {
+    const { db, queue } = await this.#get(world);
+    return queue.run(() => db.all<{ doc: string }>("SELECT DISTINCT doc FROM updates"));
+  }
+
   /** Waits for every write of `world`; rejects with the first failure (after retrying unwritten bytes). */
   async flush(world: string): Promise<void> {
     const open = this.#open.get(world);
diff --git a/apps/server/test/db.test.ts b/apps/server/test/db.test.ts
index 932caca..3dfd994 100644
--- a/apps/server/test/db.test.ts
+++ b/apps/server/test/db.test.ts
@@ -8,7 +8,7 @@ describe('migrateServer', () => {
     await migrateServer(db);
     await migrateServer(db);
     const tables = await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
-    expect(tables.map((t) => t.name)).toEqual(['invites', 'members', 'removed', 'sessions', 'settings', 'users', 'worlds']);
+    expect(tables.map((t) => t.name)).toEqual(['assets', 'invites', 'members', 'removed', 'sessions', 'settings', 'users', 'worlds']);
     expect((await db.all<{ user_version: number }>('PRAGMA user_version'))[0]?.user_version).toBe(SERVER_DB_VERSION);
     expect((await db.all<{ foreign_keys: number }>('PRAGMA foreign_keys'))[0]?.foreign_keys).toBe(1);
   });
diff --git a/packages/core/src/entity.ts b/packages/core/src/entity.ts
index 9883517..0df20ad 100644
--- a/packages/core/src/entity.ts
+++ b/packages/core/src/entity.ts
@@ -1,6 +1,6 @@
 import * as Y from 'yjs';
 import { ValidationError, newId } from './schema.js';
-import type { IndexEntry } from './schema.js';
+import type { IndexEntry, TypeDef } from './schema.js';
 import { inRange, isRange, isTimeline, rangeIssues, resolver, timelineIssues, valueAt } from './time.js';
 import type { Bound, Range, Resolve } from './time.js';
 import { getType } from './types.js';
@@ -260,3 +260,15 @@ export function attentionFields(index: Y.Doc, doc: Y.Doc): Record<string, string
 export function entityBody(doc: Y.Doc): Y.XmlFragment {
   return doc.getXmlFragment('body');
 }
+
+/** Only typed image fields grant asset access. Include dated images just like other public facts. */
+export function imageHashes(doc: Y.Doc, type: TypeDef | undefined): Set<string> {
+  const hashes = new Set<string>();
+  for (const field of type?.fields ?? []) {
+    if (field.kind !== 'image' || field.gmOnly) continue;
+    const value = doc.getMap('fields').get(field.id);
+    const values = isTimeline(value) ? value.timeline.map(e => e.value) : [value];
+    for (const hash of values) if (typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)) hashes.add(hash);
+  }
+  return hashes;
+}
diff --git a/packages/storage/src/docstore.ts b/packages/storage/src/docstore.ts
index 5455f92..90feb64 100644
--- a/packages/storage/src/docstore.ts
+++ b/packages/storage/src/docstore.ts
@@ -17,6 +17,9 @@ export class DocStore {
   /** Bytes of failed writes per doc name, not yet in the database. */
   readonly #unwritten = new Map<string, Uint8Array>();

+  /** Fires only after SQLite has accepted the update, including healed writes. */
+  onPersisted?: (name: string, update: Uint8Array) => void;
+
   constructor(private readonly db: Db, private readonly queue: Queue) {}

   /** Applies every stored (and not yet written) update for `name` to `doc`. Throws if the data cannot be decoded. */
@@ -60,6 +63,11 @@ export class DocStore {
       throw e;
     }
     this.#unwritten.delete(name);
+    this.onPersisted?.(name, data);
+  }
+
+  append(name: string, update: Uint8Array) {
+    this.queue.push(() => this.#write(name, update));
   }

   /** Writes the doc's full state as one row (used for docs created in memory). */
diff --git a/packages/storage/src/world-store.ts b/packages/storage/src/world-store.ts
index 19d46ce..9c28270 100644
--- a/packages/storage/src/world-store.ts
+++ b/packages/storage/src/world-store.ts
@@ -49,6 +49,99 @@ export class WorldStore {
   readonly #indexer: Indexer;
   readonly #assets: Assets;
   #closed = false;
+  #revoked = false;
+  #closing = new AbortController();
+  get closing() { return this.#closing.signal; }
+  #listeners = new Set<(name: string, update?: Uint8Array) => void>();
+  #notify(name: string, update?: Uint8Array) {
+    for (const listener of this.#listeners) listener(name, update);
+  }
+
+  onReplicaChange(listener: (name: string, update?: Uint8Array) => void) {
+    this.#listeners.add(listener);
+    return () => this.#listeners.delete(listener);
+  }
+
+  async setRevoked(value: boolean) {
+    if (this.#revoked === value) return;
+    this.#revoked = value;
+    await this.queue.run(() => value
+      ? this.db.run("INSERT OR REPLACE INTO meta(key,value) VALUES('revoked','1')")
+      : this.db.run("DELETE FROM meta WHERE key='revoked'"));
+  }
+
+  async syncBinding(): Promise<string | undefined> {
+    return this.queue.run(async () => (await this.db.all<{ value: string }>("SELECT value FROM meta WHERE key='sync'"))[0]?.value);
+  }
+
+  setSyncBinding(value: string | null) {
+    return this.queue.run(() => value === null
+      ? this.db.run("DELETE FROM meta WHERE key='sync'")
+      : this.db.run("INSERT OR REPLACE INTO meta(key,value) VALUES('sync',?)", [value]));
+  }
+
+  isOpenDocument(name: string) {
+    return name === INDEX || (name.startsWith('entity/') && this.#docs.has(name.slice(7)));
+  }
+
+  /** A provider uses a separate replica so sync replies cannot include uncommitted edits. */
+  async loadReplica(name: string, doc: Y.Doc) {
+    this.#assertOpen();
+    await this.queue.idle();
+    if (this.store.unwritten) await this.flush();
+    await this.queue.run(() => this.store.load(name, doc));
+  }
+
+  async receiveReplica(name: string, update: Uint8Array) {
+    this.#assertWritable();
+    if (name === INDEX) {
+      Y.applyUpdate(this.index, update, this.store);
+      return;
+    }
+    const id = /^entity\/([^/]+)$/.exec(name)?.[1];
+    if (id && this.#loading.has(id)) await this.#loading.get(id)?.catch(() => {});
+    this.#assertWritable();
+    const open = id ? this.#docs.get(id) : undefined;
+    if (open) Y.applyUpdate(open.doc, update, this.store);
+    else {
+      this.store.append(name, update);
+      if (id && getEntry(this.index, id)) this.#indexer.schedule(id);
+    }
+  }
+
+  replicaNames() {
+    return this.queue.run(() => this.db.all<{ doc: string }>('SELECT DISTINCT doc FROM updates'));
+  }
+
+  async listAssets() {
+    const rows = await this.queue.run(() => this.db.all<{ hash: string; ext: string }>('SELECT hash,ext FROM assets'));
+    const files = new Set(await this.platform.fs.readdir(join(internal(this.dir), 'assets')));
+    return rows.filter(row => files.has(row.hash + '.' + row.ext));
+  }
+
+  async readAsset(hash: string) {
+    const path = await this.assetPath(hash);
+    if (!path) throw new StorageError('Missing asset');
+    return this.platform.fs.readFile(path);
+  }
+
+  static async fromIndex(dir: string, index: Y.Doc, platform: Platform) {
+    if (await platform.fs.exists(join(internal(dir), 'world.sqlite'))) throw new StorageError('World already exists');
+    if (worldAccess(index) === 'readonly') throw new StorageError('Unsupported world version');
+    const world = await WorldStore.#openDb(dir, platform, {});
+    try {
+      // No entity is available for search until its first update arrives.
+      await world.flush();
+      world.#unwatch();
+      Y.applyUpdate(world.index, Y.encodeStateAsUpdate(index));
+      world.#unwatch = watchTime(world.index, world.#indexer, () => world.#indexer.scheduleAll());
+      await world.flush();
+      return world;
+    } catch (error) {
+      await world.close().catch(() => {});
+      throw error;
+    }
+  }
   /** Stops watching the index for changes that move facts in time (see time-watch.ts). */
   #unwatch: () => void = () => {};

@@ -61,6 +154,24 @@ export class WorldStore {
     private readonly store: DocStore,
     private readonly detachIndex: () => void,
   ) {
+    store.onPersisted = (name, update) => this.#notify(name, update);
+    index.getMap('entities').observe(event => {
+      if (event.transaction.origin !== store) return;
+      for (const [id, change] of event.changes.keys) {
+        if (change.action !== 'delete') {
+          this.queue.push(async () => {
+            if ((await db.all('SELECT 1 FROM updates WHERE doc=? LIMIT 1', [entityDocName(id)])).length)
+              this.#indexer.schedule(id);
+          });
+          continue;
+        }
+        this.queue.push(async () => {
+          await db.run('DELETE FROM links WHERE src = ?', [id]);
+          await db.run('DELETE FROM anchors WHERE src = ?', [id]);
+          await db.run('DELETE FROM search WHERE id = ?', [id]);
+        });
+      }
+    });
     this.#indexer = new Indexer(db, queue, index, (id, fn) => this.#withDoc(id, fn));
     this.#assets = new Assets(join(internal(dir), 'assets'), platform.fs, db, queue);
   }
@@ -107,7 +218,9 @@ export class WorldStore {
       await copyAssets(fs, join(internal(sourceDir), 'assets'), join(internal(newDir), 'assets'));
       const world = await WorldStore.open(newDir, platform, { ...options, snapshotOnOpen: false });
       try {
+        await world.setRevoked(false);
         if (world.access === 'readonly') throw new StorageError('This snapshot was saved by a newer WorldStack; update to restore it');
+        await world.setSyncBinding(null);
         forkWorld(world.index, `${getWorldMeta(world.index).name} (restored)`);
       } catch (e) {
         await world.close().catch(() => {});
@@ -144,6 +257,7 @@ export class WorldStore {
       const readonly = index.getMap('meta').has('id') && worldAccess(index) === 'readonly';
       const detach = readonly ? () => {} : store.attach(INDEX, index);
       world = new WorldStore(dir, index, platform, db, queue, store, detach);
+      world.#revoked = !!(await db.all("SELECT 1 FROM meta WHERE key='revoked'")).length;
       if (!readonly) {
         world.#indexer.resumeFullReindex();
         world.#unwatch = watchTime(index, world.#indexer, () => world.#indexer.scheduleAll());
@@ -167,7 +281,7 @@ export class WorldStore {
   }

   get access(): 'readwrite' | 'readonly' {
-    return worldAccess(this.index);
+    return this.#revoked ? 'readonly' : worldAccess(this.index);
   }

   #assertOpen(): void {
@@ -176,6 +290,7 @@ export class WorldStore {

   #assertWritable(): void {
     this.#assertOpen();
+    if (this.#revoked) throw new StorageError('Access to this world was revoked');
     if (this.access === 'readonly') throw new StorageError('This world was saved by a newer WorldStack; update to edit it');
   }

@@ -214,6 +329,7 @@ export class WorldStore {
       this.#assertOpen();
     }
     this.#track(id, doc);
+    this.#notify(entityDocName(id));
     return doc;
   }

@@ -240,7 +356,7 @@ export class WorldStore {
   }

   #track(id: string, doc: Y.Doc): void {
-    if (this.access === 'readonly') {
+    if (worldAccess(this.index) === 'readonly') {
       this.#docs.set(id, { doc, detach: () => {} });
       return;
     }
@@ -248,7 +364,7 @@ export class WorldStore {
     const onUpdate = (_u: Uint8Array, origin: unknown) => {
       if (origin === FROM_STORAGE) return;
       // Synchronously, so the index update is persisted even if the world closes before the reindex runs.
-      syncEntry(this.index, doc);
+      if (origin !== this.store) syncEntry(this.index, doc);
       this.#indexer.schedule(id);
     };
     doc.on('update', onUpdate);
@@ -278,6 +394,7 @@ export class WorldStore {
     open.detach();
     open.doc.destroy();
     this.#docs.delete(id);
+    this.#notify(entityDocName(id));
   }

   /** Loads every entity doc of a type (e.g. for core's changeFieldKind). Corrupt docs are skipped and reported. */
@@ -385,7 +502,9 @@ export class WorldStore {
   /** Stores bytes once under their sha256 and returns the hash (the value image fields hold). */
   async putAsset(bytes: Uint8Array, extension: string): Promise<string> {
     this.#assertWritable();
-    return this.#assets.put(bytes, extension);
+    const hash = await this.#assets.put(bytes, extension);
+    this.#notify('assets');
+    return hash;
   }

   /** Absolute path of a stored asset, or undefined if this world doesn't have it. */
@@ -437,6 +556,7 @@ export class WorldStore {
   async close(): Promise<void> {
     if (this.#closed) return;
     this.#closed = true;
+    this.#closing.abort();
     try {
       for (const id of [...this.#docs.keys()]) this.releaseEntity(id);
       this.detachIndex();
```

## Task 2 — Multiplex providers and transfer worlds

- [ ] Apply the package patch, create the test first and install with `pnpm install --frozen-lockfile`.
- [ ] Create the source files below. Run `pnpm typecheck && pnpm test`. Expect 307 core, 89 storage, 104 server and 29 sync-client tests.
- [ ] Commit as `feat(sync-client): replicate worlds and assets over a shared session`.

```diff
diff --git a/packages/sync-client/package.json b/packages/sync-client/package.json
index 9db541a..cbcabde 100644
--- a/packages/sync-client/package.json
+++ b/packages/sync-client/package.json
@@ -3,7 +3,9 @@
   "version": "0.0.0",
   "private": true,
   "type": "module",
-  "exports": { ".": "./src/index.ts" },
+  "exports": {
+    ".": "./src/index.ts"
+  },
   "scripts": {
     "test": "vitest run",
     "typecheck": "tsc -p ."
@@ -11,5 +13,11 @@
   "devDependencies": {
     "typescript": "^7.0.2",
     "vitest": "^5.1.2"
+  },
+  "dependencies": {
+    "@hocuspocus/provider": "~4.10.0",
+    "@worldstack/core": "workspace:*",
+    "@worldstack/storage": "workspace:*",
+    "yjs": "^13.6.33"
   }
 }
diff --git a/packages/sync-client/src/index.ts b/packages/sync-client/src/index.ts
index b1882e4..f34ea4e 100644
--- a/packages/sync-client/src/index.ts
+++ b/packages/sync-client/src/index.ts
@@ -34,14 +34,14 @@ async function parse(response: Response, expected?: string) {
 }

 export class Session {
-  #stop = new AbortController();
+  readonly #stop = new AbortController();
   #pending: Promise<string> | undefined;
   #writing?: Promise<void>;
   #offline = false;
   #busy = false;
   #entry: Entry | undefined;

-  private constructor(private origin: string, private key: string, private store: Keychain, private send: Send) {}
+  private constructor(readonly origin: string, private key: string, private store: Keychain, private send: Send) {}

   static async open(server: string, slot: string, store: Keychain, send: Send = fetch) {
     const url = new URL(server);
@@ -66,6 +66,8 @@ export class Session {

   get userId() { return this.#entry?.userId; }

+  get signal() { return this.#stop.signal; }
+
   async close() {
     this.#stop.abort();
     // The operation that started the write reports its error. Close only waits for slot release.
@@ -155,7 +157,7 @@ export class Session {
     }
   }

-  async request(path: string, init: { method?: string; body?: string; headers?: HeadersInit } = {}) {
+  async request(path: string, init: { method?: string; body?: string | Uint8Array<ArrayBuffer>; headers?: HeadersInit } = {}) {
     if (this.#busy) throw Error('session in use');
     const url = new URL(path, this.origin);
     if (url.origin !== this.origin || !url.pathname.startsWith('/api/') || url.pathname.startsWith('/api/auth/'))
@@ -189,3 +191,5 @@ export class Session {
     } finally { this.#busy = false; }
   }
 }
+
+export * from './sync.js';
diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml
index 7d8d8f6..66ae094 100644
--- a/pnpm-lock.yaml
+++ b/pnpm-lock.yaml
@@ -273,6 +273,19 @@ importers:
         version: 5.1.2(@types/node@26.6.12)(vite@8.4.2(@types/node@26.6.12))

   packages/sync-client:
+    dependencies:
+      '@hocuspocus/provider':
+        specifier: ~4.10.0
+        version: 4.10.0(y-protocols@1.0.7(yjs@13.6.33))(yjs@13.6.33)
+      '@worldstack/core':
+        specifier: workspace:*
+        version: link:../core
+      '@worldstack/storage':
+        specifier: workspace:*
+        version: link:../storage
+      yjs:
+        specifier: ^13.6.33
+        version: 13.6.33
     devDependencies:
       typescript:
         specifier: ^7.0.2
```

### Create `packages/sync-client/test/sync.test.ts`

```ts
import { afterEach, expect, it } from 'vitest';
import { addType, entityMeta, getWorldMeta, renameEntity, setField } from '@worldstack/core';
import { WorldStore } from '@worldstack/storage';
import { nodePlatform as platform } from '@worldstack/storage/node';
import { PASSWORD, startServer, until } from '../../../apps/server/test/sync-harness.js';
import { Session, WorldSync, download, makeLocalCopy, putOnline } from '../src/index.js';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });

async function setup(collision = false) {
  const server = await startServer();
  cleanup.push(() => server.stop());
  const base = new URL(server.syncUrl.replace('ws:', 'http:')).origin;
  const dir = (slot: string) => server.dir + '/' + slot;
  async function window(slot: string) {
    const session = await Session.open(base, slot, { read: async () => undefined, write: async () => {} });
    cleanup.push(() => session.close());
    return session;
  }
  const owner = await window('owner');
  await owner.register({ username: 'owner', password: PASSWORD });
  const store = await WorldStore.create(dir('local'), { name: 'Isles' }, platform);
  cleanup.push(() => store.close());
  const type = addType(store.index, { name: 'Hero', icon: '', color: '', fields: [{ label: 'Portrait', kind: 'image' }] });
  const hero = await store.createEntity(type.id, 'Sam');
  const entity = entityMeta(hero).id;
  const portrait = await store.putAsset(new Uint8Array([10, 20]), 'png');
  const secret = await store.putAsset(new Uint8Array([30]), 'jpg');
  setField(store.index, hero, type.fields[0]!.id, portrait);
  const old = getWorldMeta(store.index).id;
  if (collision) await server.api('POST', '/api/worlds', { id: old, name: 'Other' }, await owner.token());
  const sync = await putOnline(owner, store);
  cleanup.push(sync.stop);
  const id = sync.id;
  const path = '/api/worlds/' + id;
  async function invite(role: string) {
    const session = await window(role);
    const invite = (await server.api('POST', path + '/invites', { role }, await owner.token())).json.token;
    await session.register({ username: role + 'user', password: PASSWORD, invite });
    return session;
  }
  async function join(session: Session, slot: string) {
    const other = await download(session, id, dir(slot), platform);
    cleanup.push(() => other.store.close(), other.stop);
    return other;
  }
  return { server, dir, owner, store, sync, hero, entity, portrait, secret, id, old, path, invite, join, type };
}

it('rekeys on collision and downloads a detached copy with indexed entities and assets', async () => {
  const t = await setup(true);
  expect(t.id).not.toBe(t.old);
  const copy = await makeLocalCopy(t.owner, t.id, t.dir('copy'), platform);
  cleanup.push(() => copy.close());
  expect(getWorldMeta(copy.index).id).not.toBe(t.id);
  expect(await copy.syncBinding()).toBeUndefined();
  expect(await copy.readAsset(t.secret)).toEqual(new Uint8Array([30]));
  expect((await copy.search('Sam'))[0]?.id).toBe(t.entity);
  renameEntity(copy.index, await copy.entity(t.entity), 'Copy');
  expect(entityMeta(t.hero).name).toBe('Sam');
});

it('merges offline changes, streams open documents and catches up released entities', async () => {
  const t = await setup();
  const gm = await t.invite('gm');
  const other = await t.join(gm, 'remote');
  const hero = await other.store.entity(t.entity);
  await other.syncNow();
  renameEntity(t.store.index, t.hero, 'Aria');
  await until(() => entityMeta(hero).name === 'Aria');
  other.stop();
  renameEntity(other.store.index, hero, 'Offline');
  t.store.index.getMap('meta').set('description', 'Remote');
  await t.store.flush();
  const resumed = await WorldSync.attach(gm, other.store);
  cleanup.push(resumed.stop);
  await resumed.syncNow();
  await until(() => entityMeta(t.hero).name === 'Offline');
  expect(getWorldMeta(other.store.index).description).toBe('Remote');
  other.store.releaseEntity(t.entity);
  renameEntity(t.store.index, t.hero, 'Again');
  await until(() => t.sync.pending === 0);
  await resumed.syncNow();
  expect(entityMeta(await other.store.entity(t.entity)).name).toBe('Again');
});

it('limits viewers to public images and turns the cache read-only after removal', async () => {
  const t = await setup();
  const viewer = await t.invite('viewer');
  const other = await t.join(viewer, 'view');
  expect(await other.store.readAsset(t.portrait)).toEqual(new Uint8Array([10, 20]));
  expect(await other.store.assetPath(t.secret)).toBeUndefined();
  expect(other.canWrite('entity/' + t.entity)).toBe(false);
  const assets = t.path + '/assets';
  expect((await viewer.request(assets)).status).toBe(403);
  expect((await viewer.request(assets + '/' + t.secret + '?entity=' + t.entity)).status).toBe(404);
  expect((await viewer.request(assets + '/' + t.secret, {
    method: 'PUT', body: new Uint8Array([30]), headers: { 'content-type': 'application/octet-stream', 'x-asset-extension': 'png' },
  })).status).toBe(403);
  await t.owner.request(t.path + '/members/' + viewer.userId, { method: 'DELETE' });
  await until(() => other.state === 'revoked', 5000);
  expect(other.store.access).toBe('readonly');
}, 10000);

it('stops after rejection and does not reconnect the rejected cache', async () => {
  const t = await setup();
  t.hero.getMap('meta').set('name', 9);
  await until(() => t.sync.state === 'rejected');
  expect(String(t.sync.error)).toContain('name');
  await expect(WorldSync.attach(t.owner, t.store)).rejects.toThrow();
});

it('keeps new entities available after the socket resets', async () => {
  const t = await setup();
  const viewer = await t.invite('viewer');
  const other = await t.join(viewer, 'view');
  t.server.sync.onSessionsRevoked(t.owner.userId!); // close the socket without expiring the HTTP session
  const newHero = await t.store.createEntity(t.type.id, 'Dana');
  const id = entityMeta(newHero).id;
  await t.store.flush();
  await t.sync.syncNow();
  await until(() => other.store.index.getMap('entities').has(id));
  await other.syncNow();
  expect(entityMeta(await other.store.entity(id)).name).toBe('Dana');
  await t.store.trashEntity(id);
  await until(() => !other.store.index.getMap('entities').has(id));
  expect(await other.store.search('Dana')).toEqual([]);
}, 15000);

it('checks asset content, role, visibility and idempotent transfer', async () => {
  const t = await setup();
  const url = t.path + '/assets/' + t.portrait;
  const put = (data: number[], ext: string) => t.owner.request(url, {
    method: 'PUT', body: new Uint8Array(data), headers: { 'content-type': 'application/octet-stream', 'x-asset-extension': ext },
  });
  expect((await put([1], 'png')).status).toBe(400);
  expect((await put([10, 20], '../png')).status).toBe(400);
  expect((await put([10, 20], 'jpg')).status).toBe(204);
  const response = await t.owner.request(url);
  expect(response.headers.get('x-asset-extension')).toBe('png');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  const player = await t.invite('player');
  const ref = url + '?entity=' + t.entity;
  expect((await player.request(ref)).status).toBe(200);
  expect((await player.request(url)).status).toBe(404);
  await t.store.trashEntity(t.entity);
  await t.store.flush();
  await until(async () => (await player.request(ref)).status === 404);
});

it('allows owned edits but only GMs can introduce a new image', async () => {
  const t = await setup();
  const player = await t.invite('player');
  t.store.index.getMap('entities').get(t.entity).set('owners', [player.userId]);
  await t.store.flush();
  await t.sync.syncNow();
  const other = await t.join(player, 'player');
  const hero = await other.store.entity(t.entity);
  await other.syncNow();
  expect(other.canWrite('entity/' + t.entity)).toBe(true);
  renameEntity(other.store.index, hero, 'Mara');
  await until(() => entityMeta(t.hero).name === 'Mara');
  setField(other.store.index, hero, t.type.fields[0]!.id, t.secret);
  await until(() => other.state === 'rejected');
  expect((await player.request(t.path + '/assets/' + t.secret + '?entity=' + t.entity)).status).toBe(404);
});

it('prevents attaching a cache as another user and persists ancillary documents', async () => {
  const t = await setup();
  const viewer = await t.invite('viewer');
  await expect(WorldSync.attach(viewer, t.store)).rejects.toThrow('Wrong server');
  const journal = t.server.connect(t.id + '/journal', await t.owner.token());
  await journal.ready();
  journal.doc.getMap('entries').set('first', 'Story');
  await until(async () => await t.server.serverDoc(t.id + '/journal', d => d.getMap('entries').has('first')));
  await t.server.sync.flush(t.id);
  const other = await t.join(viewer, 'view');
  const doc = new (await import('yjs')).Doc();
  await other.store.loadReplica('journal', doc);
  expect(doc.getMap('entries').get('first')).toBe('Story');
  doc.destroy();
});

it('multiplexes two worlds over one socket and survives one world closing', async () => {
  const t = await setup();
  const next = await WorldStore.create(t.dir('second'), { name: 'West' }, platform);
  cleanup.push(() => next.close());
  const sync = await putOnline(t.owner, next);
  cleanup.push(sync.stop);
  const connections = (id: string) => t.server.sync.hocuspocus.documents.get(id + '/index')!.getConnections();
  const socket = connections(t.id)[0]!.socketId;
  expect(socket).toBeTruthy();
  expect(connections(sync.id)[0]!.socketId).toBe(socket);
  await next.close();
  expect(sync.state).toBe('stopped');
  await t.sync.syncNow();
  expect(connections(t.id)[0]!.socketId).toBe(socket);
});

it('resumes an interrupted upload without creating a second remote world', async () => {
  const t = await setup();
  const next = await WorldStore.create(t.dir('second'), { name: 'West' }, platform);
  cleanup.push(() => next.close());
  await next.putAsset(new Uint8Array([5]), 'jpg');
  const original = t.owner.request.bind(t.owner);
  t.owner.request = async (path, init) => init?.method === 'PUT' ? new Response(null, { status: 503 }) : original(path, init);
  await expect(putOnline(t.owner, next)).rejects.toThrow('upload failed');
  expect(await next.syncBinding()).toMatch(/^pending:/);
  t.owner.request = original;
  const sync = await WorldSync.attach(t.owner, next);
  cleanup.push(sync.stop);
  await sync.syncNow();
  expect(await next.syncBinding()).not.toMatch(/^pending:/);
  expect(await (await original('/api/worlds')).json()).toHaveLength(2);
});

it('checks downloaded bytes before writing the asset to disk', async () => {
  const t = await setup();
  const viewer = await t.invite('viewer');
  const original = viewer.request.bind(viewer);
  viewer.request = (path, init) => path.includes('/assets/')
    ? Promise.resolve(new Response('bad', { headers: { 'x-asset-extension': 'png' } })) : original(path, init);
  await expect(t.join(viewer, 'broken')).rejects.toThrow('hash mismatch');
  expect(await platform.fs.readdir(t.dir('broken/.worldstack/assets'))).toEqual([]);
});

it('rechecks write and asset permissions after a role change', async () => {
  const t = await setup();
  const gm = await t.invite('gm');
  const sync = await t.join(gm, 'gm');
  await t.owner.request(t.path + '/members/' + gm.userId, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'viewer' }),
  });
  await until(() => sync.role === 'viewer' && sync.state === 'online', 7000);
  expect(sync.canWrite('index')).toBe(false);
  expect((await gm.request(t.path + '/assets')).status).toBe(403);
}, 10000);

it('downloads a missing file again without uploading the rest of the library', async () => {
  const t = await setup();
  const local = (await t.store.assetPath(t.secret))!;
  await platform.fs.remove(local);
  const original = t.owner.request.bind(t.owner);
  const transfers: string[] = [];
  t.owner.request = (path, init) => {
    if (path.includes('/assets/')) transfers.push((init?.method ?? 'GET') + ' ' + path);
    return original(path, init);
  };
  await t.sync.syncNow();
  expect(transfers).toEqual(['GET ' + t.path + '/assets/' + t.secret]);
  expect(await t.store.readAsset(t.secret)).toEqual(new Uint8Array([30]));
});

it('refuses oversized assets', async () => {
  const t = await setup();
  const result = await t.owner.request(t.path + '/assets/' + t.secret, {
    method: 'PUT', body: new Uint8Array(16 * 1024 * 1024 + 1),
    headers: { 'content-type': 'application/octet-stream', 'x-asset-extension': 'dat' },
  });
  expect(result.status).toBe(413);
});
```

### Create `packages/sync-client/src/transport.ts`

```ts
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import * as Y from 'yjs';
import type { Session } from './index.js';

export class Rejected extends Error {}
export class Denied extends Error {}

/** A window has one Session per server. Multiple worlds share its socket. */
const sockets = new WeakMap<Session, HocuspocusProviderWebsocket>();
function socket(session: Session) {
  session.signal.throwIfAborted();
  let ws = sockets.get(session);
  if (!ws) {
    ws = new HocuspocusProviderWebsocket({ url: session.origin.replace(/^http/, 'ws') + '/sync' });
    sockets.set(session, ws);
    session.signal.addEventListener('abort', () => sockets.get(session)?.destroy(), { once: true });
  }
  return ws;
}

export class Channel {
  #provider: HocuspocusProvider;
  #error?: Error;
  #closed = false;

  constructor(session: Session, name: string, failed: (error: Error) => void, readonly doc = new Y.Doc(), disconnected?: () => void) {
    const fail = (error: Error) => {
      if (this.#closed) return;
      this.#error = error;
      this.close();
      failed(error);
    };
    this.#provider = new HocuspocusProvider({
      name, document: this.doc, websocketProvider: socket(session), awareness: null,
      sessionAwareness: true, token: () => session.token(),
      onDisconnect: () => disconnected?.(),
      onAuthenticationFailed: () => fail(new Denied(name)),
      onStateless: ({ payload }) => {
        let data;
        try { data = JSON.parse(payload); } catch { return; }
        if (data?.type === 'rejected') fail(new Rejected(String(data.reason)));
      },
    });
  }

  attach() { this.#provider.attach(); }
  // Read-only providers may receive a negative write acknowledgement after a downgrade.
  pending(writable: boolean) { return !this.#provider.synced || (writable && this.#provider.hasUnsyncedChanges); }

  async ready(writable = true) {
    const deadline = Date.now() + 20000;
    while (!this.#closed && this.pending(writable)) {
      if (Date.now() > deadline) throw Error('Sync timed out');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    if (this.#closed) throw this.#error ?? Error('Sync stopped');
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#provider.destroy();
    this.doc.destroy();
  }
}
```

### Create `packages/sync-client/src/assets.ts`

```ts
import type { WorldStore } from '@worldstack/storage';
import type { Session } from './index.js';

export async function syncAssets(session: Session, store: WorldStore, world: string,
  manager: boolean, references: Map<string, string>, signal: AbortSignal) {
  const base = '/api/worlds/' + world + '/assets';
  const local = new Map((await store.listAssets()).map(a => [a.hash, a.ext]));
  const wanted = new Set(references.keys());
  if (manager) {
    const response = await session.request(base);
    if (!response.ok) throw Error('Asset list unavailable');
    const remote = new Set<string>();
    for (const { hash } of await response.json()) {
      if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw Error('Invalid asset hash');
      remote.add(hash);
      wanted.add(hash);
    }
    for (const [hash, ext] of local) {
      signal.throwIfAborted();
      if (remote.has(hash)) continue;
      const body = new Uint8Array(await store.readAsset(hash));
      const result = await session.request(base + '/' + hash, {
        method: 'PUT', body, headers: { 'content-type': 'application/octet-stream', 'x-asset-extension': ext },
      });
      if (!result.ok) throw Error('Asset upload failed: ' + result.status);
    }
  }
  const missing: string[] = [];
  for (const hash of wanted) {
    signal.throwIfAborted();
    if (local.has(hash)) continue;
    const entity = references.get(hash);
    const response = await session.request(base + '/' + hash + (entity ? '?entity=' + encodeURIComponent(entity) : ''));
    if (response.status === 404) { missing.push(hash); continue; }
    if (!response.ok || Number(response.headers.get('content-length')) > 16 * 1024 * 1024)
      throw Error('Asset download failed');
    const reader = response.body?.getReader();
    if (!reader) throw Error('Empty asset response');
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16 * 1024 * 1024) {
        await reader.cancel();
        throw Error('Asset too large');
      }
      chunks.push(value as Uint8Array<ArrayBuffer>);
    }
    const bytes = await new Blob(chunks).arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== hash) throw Error('Asset hash mismatch');
    signal.throwIfAborted();
    await store.putAsset(new Uint8Array(bytes), response.headers.get('x-asset-extension') ?? '');
  }
  return missing;
}
```

### Create `packages/sync-client/src/sync.ts`

```ts
import * as Y from 'yjs';
import { getType, worldAccess, forkWorld, getWorldMeta, getEntry, imageHashes, listEntries, checkIndexDoc } from '@worldstack/core';
import { WorldStore, type Platform } from '@worldstack/storage';
import type { Session } from './index.js';
import { Channel, Denied, Rejected } from './transport.js';
import { syncAssets } from './assets.js';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Role = 'owner' | 'gm' | 'player' | 'viewer';
type State = 'connecting' | 'online' | 'offline' | 'revoked' | 'rejected' | 'sign-in-required' | 'stopped';
const local = Symbol('persisted');
const binding = (session: Session, id: string) => JSON.stringify([session.origin, session.userId, id]);

const attached = new WeakSet<WorldStore>();

/** One live attachment per open folder. Poll state/error for UI, call stop before detaching. */
export class WorldSync {
  #channels = new Map<string, Channel>();
  #abort = new AbortController();
  #running: Promise<void> | undefined;
  #timer?: ReturnType<typeof setTimeout>;
  #unsubscribe: () => void;
  #dirty = false;
  #incoming = Promise.resolve();
  #delay = 1000;
  readonly id: string;
  state: State = 'connecting';
  role?: Role;
  error: unknown;
  missingAssets: string[] = [];

  private constructor(private session: Session, readonly store: WorldStore) {
    this.id = getWorldMeta(store.index).id;
    if (!uuid.test(this.id)) throw Error('Invalid world id');
    this.#unsubscribe = store.onReplicaChange((name, update) => {
      if (name === 'index' && store.index.getMap('meta').get('id') !== this.id) {
        this.#fail(new Rejected('World identity changed'));
        return;
      }
      const channel = this.#channels.get(name);
      if (channel && update && this.canWrite(name)) {
        try { Y.applyUpdate(channel.doc, update, local); }
        catch (error) { this.#fail(error); }
      }
      if (!channel || !update || name === 'index') this.#schedule(100);
    });
    session.signal.addEventListener('abort', this.stop, { once: true });
    store.closing.addEventListener('abort', this.stop, { once: true });
  }

  static async attach(session: Session, store: WorldStore) {
    session.signal.throwIfAborted();
    const id = getWorldMeta(store.index).id;
    const saved = await store.syncBinding();
    session.signal.throwIfAborted();
    if (store.closing.aborted || worldAccess(store.index) !== 'readwrite') throw Error('Cannot sync this world');
    if (!session.userId || (saved !== binding(session, id) && saved !== 'pending:' + binding(session, id))) throw Error('Wrong server, account, world or stopped sync');
    if (attached.has(store)) throw Error('World is already attached');
    const sync = new WorldSync(session, store);
    attached.add(store);
    sync.#schedule(0);
    return sync;
  }

  /** Number of active documents still awaiting synchronization. */
  get pending() {
    return [...this.#channels].filter(([name, channel]) => channel.pending(this.canWrite(name))).length;
  }

  canWrite(name: string) {
    if (this.#abort.signal.aborted || !this.role) return false;
    const [kind, id] = name.split('/');
    if (kind === 'notes') return id === this.session.userId && this.role !== 'viewer';
    if (this.role === 'owner' || this.role === 'gm') return true;
    return this.role === 'player' && !name.endsWith('/gm') && (kind === 'journal' ||
      (kind === 'entity' && !!id && !!getEntry(this.store.index, id)?.owners.includes(this.session.userId!)));
  }

  #schedule(ms: number) {
    if (this.#abort.signal.aborted) return;
    if (this.#running) { this.#dirty = true; return; }
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.syncNow().catch(() => {}), ms);
  }

  #fail(error: unknown) {
    if (this.#abort.signal.aborted) return;
    this.error = error;
    if (error instanceof Rejected) {
      this.state = 'rejected';
      void this.store.setSyncBinding('rejected:' + binding(this.session, this.id)).catch(e => { this.error = e; });
      this.stop();
    } else if (this.session.status === 'sign-in-required') {
      this.state = 'sign-in-required';
      this.stop();
    } else {
      this.state = 'offline';
      this.#schedule(this.#delay);
      this.#delay = Math.min(this.#delay * 2, 30000);
    }
  }

  syncNow(): Promise<void> {
    if (this.#abort.signal.aborted) return Promise.reject(this.error ?? Error('Sync stopped'));
    if (this.#running) return this.#running;
    clearTimeout(this.#timer);
    this.#dirty = false;
    this.#running = this.#scan().catch(e => { this.#fail(e); throw this.error ?? e; }).finally(() => {
      this.#running = undefined;
      this.#schedule(this.state === 'offline' ? this.#delay : this.#dirty ? 100 : 30000);
    });
    return this.#running;
  }

  async #document(name: string) {
    const { store, session } = this;
    let channel = this.#channels.get(name);
    if (!channel) {
      const doc = new Y.Doc();
      await store.loadReplica(name, doc);
      this.#abort.signal.throwIfAborted();
      channel = new Channel(session, this.id + '/' + name, error => {
        this.#channels.delete(name);
        this.#fail(error);
      }, doc, () => {
        if (this.#abort.signal.aborted) return;
        this.state = 'offline';
        this.#schedule(200);
      });
      this.#channels.set(name, channel);
      doc.on('update', (update: Uint8Array, origin: unknown) => {
        if (origin === local) return;
        this.#incoming = this.#incoming.then(async () => {
          if (!this.#abort.signal.aborted) await store.receiveReplica(name, update);
        }).catch(error => {
          this.#fail(error);
          this.stop();
        });
      });
      channel.attach();
    }
    await channel.ready(this.canWrite(name));
    await this.#incoming;
    this.#abort.signal.throwIfAborted();
    return channel;
  }

  async #scan() {
    const { store, session, id } = this;
    if (getWorldMeta(store.index).id !== id) throw new Rejected('World identity changed');
    const response = await session.request('/api/worlds/' + id + '/sync');
    this.#abort.signal.throwIfAborted();
    if (response.status === 404) {
      this.state = 'revoked';
      this.stop();
      await store.setRevoked(true);
      throw new Denied(id);
    }
    if (!response.ok) throw Error('World access unavailable');
    const { role, extra } = await response.json() as { role: Role; extra: string[] };
    this.#abort.signal.throwIfAborted();
    if (!['owner', 'gm', 'player', 'viewer'].includes(role)) throw Error('Invalid role');
    if (this.role && role !== this.role) this.#detach();
    this.role = role;
    await store.setRevoked(false);
    const manager = role === 'gm' || role === 'owner';
    await this.#document('index');
    if (getWorldMeta(store.index).id !== id) throw new Rejected('World identity changed');
    const names = new Set(listEntries(store.index).map(entry => 'entity/' + entry.id));
    const ancillary = new Set(extra);
    for (const { doc } of await store.replicaNames()) {
      if (doc === 'journal' || (role !== 'viewer' && doc === 'notes/' + session.userId) ||
        (manager && (doc === 'gm-index' || doc.startsWith('known/') || doc.endsWith('/gm')))) ancillary.add(doc);
    }
    if (manager) {
      const gm = await this.#document('gm-index');
      for (const entry of listEntries(gm.doc)) names.add('entity/' + entry.id);
      gm.close();
      this.#channels.delete('gm-index');
    }
    for (const name of ancillary) if (name !== 'gm-index') names.add(name);
    for (const [name, channel] of this.#channels) {
      if (name !== 'index' && !names.has(name)) { channel.close(); this.#channels.delete(name); }
    }
    const references = new Map<string, string>();
    for (const name of names) {
      this.#abort.signal.throwIfAborted();
      const [kind, key, suffix] = name.split('/');
      if (name !== 'journal' && (!key || !uuid.test(key) || !['known', 'notes', 'entity'].includes(kind!) ||
        (name !== kind + '/' + key && name !== 'entity/' + key + '/gm'))) throw Error('Invalid document name');
      const channel = await this.#document(name);
      const entry = kind === 'entity' && !suffix && key ? getEntry(store.index, key) : undefined;
      if (kind === 'entity' && !suffix && !channel.doc.getMap('meta').has('id')) throw Error('Entity not uploaded yet');
      if (entry) {
        for (const hash of imageHashes(channel.doc, getType(store.index, entry.typeId))) references.set(hash, entry.id);
      }
      if (!store.isOpenDocument(name)) { channel.close(); this.#channels.delete(name); }
    }
    await store.flush();
    this.missingAssets = await syncAssets(session, store, id, manager, references, this.#abort.signal);
    this.#abort.signal.throwIfAborted();
    const saved = await store.syncBinding();
    this.#abort.signal.throwIfAborted();
    if (saved === 'pending:' + binding(session, id) && !this.missingAssets.length)
      await store.setSyncBinding(binding(session, id));
    this.#abort.signal.throwIfAborted();
    this.error = undefined;
    this.state = 'online';
    this.#delay = 1000;
  }

  #detach() {
    for (const channel of this.#channels.values()) channel.close();
    this.#channels.clear();
  }

  stop = () => {
    if (this.#abort.signal.aborted) return;
    this.#abort.abort();
    attached.delete(this.store);
    this.#unsubscribe();
    this.store.closing.removeEventListener('abort', this.stop);
    this.session.signal.removeEventListener('abort', this.stop);
    clearTimeout(this.#timer);
    this.#detach();
    if (this.state === 'online' || this.state === 'connecting' || this.state === 'offline') this.state = 'stopped';
  };
}

async function firstSync(session: Session, store: WorldStore, id: string) {
  // A retry can resume without creating another remote world.
  await store.setSyncBinding('pending:' + binding(session, id));
  const sync = await WorldSync.attach(session, store);
  try { await sync.syncNow(); return sync; }
  catch (error) { sync.stop(); throw error; }
}

export async function putOnline(session: Session, store: WorldStore) {
  if (await store.syncBinding() || store.access !== 'readwrite') throw Error('Expected writable local world');
  for (let attempt = 0; attempt < 3; attempt++) {
    await store.flush();
    const { id, name } = getWorldMeta(store.index);
    if (!uuid.test(id)) throw Error('Invalid world id');
    const response = await session.request('/api/worlds', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, name }),
    });
    if (response.status === 201) return firstSync(session, store, id);
    if (response.status !== 409 || (await response.json()).code !== 'world_id_taken') throw Error('World creation failed');
    if (attempt < 2) forkWorld(store.index, name);
  }
  throw Error('World id collision');
}

export async function download(session: Session, id: string, dir: string, platform: Platform) {
  if (!uuid.test(id)) throw Error('Invalid world id');
  const index = new Channel(session, id + '/index', () => {});
  try {
    index.attach();
    await index.ready();
    if (checkIndexDoc(index.doc).length || getWorldMeta(index.doc).id !== id) throw Error('Invalid remote index');
    const store = await WorldStore.fromIndex(dir, index.doc, platform);
    index.close();
    try {
      return await firstSync(session, store, id);
    } catch (error) { await store.close(); throw error; }
  } finally { index.close(); }
}

export async function makeLocalCopy(session: Session, id: string, dir: string, platform: Platform) {
  const sync = await download(session, id, dir, platform);
  sync.stop();
  const { store } = sync;
  try {
    if (sync.missingAssets.length) throw Error('Incomplete asset download');
    // Keep an interrupted fork bound to the old id so it cannot sync under the new id.
    forkWorld(store.index, getWorldMeta(store.index).name + ' (copy)');
    await store.flush();
    await store.setSyncBinding(null);
    return store;
  } catch (error) { await store.close(); throw error; }
}
```

## Done when

The replay matches the scratch clone byte for byte and all 529 tests pass. See [the design](../specs/2026-12-15-sync-client-replication-design.md) for role and lifecycle decisions. Keep native keychain integration in the desktop plan.
