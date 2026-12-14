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
import { snapshotName, snapshotTime, snapshotsToKeep } from './snapshots.js';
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
  readonly #docs = new Map<string, { doc: Y.Doc; detach: () => void }>();
  readonly #reindexPending = new Set<string>();
  /** Entity loads in progress, so concurrent callers share one doc. */
  readonly #loading = new Map<string, Promise<Y.Doc>>();
  /** The most recent background write error. */
  #lastError: unknown;
  /** Entities whose search/link rows failed to update; reindexed again on flush. */
  readonly #reindexFailed = new Map<string, Y.Doc>();
  #closed = false;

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
    if (!(await platform.fs.exists(join(internal(dir), 'world.sqlite')))) throw new StorageError(`No world in ${dir}`);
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
  static async restoreSnapshot(sourceDir: string, snapshot: string, newDir: string, platform: Platform, options: OpenOptions = {}): Promise<WorldStore> {
    const { fs } = platform;
    if (snapshotTime(snapshot) === undefined) throw new StorageError(`Not a snapshot: ${snapshot}`);
    if (await fs.exists(join(internal(newDir), 'world.sqlite'))) throw new StorageError(`A world already exists in ${newDir}`);
    const created = !(await fs.exists(internal(newDir)));
    try {
      await fs.mkdir(join(internal(newDir), 'assets'));
      await fs.copyFile(join(internal(sourceDir), 'snapshots', snapshot), join(internal(newDir), 'world.sqlite'));
      const assetsDir = join(internal(sourceDir), 'assets');
      if (await fs.exists(assetsDir)) {
        for (const f of await fs.readdir(assetsDir)) if (!f.endsWith('.tmp')) await fs.copyFile(join(assetsDir, f), join(internal(newDir), 'assets', f));
      }
      const world = await WorldStore.open(newDir, platform, { ...options, snapshotOnOpen: false });
      try {
        if (world.access === 'readonly') throw new StorageError('This snapshot was saved by a newer WorldStack; update to restore it');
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
      return world;
    } catch (e) {
      await db.close().catch(() => {});
      throw e;
    }
  }

  /** Failed while some doc update or reindex is not yet written; `flush()` retries them. */
  get health(): Health {
    return this.store.unwritten === 0 && this.#reindexFailed.size === 0 ? { ok: true } : { ok: false, error: this.#lastError };
  }

  /** Queues full-state writes for failed docs and reindexes for entities whose reindex failed. */
  #retry(): void {
    this.store.heal();
    for (const [id, doc] of this.#reindexFailed) this.#scheduleReindex(id, doc);
  }

  get access(): 'readwrite' | 'readonly' {
    return worldAccess(this.index);
  }

  #assertOpen(): void {
    if (this.#closed) throw new StorageError('This world is closed');
  }

  #assertWritable(): void {
    this.#assertOpen();
    if (this.access === 'readonly') throw new StorageError('This world was saved by a newer WorldStack; update to edit it');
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
    return doc;
  }

  #track(id: string, doc: Y.Doc): void {
    if (this.access === 'readonly') {
      this.#docs.set(id, { doc, detach: () => {} });
      return;
    }
    const detachStore = this.store.attach(entityDocName(id), doc);
    const onUpdate = (_u: Uint8Array, origin: unknown) => {
      if (origin === FROM_STORAGE) return;
      // Synchronously, so the index update is persisted even if the world closes before the reindex runs.
      syncEntry(this.index, doc);
      this.#scheduleReindex(id, doc);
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
    this.#assertOpen();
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
      if (getEntry(this.index, id)) {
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
          this.#reindexFailed.set(id, doc);
          throw e;
        }
      } // else trashed meanwhile: nothing to index
      this.#reindexFailed.delete(id);
    });
  }

  /** Full-text search over names, text fields and bodies. Every word must match as a prefix. */
  async search(input: string, limit = 20): Promise<SearchHit[]> {
    this.#assertOpen();
    const q = ftsQuery(input);
    if (!q) return [];
    await this.queue.idle();
    return this.db.all<SearchHit>(
      `SELECT id, name, snippet(search, 2, '[', ']', '…', 8) AS snippet FROM search WHERE search MATCH ? ORDER BY rank LIMIT ?`,
      [q, limit],
    );
  }

  /** Ids of entities that link to or mention `id`. */
  async backlinks(id: string): Promise<string[]> {
    this.#assertOpen();
    await this.queue.idle();
    const rows = await this.db.all<{ src: string }>('SELECT src FROM links WHERE dst = ? ORDER BY src', [id]);
    return rows.map((r) => r.src);
  }

  /** Removes the entity from the index into the trash. Its doc is kept so it can be restored. */
  async trashEntity(id: string): Promise<void> {
    this.#assertWritable();
    const entry = getEntry(this.index, id);
    if (!entry) throw new StorageError(`No entity ${id}`);
    // The entity leaves the index only once its trash row is committed, so a failure leaves it where it was.
    await this.queue.run(async () => {
      await this.#transaction(async () => {
        await this.db.run('INSERT OR REPLACE INTO trash (id, type_id, name, deleted_at) VALUES (?, ?, ?, ?)', [id, entry.typeId, entry.name, Date.now()]);
        await this.db.run('DELETE FROM links WHERE src = ?', [id]);
        await this.db.run('DELETE FROM search WHERE id = ?', [id]);
      });
      removeEntity(this.index, id);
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
      await this.db.exec('ROLLBACK');
      throw e;
    }
  }

  async listTrash(): Promise<TrashItem[]> {
    this.#assertOpen();
    await this.queue.idle();
    return this.db.all<TrashItem>('SELECT id, type_id AS typeId, name, deleted_at AS deletedAt FROM trash ORDER BY deleted_at DESC');
  }

  async restoreEntity(id: string): Promise<Y.Doc> {
    this.#assertWritable();
    const doc = await this.entity(id);
    // Back into the index only together with removing the trash row.
    await this.queue.run(async () => {
      let restored = false;
      try {
        await this.#transaction(async () => {
          await this.db.run('DELETE FROM trash WHERE id = ?', [id]);
          restoreEntry(this.index, doc);
          restored = true;
        });
      } catch (e) {
        if (restored) removeEntity(this.index, id); // the commit failed after the index changed
        throw e;
      }
    });
    this.#scheduleReindex(id, doc);
    return doc;
  }

  /** Permanently deletes a trashed entity's stored data. Cannot be undone. */
  async purgeEntity(id: string): Promise<void> {
    this.#assertWritable();
    if (getEntry(this.index, id)) throw new StorageError('Only trashed entities can be purged');
    this.releaseEntity(id);
    // Rows first, then the trash row: if the second step fails the entity stays in the trash and can be purged again.
    await this.store.purge(entityDocName(id));
    await this.queue.run(() => this.db.run('DELETE FROM trash WHERE id = ?', [id]));
  }

  /** Stores bytes once under their sha256 and returns the hash (the value image fields hold). */
  async putAsset(bytes: Uint8Array, extension: string): Promise<string> {
    this.#assertWritable();
    const ext = extension.toLowerCase();
    if (!/^[a-z0-9]{1,8}$/.test(ext)) throw new StorageError(`Bad asset extension: ${extension}`);
    const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
    const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const { fs } = this.platform;
    const path = join(internal(this.dir), 'assets', `${hash}.${ext}`);
    // A file of the wrong size is left over from an interrupted write: rewrite it. Write-then-rename keeps it whole.
    const complete = async () => (await fs.exists(path)) && (await fs.size(path)) === bytes.length;
    if (!(await complete())) {
      const tmp = `${path}.${crypto.randomUUID()}.tmp`; // unique, so concurrent puts of the same bytes don't collide
      await fs.writeFile(tmp, bytes);
      try {
        await fs.rename(tmp, path);
      } catch (e) {
        await fs.remove(tmp);
        if (!(await complete())) throw e; // e.g. Windows refusing to replace a file another put just wrote
      }
    }
    await this.queue.run(() => this.db.run('INSERT OR IGNORE INTO assets (hash, ext, size) VALUES (?, ?, ?)', [hash, ext, bytes.length]));
    return hash;
  }

  /** Absolute path of a stored asset, or undefined if this world doesn't have it. */
  async assetPath(hash: string): Promise<string | undefined> {
    this.#assertOpen();
    await this.queue.idle();
    const [row] = await this.db.all<{ ext: string }>('SELECT ext FROM assets WHERE hash = ?', [hash]);
    return row ? join(internal(this.dir), 'assets', `${hash}.${row.ext}`) : undefined;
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
    try {
      for (const id of [...this.#docs.keys()]) this.releaseEntity(id);
      this.detachIndex();
      this.#retry();
      await this.queue.flush();
    } finally {
      await this.queue.run(() => this.db.close()); // a final barrier: after every queued task
      this.index.destroy();
    }
  }
}
