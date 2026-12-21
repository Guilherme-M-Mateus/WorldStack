import * as Y from 'yjs';
import {
  moveEntry, createEntity, entityMeta, forkWorld, getEntry, getWorldMeta, initWorld, listEntries, removeEntity, restoreEntry,
  isBattleMap, syncEntry, worldAccess, endSession, listTypes, moveGmValues, ensureSessionType, nextNumber, seedSession, SESSION_TYPE,
  type BattleMap,
} from '@worldstack/core';
import { Assets, copyAssets } from './assets.js';
import { DocStore, FROM_STORAGE } from './docstore.js';
import { Indexer } from './indexer.js';
import type { CausedChange, SearchHit } from './indexer.js';
import { migrate } from './migrate.js';
import { Mirror } from './mirror.js';
import type { MirrorOptions, MirrorRow } from './mirror.js';
import { EntityLoadError, StorageError, join } from './ports.js';
import type { Db, Platform } from './ports.js';
import { Queue } from './queue.js';
import { snapshotName, snapshotTime, snapshotsToKeep } from './snapshots.js';
import { watchTime } from './time-watch.js';

export type { CausedChange, SearchHit } from './indexer.js';

export interface TrashItem {
  id: string;
  typeId: string;
  name: string;
  deletedAt: number;
}

export type Health = { ok: true } | { ok: false; error: unknown };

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
  #named = new Map<string, { doc: Y.Doc; detach: () => void }>();
  #opening = new Map<string, Promise<Y.Doc>>();
  named(name: string): Promise<Y.Doc> {
    this.#assertOpen();
    if (!/^(gm-index|journal|(?:known|notes)\/[^/]+|entity\/[^/]+\/gm)$/.test(name))
      throw new StorageError('Invalid table document');
    const current = this.#named.get(name);
    if (current) return Promise.resolve(current.doc);
    const pending = this.#opening.get(name);
    if (pending) return pending;
    const load = this.queue
      .run(async () => {
        const doc = new Y.Doc();
        await this.store.load(name, doc);
        this.#assertOpen();
        const detach = this.access === 'readwrite' ? this.store.attach(name, doc) : () => {};
        this.#named.set(name, { doc, detach });
        this.#notify(name);
        return doc;
      })
      .finally(() => this.#opening.delete(name));
    this.#opening.set(name, load);
    return load;
  }
  async createTableEntity(type: string, name: string, visibility: 'secret' | 'public' = 'secret') {
    if (type === SESSION_TYPE) {
      this.#assertWritable();
      // Session is the one automatic public exception, and every authoring path gets its number and date
      const { docs, failed } = await this.entityDocsOfType(type);
      if (failed.length) throw new StorageError('Cannot number sessions until all sessions load');
      const n = nextNumber(docs, ensureSessionType(this.index));
      const now = new Date();
      const doc = await this.createEntity(type, name, this.index);
      seedSession(this.index, doc, n, new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10));
      return doc;
    }
    return this.createEntity(type, name, visibility === 'public' ? this.index : await this.named('gm-index'));
  }
  async setPublic(id: string, publish: boolean) {
    const gm = await this.named('gm-index');
    await this.#commitDocs(
      [
        ['index', this.index],
        ['gm-index', gm],
      ],
      (copies) => moveEntry(copies[publish ? 1 : 0]!, copies[publish ? 0 : 1]!, id),
    );
  }
  /** Ends a public session: scratch becomes its Recap and the journal gets a heading, in one commit. */
  async finishSession(id: string): Promise<void> {
    const key = entityDocName(id);
    const [d, g, j] = await Promise.all([this.entity(id), this.named(key + '/gm'), this.named('journal')]);
    if (!getEntry(this.index, id)) throw new StorageError('Reveal the session first');
    await this.#commitDocs([[key, d], [key + '/gm', g], ['journal', j]], ([a, b, c]) => endSession(this.index, a!, b!, c!));
    this.#indexer.schedule(id);
  }
  async #commitDocs(pairs: readonly (readonly [string, Y.Doc])[], edit: (copies: Y.Doc[]) => void) {
    await this.flush();
    await this.queue.run(async () => {
      this.#assertWritable();
      const copies = pairs.map(([, live]) => {
        const copy = new Y.Doc();
        Y.applyUpdate(copy, Y.encodeStateAsUpdate(live));
        return copy;
      });
      const deltas = new Map<number, Uint8Array>();
      copies.forEach((d, i) =>
        d.on('update', (u: Uint8Array) => {
          const old = deltas.get(i);
          deltas.set(i, old ? Y.mergeUpdates([old, u]) : u);
        }),
      );
      try {
        edit(copies);
        await this.#transaction(async () => {
          for (const [i, u] of deltas)
            await this.db.run('INSERT INTO updates (doc,data) VALUES (?,?)', [pairs[i]![0], u]);
        });
        for (const [i, u] of deltas) Y.applyUpdate(pairs[i]![1], u, FROM_STORAGE);
        for (const [i, u] of deltas) this.#notify(pairs[i]![0], u);
      } finally {
        for (const d of copies) d.destroy();
      }
    });
  }

  readonly #docs = new Map<string, { doc: Y.Doc; detach: () => void }>();
  /** Entity loads in progress, so concurrent callers share one doc. */
  readonly #loading = new Map<string, Promise<Y.Doc>>();
  /** The most recent background write error. */
  #lastError: unknown;
  readonly #indexer: Indexer;
  readonly #assets: Assets;
  #closed = false;
  #revoked = false;
  #closing = new AbortController();
  get closing() {
    return this.#closing.signal;
  }
  #listeners = new Set<(name: string, update?: Uint8Array) => void>();
  #notify(name: string, update?: Uint8Array) {
    for (const listener of this.#listeners) listener(name, update);
  }

  onReplicaChange(listener: (name: string, update?: Uint8Array) => void) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async setRevoked(value: boolean) {
    if (this.#revoked === value) return;
    this.#revoked = value;
    await this.queue.run(() =>
      value
        ? this.db.run("INSERT OR REPLACE INTO meta(key,value) VALUES('revoked','1')")
        : this.db.run("DELETE FROM meta WHERE key='revoked'"),
    );
  }

  async syncBinding(): Promise<string | undefined> {
    return this.queue.run(
      async () => (await this.db.all<{ value: string }>("SELECT value FROM meta WHERE key='sync'"))[0]?.value,
    );
  }

  setSyncBinding(value: string | null) {
    return this.queue.run(() =>
      value === null
        ? this.db.run("DELETE FROM meta WHERE key='sync'")
        : this.db.run("INSERT OR REPLACE INTO meta(key,value) VALUES('sync',?)", [value]),
    );
  }

  get pendingWrites() {
    return this.store.pendingWrites;
  }

  isOpenDocument(name: string) {
    return (
      this.#named.has(name) || name === INDEX || (name.startsWith('entity/') && this.#docs.has(name.slice(7)))
    );
  }

  /** A provider uses a separate replica so sync replies cannot include uncommitted edits. */
  async loadReplica(name: string, doc: Y.Doc) {
    this.#assertOpen();
    await this.queue.idle();
    if (this.store.unwritten) await this.flush();
    await this.queue.run(() => this.store.load(name, doc));
  }

  async receiveReplica(name: string, update: Uint8Array) {
    this.#assertWritable();
    if (name === INDEX || name === 'gm-index') {
      await this.#opening.get(name);
      return this.queue.run(async () => {
        this.#assertWritable();
        const doc = name === INDEX ? this.index : this.#named.get(name)?.doc;
        if (doc) Y.applyUpdate(doc, update, this.store);
        else this.store.append(name, update);
      });
    }
    await this.#opening.get(name);

    const id = /^entity\/([^/]+)$/.exec(name)?.[1];
    if (id && this.#loading.has(id)) await this.#loading.get(id)?.catch(() => {});
    this.#assertWritable();
    const open = id ? this.#docs.get(id) : this.#named.get(name);
    if (open) Y.applyUpdate(open.doc, update, this.store);
    else {
      this.store.append(name, update);
      if (id && getEntry(this.index, id)) this.#indexer.schedule(id);
    }
  }

  replicaNames() {
    return this.queue.run(() => this.db.all<{ doc: string }>('SELECT DISTINCT doc FROM updates'));
  }

  async listAssets() {
    const rows = await this.queue.run(() =>
      this.db.all<{ hash: string; ext: string }>('SELECT hash,ext FROM assets'),
    );
    const files = new Set(await this.platform.fs.readdir(join(internal(this.dir), 'assets')));
    return rows.filter((row) => files.has(row.hash + '.' + row.ext));
  }

  async readAsset(hash: string) {
    const path = await this.assetPath(hash);
    if (!path) throw new StorageError('Missing asset');
    return this.platform.fs.readFile(path);
  }

  static async fromIndex(dir: string, index: Y.Doc, platform: Platform) {
    if (await platform.fs.exists(join(internal(dir), 'world.sqlite')))
      throw new StorageError('World already exists');
    if (worldAccess(index) === 'readonly') throw new StorageError('Unsupported world version');
    const world = await WorldStore.#openDb(dir, platform, {});
    try {
      // No entity is available for search until its first update arrives.
      await world.flush();
      world.#unwatch();
      Y.applyUpdate(world.index, Y.encodeStateAsUpdate(index));
      world.#unwatch = watchTime(world.index, world.#indexer, () => world.#indexer.scheduleAll());
      await world.flush();
      return world;
    } catch (error) {
      await world.close().catch(() => {});
      throw error;
    }
  }
  /** Stops watching the index for changes that move facts in time (see time-watch.ts). */
  #unwatch: () => void = () => {};

  private constructor(
    readonly dir: string,
    readonly index: Y.Doc,
    private readonly platform: Platform,
    private readonly db: Db,
    private readonly queue: Queue,
    private readonly store: DocStore,
    private readonly detachIndex: () => void,
  ) {
    store.onPersisted = (name, update) => this.#notify(name, update);
    index.getMap('entities').observe((event) => {
      if (event.transaction.origin !== store && event.transaction.origin !== FROM_STORAGE) return;
      for (const [id, change] of event.changes.keys) {
        if (change.action !== 'delete') {
          this.queue.push(async () => {
            if ((await db.all('SELECT 1 FROM updates WHERE doc=? LIMIT 1', [entityDocName(id)])).length)
              this.#indexer.schedule(id);
          });
          continue;
        }
        this.queue.push(async () => {
          await db.run('DELETE FROM links WHERE src = ?', [id]);
          await db.run('DELETE FROM anchors WHERE src = ?', [id]);
          await db.run('DELETE FROM search WHERE id = ?', [id]);
        });
      }
    });
    this.#indexer = new Indexer(db, queue, index, (id, fn) => this.#withDoc(id, fn));
    this.#assets = new Assets(join(internal(dir), 'assets'), platform.fs, db, queue);
  }

  /** Creates a new, empty world in `dir` (which must not already contain one). */
  static async create(
    dir: string,
    opts: { name: string; description?: string },
    platform: Platform,
    options: OpenOptions = {},
  ): Promise<WorldStore> {
    if (await platform.fs.exists(join(internal(dir), 'world.sqlite')))
      throw new StorageError(`A world already exists in ${dir}`);
    const world = await WorldStore.#openDb(dir, platform, options);
    try {
      initWorld(world.index, opts);
    } catch (e) {
      await world.close().catch(() => {});
      throw e;
    }
    return world;
  }

  /** Opens an existing world folder. */
  static async open(dir: string, platform: Platform, options: OpenOptions = {}): Promise<WorldStore> {
    if (!(await platform.fs.exists(join(internal(dir), 'world.sqlite'))))
      throw new StorageError(`No world in ${dir}`);
    const world = await WorldStore.#openDb(dir, platform, options);
    try {
      getWorldMeta(world.index); // throws if the index is missing or empty
      if (options.snapshotOnOpen ?? true) {
        await world.snapshot();
        await world.pruneSnapshots();
      }
    } catch (e) {
      await world.close().catch(() => {});
      throw e;
    }
    return world;
  }

  /** Copies a snapshot into `newDir` as a separate world with a new id. Never touches the source world. */
  static async restoreSnapshot(
    sourceDir: string,
    snapshot: string,
    newDir: string,
    platform: Platform,
    options: OpenOptions = {},
  ): Promise<WorldStore> {
    const { fs } = platform;
    if (snapshotTime(snapshot) === undefined) throw new StorageError(`Not a snapshot: ${snapshot}`);
    if (await fs.exists(join(internal(newDir), 'world.sqlite')))
      throw new StorageError(`A world already exists in ${newDir}`);
    const created = !(await fs.exists(internal(newDir)));
    try {
      await fs.mkdir(join(internal(newDir), 'assets'));
      await fs.copyFile(join(internal(sourceDir), 'snapshots', snapshot), join(internal(newDir), 'world.sqlite'));
      await copyAssets(fs, join(internal(sourceDir), 'assets'), join(internal(newDir), 'assets'));
      const world = await WorldStore.open(newDir, platform, { ...options, snapshotOnOpen: false });
      try {
        await world.setRevoked(false);
        if (world.access === 'readonly')
          throw new StorageError('This snapshot was saved by a newer WorldStack; update to restore it');
        await world.setSyncBinding(null);
        // the new folder has none of the old files; without this the mirror would read them as deleted
        await world.queue.run(() => world.db.run('DELETE FROM mirror'));
        forkWorld(world.index, `${getWorldMeta(world.index).name} (restored)`);
      } catch (e) {
        await world.close().catch(() => {});
        throw e;
      }
      return world;
    } catch (e) {
      if (created) await fs.remove(internal(newDir)).catch(() => {}); // so a retry starts clean
      throw e;
    }
  }

  static async #openDb(dir: string, platform: Platform, options: OpenOptions): Promise<WorldStore> {
    await platform.fs.mkdir(join(internal(dir), 'assets'));
    await platform.fs.mkdir(join(internal(dir), 'snapshots'));
    const db = await platform.openDb(join(internal(dir), 'world.sqlite'));
    try {
      await migrate(db);
      let world: WorldStore | undefined;
      const queue = new Queue((e) => {
        if (world) world.#lastError = e;
        options.onError?.(e);
      });
      const store = new DocStore(db, queue);
      const index = new Y.Doc();
      try {
        await store.load(INDEX, index);
      } catch (e) {
        index.destroy();
        throw new StorageError('World index could not be loaded', { cause: e });
      }
      // A world from a newer schema is read-only: its docs are never written back. (Compaction on load and
      // snapshot-on-open still write in read-only worlds; they don't change the world's content.)
      const readonly = index.getMap('meta').has('id') && worldAccess(index) === 'readonly';
      const detach = readonly ? () => {} : store.attach(INDEX, index);
      world = new WorldStore(dir, index, platform, db, queue, store, detach);
      world.#revoked = !!(await db.all("SELECT 1 FROM meta WHERE key='revoked'")).length;
      if (!readonly) {
        world.#indexer.resumeFullReindex();
        world.#unwatch = watchTime(index, world.#indexer, () => world.#indexer.scheduleAll());
      }
      return world;
    } catch (e) {
      await db.close().catch(() => {});
      throw e;
    }
  }

  /** Failed while some doc update or reindex is not yet written; `flush()` retries them. */
  get health(): Health {
    return this.store.unwritten === 0 && this.#indexer.failed === 0
      ? { ok: true }
      : { ok: false, error: this.#lastError };
  }

  /** Queues full-state writes for failed docs and reindexes for entities whose reindex failed. */
  #retry(): void {
    this.store.heal();
    this.#indexer.retry();
  }

  get access(): 'readwrite' | 'readonly' {
    return this.#revoked ? 'readonly' : worldAccess(this.index);
  }

  #assertOpen(): void {
    if (this.#closed) throw new StorageError('This world is closed');
  }

  #assertWritable(): void {
    this.#assertOpen();
    if (this.#revoked) throw new StorageError('Access to this world was revoked');
    if (this.access === 'readonly')
      throw new StorageError('This world was saved by a newer WorldStack; update to edit it');
  }

  /** Reads an entity without keeping it loaded; `fn` must not edit it (edits to an unloaded doc are not saved). */
  async withEntity<T>(id: string, fn: (doc: Y.Doc) => T): Promise<T> {
    this.#assertOpen();
    let out: T;
    await this.queue.run(() =>
      this.#withDoc(id, async (doc) => {
        out = fn(doc);
      }),
    );
    return out!;
  }

  /** The Markdown mirror of this world's folder (plan 7). Call `start()` on it, and `stop()` before closing the world. */
  mirror(options: MirrorOptions = {}): Mirror {
    this.#assertOpen();
    return new Mirror(
      this,
      this.platform.fs,
      {
        audience: () =>
          this.queue.run(
            async () =>
              (await this.db.all<{ value: string }>("SELECT value FROM meta WHERE key='mirror-role'"))[0]?.value,
          ),
        remember: (key) =>
          this.queue.run(() =>
            this.db.run("INSERT OR REPLACE INTO meta(key,value) VALUES('mirror-role',?)", [key]),
          ),
        rows: () => this.queue.run(() => this.db.all<MirrorRow>('SELECT path, entity, text FROM mirror')),
        put: (r) =>
          this.queue.run(() =>
            this.db.run('INSERT OR REPLACE INTO mirror (path, entity, text) VALUES (?, ?, ?)', [
              r.path,
              r.entity,
              r.text,
            ]),
          ),
        remove: (path) => this.queue.run(() => this.db.run('DELETE FROM mirror WHERE path = ?', [path])),
      },
      options,
    );
  }

  /** Loads (or returns the already-loaded) entity doc. Throws EntityLoadError if its data is corrupt. */
  async entity(id: string): Promise<Y.Doc> {
    this.#assertOpen();
    const open = this.#docs.get(id);
    if (open) return open.doc;
    let loading = this.#loading.get(id);
    if (!loading) {
      loading = this.#load(id);
      this.#loading.set(id, loading);
      const done = () => this.#loading.delete(id);
      loading.then(done, done);
    }
    return loading;
  }

  async #load(id: string): Promise<Y.Doc> {
    await this.queue.idle(); // a just-created or just-edited doc may still be waiting to be written
    this.#assertOpen();
    const raced = this.#docs.get(id);
    if (raced) return raced.doc;
    const doc = new Y.Doc();
    try {
      const rows = await this.store.load(entityDocName(id), doc);
      if (rows === 0) throw new StorageError('No stored data');
      entityMeta(doc);
    } catch (e) {
      doc.destroy();
      this.#assertOpen(); // the world closed while loading: report that, not a corrupt entity
      throw new EntityLoadError(id, e);
    }
    if (this.#closed) {
      doc.destroy(); // close() already released every tracked doc; this one would never be written
      this.#assertOpen();
    }
    this.#track(id, doc);
    this.#notify(entityDocName(id));
    return doc;
  }

  /**
   * Runs `fn` with the loaded doc of `id`, or a temporary one read from storage (EntityLoadError if that is corrupt).
   * Runs inside the queue, so never waits for it.
   */
  async #withDoc(id: string, fn: (doc: Y.Doc) => Promise<void>): Promise<void> {
    const open = this.#docs.get(id);
    if (open) return fn(open.doc);
    const doc = new Y.Doc();
    try {
      if ((await this.store.load(entityDocName(id), doc)) === 0)
        throw new StorageError(`No stored data for ${id}`);
      entityMeta(doc);
    } catch (e) {
      doc.destroy();
      throw new EntityLoadError(id, e);
    }
    try {
      await fn(doc);
    } finally {
      doc.destroy();
    }
  }

  #track(id: string, doc: Y.Doc): void {
    if (worldAccess(this.index) === 'readonly') {
      this.#docs.set(id, { doc, detach: () => {} });
      return;
    }
    const detachStore = this.store.attach(entityDocName(id), doc);
    const onUpdate = (_u: Uint8Array, origin: unknown) => {
      if (origin === FROM_STORAGE) return;
      // Synchronously, so the index update is persisted even if the world closes before the reindex runs.
      if (origin !== this.store)
        syncEntry(getEntry(this.index, id) ? this.index : (this.#named.get('gm-index')?.doc ?? this.index), doc);
      this.#indexer.schedule(id);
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
  async createEntity(typeId: string, name: string, target = this.index): Promise<Y.Doc> {
    this.#assertWritable();
    const { entry, doc } = createEntity(this.index, typeId, name, target);
    this.store.saveFull(entityDocName(entry.id), doc);
    this.#track(entry.id, doc);
    this.#indexer.schedule(entry.id);
    return doc;
  }

  /** Stops tracking a loaded entity doc and frees its memory. Pending writes still complete. */
  releaseEntity(id: string): void {
    const open = this.#docs.get(id);
    if (!open) return;
    open.detach();
    open.doc.destroy();
    this.#docs.delete(id);
    this.#notify(entityDocName(id));
  }

  /** Loads every entity doc of a type (e.g. for core's changeFieldKind). Corrupt docs are skipped and reported. */
  async entityDocsOfType(typeId: string): Promise<{ docs: Y.Doc[]; failed: EntityLoadError[] }> {
    this.#assertOpen();
    const docs: Y.Doc[] = [];
    const failed: EntityLoadError[] = [];
    for (const e of [...listEntries(this.index, typeId), ...listEntries(await this.named('gm-index'), typeId)]) {
      try {
        docs.push(await this.entity(e.id));
      } catch (err) {
        if (err instanceof EntityLoadError) failed.push(err);
        else throw err;
      }
    }
    return { docs, failed };
  }

  /**
   * One-time upgrade for worlds from before Plan 9: moves GM-only values out of public docs into GM docs.
   * The flag lives in gm-index (managers only) so every GM device skips it afterwards.
   * shortcut: a second GM device that runs this before receiving the flag could pull back a value revealed
   * meanwhile; callers wait until sync is idle, upgrade to a server-side migration if that ever matters.
   */
  async moveGmValues(): Promise<number> {
    this.#assertWritable();
    const gmIndex = await this.named('gm-index');
    if (gmIndex.getMap('meta').get('gmValuesMoved')) return 0;
    let moved = 0;
    for (const type of listTypes(this.index)) {
      if (!type.fields.some((f) => f.gmOnly)) continue;
      const { docs, failed } = await this.entityDocsOfType(type.id);
      if (failed.length) throw new StorageError('Some entities could not be loaded; GM-only values were not moved yet');
      for (const doc of docs) moved += moveGmValues(this.index, doc, await this.named(entityDocName(entityMeta(doc).id) + '/gm'));
    }
    gmIndex.getMap('meta').set('gmValuesMoved', true);
    return moved;
  }

  /** Full-text search over names, text fields and bodies. Every word must match as a prefix. */
  async search(input: string, limit = 20): Promise<SearchHit[]> {
    this.#assertOpen();
    return this.#indexer.search(input, limit);
  }

  /** Facts anchored to the event `id` ("Changes caused" on its page), GM-only fields included: filter for players. */
  async causedBy(id: string): Promise<CausedChange[]> {
    this.#assertOpen();
    return this.#indexer.causedBy(id);
  }

  /** Ids of entities that link to or mention `id`. */
  async backlinks(id: string): Promise<string[]> {
    this.#assertOpen();
    return this.#indexer.backlinks(id);
  }

  /** Removes the entity from the index into the trash. Its doc is kept so it can be restored. */
  async trashEntity(id: string): Promise<void> {
    this.#assertWritable();
    const owner = getEntry(this.index, id) ? this.index : await this.named('gm-index');
    const entry = getEntry(owner, id);
    if (!entry) throw new StorageError(`No entity ${id}`);
    // The entity leaves the index only once its trash row is committed, so a failure leaves it where it was.
    await this.queue.run(async () => {
      await this.#transaction(async () => {
        if (owner !== this.index)
          await this.db.run("INSERT OR REPLACE INTO meta(key,value) VALUES(?,'1')", ['secret-trash/' + id]);
        await this.db.run('INSERT OR REPLACE INTO trash (id, type_id, name, deleted_at) VALUES (?, ?, ?, ?)', [
          id,
          entry.typeId,
          entry.name,
          Date.now(),
        ]);
        await this.db.run('DELETE FROM links WHERE src = ?', [id]);
        await this.db.run('DELETE FROM anchors WHERE src = ?', [id]);
        await this.db.run('DELETE FROM search WHERE id = ?', [id]);
      });
      removeEntity(owner, id);
      this.#indexer.forget(id);
      this.releaseEntity(id);
    });
  }

  /** Runs `body` inside BEGIN/COMMIT, rolling back if it or the commit fails. Only call from a queued task. */
  async #transaction(body: () => Promise<void>): Promise<void> {
    await this.db.exec('BEGIN');
    try {
      await body();
      await this.db.exec('COMMIT');
    } catch (e) {
      await this.db.exec('ROLLBACK').catch(() => {});
      throw e;
    }
  }

  async listTrash(): Promise<TrashItem[]> {
    this.#assertOpen();
    await this.queue.idle();
    return this.db.all<TrashItem>(
      'SELECT id, type_id AS typeId, name, deleted_at AS deletedAt FROM trash ORDER BY deleted_at DESC',
    );
  }

  async restoreEntity(id: string): Promise<Y.Doc> {
    this.#assertWritable();
    const doc = await this.entity(id);
    const gm = await this.named('gm-index');
    let owner = this.index;
    // Back into the index only together with removing the trash row.
    await this.queue.run(async () => {
      let restored = false;
      try {
        await this.#transaction(async () => {
          await this.db.run('DELETE FROM trash WHERE id = ?', [id]);
          if ((await this.db.all('SELECT 1 FROM meta WHERE key=?', ['secret-trash/' + id])).length) {
            owner = gm;
            await this.db.run('DELETE FROM meta WHERE key=?', ['secret-trash/' + id]);
          }
          restoreEntry(this.index, doc, owner);
          restored = true;
        });
      } catch (e) {
        if (restored) removeEntity(owner, id); // the commit failed after the index changed
        throw e;
      }
    });
    this.#indexer.schedule(id);
    return doc;
  }

  /** Permanently deletes a trashed entity's stored data. Cannot be undone. */
  async purgeEntity(id: string): Promise<void> {
    this.#assertWritable();
    if (getEntry(this.index, id) || getEntry(await this.named('gm-index'), id))
      throw new StorageError('Only trashed entities can be purged');
    this.releaseEntity(id);
    // Rows first, then the trash row: if the second step fails the entity stays in the trash and can be purged again.
    const key = entityDocName(id) + '/gm';
    const open = this.#named.get(key);
    open?.detach();
    open?.doc.destroy();
    this.#named.delete(key);
    await this.store.purge(key);
    await this.store.purge(entityDocName(id));
    await this.queue.run(() => this.db.run('DELETE FROM meta WHERE key=?', ['secret-trash/' + id]));
    await this.queue.run(() => this.db.run('DELETE FROM trash WHERE id = ?', [id]));
  }

  /** Stores bytes once under their sha256 and returns the hash (the value image fields hold). */
  async putAsset(bytes: Uint8Array, extension: string): Promise<string> {
    this.#assertWritable();
    const hash = await this.#assets.put(bytes, extension);
    this.#notify('assets');
    return hash;
  }

  /** Absolute path of a stored asset, or undefined if this world doesn't have it. */
  async assetPath(hash: string): Promise<string | undefined> {
    this.#assertOpen();
    return this.#assets.path(hash);
  }

  /**
   * Battle maps live only in this world's database: never replicated, mirrored or sent to the server.
   * Deliberately no #notify: the sync client schedules a full sync on any notification without an update.
   */
  async listBattleMaps(): Promise<BattleMap[]> {
    this.#assertOpen();
    const rows = await this.queue.run(() => this.db.all<{ data: string }>('SELECT data FROM battlemaps'));
    const maps = rows.flatMap((row) => {
      try {
        const value: unknown = JSON.parse(row.data);
        return isBattleMap(value) ? [value] : [];
      } catch {
        return [];
      }
    });
    return maps.sort((a, b) => a.name.localeCompare(b.name));
  }

  async saveBattleMap(map: BattleMap): Promise<void> {
    this.#assertWritable();
    if (!isBattleMap(map)) throw new StorageError('Invalid battle map');
    await this.queue.run(() =>
      this.db.run('INSERT OR REPLACE INTO battlemaps(id, data, updated) VALUES (?, ?, ?)', [
        map.id,
        JSON.stringify(map),
        Date.now(),
      ]),
    );
  }

  async deleteBattleMap(id: string): Promise<void> {
    this.#assertWritable();
    await this.queue.run(() => this.db.run('DELETE FROM battlemaps WHERE id = ?', [id]));
  }

  /** Saved assistant conversations: local only, like battle maps. `data` is `{ messages, attachments }`; shapes are the caller's. */
  async listConversations(): Promise<{ id: string; title: string; updated: number }[]> {
    this.#assertOpen();
    return this.queue.run(() =>
      this.db.all<{ id: string; title: string; updated: number }>('SELECT id, title, updated FROM conversations ORDER BY updated DESC'),
    );
  }

  /** Undefined when missing or malformed. */
  async loadConversation(id: string): Promise<{ messages: unknown[]; attachments: unknown[] } | undefined> {
    this.#assertOpen();
    const [row] = await this.queue.run(() => this.db.all<{ data: string }>('SELECT data FROM conversations WHERE id = ?', [id]));
    try {
      const v = JSON.parse(row?.data ?? 'null') as { messages?: unknown; attachments?: unknown } | null;
      const ok = Array.isArray(v?.messages) && v.messages.every((m) => {
        const r = m as { role?: unknown; parts?: unknown } | null;
        return !!r && typeof r === 'object' && (r.role === 'user' || r.role === 'assistant') && Array.isArray(r.parts);
      });
      if (ok) return { messages: v.messages as unknown[], attachments: Array.isArray(v?.attachments) ? v.attachments : [] };
    } catch {}
    if (row) await this.deleteConversation(id).catch(() => {});
    return undefined;
  }

  async saveConversation(id: string, title: string, messages: unknown[], attachments: unknown[] = []): Promise<void> {
    this.#assertWritable();
    const data = JSON.stringify({ messages, attachments });
    if (!id || id.length > 200) throw new StorageError('Invalid conversation');
    if (data.length > 20_000_000) throw new StorageError('This conversation is too large to save');
    await this.queue.run(async () => {
      await this.db.run('INSERT OR REPLACE INTO conversations(id, title, data, updated) VALUES (?, ?, ?, ?)', [id, title.slice(0, 200), data, Date.now()]);
      await this.db.run('DELETE FROM conversations WHERE id NOT IN (SELECT id FROM conversations ORDER BY updated DESC LIMIT 200)');
    });
  }

  async deleteConversation(id: string): Promise<void> {
    this.#assertWritable();
    await this.queue.run(() => this.db.run('DELETE FROM conversations WHERE id = ?', [id]));
  }

  /** Rows of one kind, oldest first. Kept on this computer only: never synced, mirrored or sent to the server. */
  async listLocal(kind: string): Promise<unknown[]> {
    this.#assertOpen();
    const rows = await this.queue.run(() =>
      this.db.all<{ data: string }>('SELECT data FROM local WHERE kind = ? ORDER BY seq', [kind]),
    );
    return rows.map((r) => JSON.parse(r.data) as unknown);
  }

  async putLocal(kind: string, id: string, value: unknown): Promise<void> {
    this.#assertWritable();
    const data = JSON.stringify(value);
    if (!/^[a-z-]{1,40}$/.test(kind) || !id || id.length > 200 || data.length > 1_000_000)
      throw new StorageError('Invalid local row');
    // Replacing keeps the row's original position, so edits don't reorder lists.
    await this.queue.run(() =>
      this.db.run(
        `INSERT INTO local (kind, id, data, seq) VALUES (?, ?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM local))
       ON CONFLICT (kind, id) DO UPDATE SET data = excluded.data`,
        [kind, id, data],
      ),
    );
  }

  async deleteLocal(kind: string, id: string): Promise<void> {
    this.#assertWritable();
    await this.queue.run(() => this.db.run('DELETE FROM local WHERE kind = ? AND id = ?', [kind, id]));
  }

  /** Writes a consistent copy of world.sqlite into `.worldstack/snapshots/` and returns its file name. */
  async snapshot(at: Date = new Date()): Promise<string> {
    this.#assertOpen();
    const name = snapshotName(at);
    const path = join(internal(this.dir), 'snapshots', name);
    // Queued, so it sees every write before it and close() waits for it.
    await this.queue.run(async () => {
      if (await this.platform.fs.exists(path)) return; // taken in the same millisecond
      await this.db.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
    });
    return name;
  }

  async listSnapshots(): Promise<string[]> {
    this.#assertOpen();
    const files = await this.platform.fs.readdir(join(internal(this.dir), 'snapshots'));
    return files.filter((f) => f.endsWith('.sqlite')).sort();
  }

  /** Deletes snapshots outside the retention policy (7 daily + 4 weekly). */
  async pruneSnapshots(): Promise<string[]> {
    this.#assertOpen();
    const names = await this.listSnapshots();
    const keep = snapshotsToKeep(names);
    const removed = names.filter((n) => !keep.has(n));
    for (const n of removed) await this.platform.fs.remove(join(internal(this.dir), 'snapshots', n));
    return removed;
  }

  /**
   * Retries failed doc writes and reindexes, waits for all pending writes; rejects with the first failed write
   * since the last flush.
   */
  async flush(): Promise<void> {
    this.#assertOpen();
    this.#retry();
    await this.queue.flush();
  }

  /** Writes everything pending and closes the database. Safe to call twice; the world is unusable afterwards. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#closing.abort();
    try {
      for (const id of [...this.#docs.keys()]) this.releaseEntity(id);
      for (const { doc, detach } of this.#named.values()) {
        detach();
        doc.destroy();
      }
      this.#named.clear();
      this.detachIndex();
      this.#unwatch();
      this.#retry();
      await this.queue.flush();
    } finally {
      await this.queue.run(() => this.db.close()); // a final barrier: after every queued task
      this.index.destroy();
    }
  }
}
