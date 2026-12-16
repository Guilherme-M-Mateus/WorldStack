import * as Y from 'yjs';
import type { Db } from './ports.js';
import type { Queue } from './queue.js';

/** Origin used when applying stored updates, so they are not written back. */
export const FROM_STORAGE = Symbol('from-storage');

/** Merge a doc's rows into one once it has more than this many. */
export const COMPACT_AFTER = 500;

/**
 * Persists Y.Doc updates as rows in the `updates` table, one row per update.
 * If a write fails, later updates depend on the missing one, so its bytes are kept and merged into the doc's
 * next write (or `heal()`), until one write succeeds.
 */
export class DocStore {
  /** Bytes of failed writes per doc name, not yet in the database. */
  readonly #unwritten = new Map<string, Uint8Array>();

  /** Fires only after SQLite has accepted the update, including healed writes. */
  onPersisted?: (name: string, update: Uint8Array) => void;

  constructor(private readonly db: Db, private readonly queue: Queue) {}

  /** Applies every stored (and not yet written) update for `name` to `doc`. Throws if the data cannot be decoded. */
  async load(name: string, doc: Y.Doc): Promise<number> {
    const rows = await this.db.all<{ data: Uint8Array }>('SELECT data FROM updates WHERE doc = ? ORDER BY id', [name]);
    const pending = this.#unwritten.get(name);
    const updates = [...rows.map((r) => r.data), ...(pending ? [pending] : [])];
    if (updates.length > 0) Y.applyUpdate(doc, Y.mergeUpdates(updates), FROM_STORAGE);
    if (rows.length > COMPACT_AFTER) this.compact(name, doc);
    return updates.length;
  }

  /** Persists every future update of `doc`. Returns a function that stops persisting. */
  pendingWrites = 0;

  attach(name: string, doc: Y.Doc): () => void {
    const onUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === FROM_STORAGE) return;
      this.pendingWrites++;
      this.queue.push(() => this.#write(name, update).finally(() => { this.pendingWrites--; }));
    };
    doc.on('update', onUpdate);
    return () => doc.off('update', onUpdate);
  }

  /** Number of docs with updates that failed to be written. */
  get unwritten(): number {
    return this.#unwritten.size;
  }

  /** Queues another attempt for every doc with unwritten updates. */
  heal(): void {
    for (const name of this.#unwritten.keys()) this.queue.push(() => this.#write(name));
  }

  async #write(name: string, update?: Uint8Array): Promise<void> {
    const pending = this.#unwritten.get(name);
    const data = pending && update ? Y.mergeUpdates([pending, update]) : (pending ?? update);
    if (!data) return; // already written by an earlier task
    try {
      await this.db.run('INSERT INTO updates (doc, data) VALUES (?, ?)', [name, data]);
    } catch (e) {
      this.#unwritten.set(name, data);
      throw e;
    }
    this.#unwritten.delete(name);
    this.onPersisted?.(name, data);
  }

  append(name: string, update: Uint8Array) {
    this.queue.push(() => this.#write(name, update));
  }

  /** Writes the doc's full state as one row (used for docs created in memory). */
  saveFull(name: string, doc: Y.Doc): void {
    const state = Y.encodeStateAsUpdate(doc);
    this.queue.push(() => this.#write(name, state));
  }

  /** Replaces all rows of `name` with one row holding the full state. Queued after pending writes; a failure rolls back. */
  compact(name: string, doc: Y.Doc): void {
    this.queue.push(async () => {
      const state = Y.encodeStateAsUpdate(doc);
      await this.db.exec('BEGIN');
      try {
        await this.db.run('DELETE FROM updates WHERE doc = ?', [name]);
        await this.db.run('INSERT INTO updates (doc, data) VALUES (?, ?)', [name, state]);
        await this.db.exec('COMMIT');
      } catch (e) {
        await this.db.exec('ROLLBACK').catch(() => {});
        throw e;
      }
    });
  }

  /** Deletes every stored and unwritten update of `name`. Its error goes to the caller. */
  purge(name: string): Promise<void> {
    return this.queue.run(async () => {
      this.#unwritten.delete(name);
      await this.db.run('DELETE FROM updates WHERE doc = ?', [name]);
    });
  }
}
