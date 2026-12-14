import * as Y from 'yjs';
import type { Db } from './ports.js';
import type { Queue } from './queue.js';

/** Origin used when applying stored updates, so they are not written back. */
export const FROM_STORAGE = Symbol('from-storage');

/** Merge a doc's rows into one once it has more than this many. */
export const COMPACT_AFTER = 500;

/**
 * Persists Y.Doc updates as rows in the `updates` table, one row per update.
 * If a write fails, later updates depend on the missing one, so the doc is marked dirty and its next write
 * (or `heal()`) stores the full state as one row instead.
 */
export class DocStore {
  readonly #dirty = new Map<string, Y.Doc>();

  constructor(
    private readonly db: Db,
    private readonly queue: Queue,
    /** Called after a heal write succeeds and no doc is dirty any more. */
    private readonly onHealed: () => void = () => {},
  ) {}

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
      this.queue.push(() => this.#write(name, doc, update));
    };
    doc.on('update', onUpdate);
    return () => doc.off('update', onUpdate);
  }

  /** True while some doc's last write failed and has not been healed yet. */
  get dirty(): boolean {
    return this.#dirty.size > 0;
  }

  /** Queues a full-state write for every doc whose last write failed. */
  heal(): void {
    for (const [name, doc] of this.#dirty) this.queue.push(() => this.#write(name, doc, undefined));
  }

  async #write(name: string, doc: Y.Doc, update: Uint8Array | undefined): Promise<void> {
    const dirty = this.#dirty.has(name);
    if (!dirty && !update) return; // already healed by an earlier task
    const data = dirty ? Y.encodeStateAsUpdate(doc) : update!;
    try {
      await this.db.run('INSERT INTO updates (doc, data) VALUES (?, ?)', [name, data]);
    } catch (e) {
      this.#dirty.set(name, doc);
      throw e;
    }
    if (dirty) {
      this.#dirty.delete(name);
      if (this.#dirty.size === 0) this.onHealed();
    }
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
