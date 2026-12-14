import type * as Y from 'yjs';
import { entityMeta, extractAnchors, extractLinks, getEntry, listEntries } from '@worldstack/core';
import type { Anchor } from '@worldstack/core';
import { REINDEX_PENDING } from './migrate.js';
import { EntityLoadError } from './ports.js';
import type { Db } from './ports.js';
import type { Queue } from './queue.js';
import { ftsQuery, searchableText } from './text.js';

/** An entity fact anchored to an event. */
export interface CausedChange {
  id: string;
  where: Anchor['where'];
}

const placeOf = (where: Anchor['where']) => (typeof where === 'string' ? where : `field:${where.field}`);
const whereOf = (place: string): Anchor['where'] =>
  place.startsWith('field:') ? { field: place.slice(6) } : (place as 'exists' | 'block');

/** How many events deep a chain of anchored existences is followed when an event moves. */
const MAX_CHAIN = 64;
/** Ids per `IN (...)` query, well under SQLite's bound-parameter limit. */
const BATCH = 500;

export interface SearchHit {
  id: string;
  name: string;
  snippet: string;
}

/** Keeps the search, links and anchors tables in step with entity docs, and queries them. */
export class Indexer {
  readonly #pending = new Set<string>();
  /** Entities whose search/link rows failed to update; reindexed again on `retry()`. */
  readonly #failed = new Set<string>();
  /** The failed entities whose doc could not be loaded: retrying them every open would not help, so they don't keep `reindex_pending` set. */
  readonly #corrupt = new Set<string>();
  /** A full reindex asked for by the database's `reindex_pending` flag is under way. */
  #fullPending = false;

  /**
   * `withDoc` runs `fn` with the entity's current doc, loaded if need be (it runs inside a queued task, so it must
   * not wait for the queue).
   */
  constructor(
    private readonly db: Db,
    private readonly queue: Queue,
    private readonly index: Y.Doc,
    private readonly withDoc: (id: string, fn: (doc: Y.Doc) => Promise<void>) => Promise<void>,
  ) {}

  /** Number of entities whose reindex failed and has not yet succeeded. */
  get failed(): number {
    return this.#failed.size;
  }

  /** Queues a reindex of every entity whose reindex failed. */
  retry(): void {
    for (const id of this.#failed) this.schedule(id);
    if (this.#fullPending) this.#clearFullWhenDone();
  }

  /**
   * Reindexes every entity if the database asks for it (`reindex_pending`), clearing the flag only once every
   * reindex has succeeded; until then each `retry()` tries to clear it again, and a later open starts over.
   */
  resumeFullReindex(): void {
    this.queue.push(async () => {
      const rows = await this.db.all('SELECT 1 FROM meta WHERE key = ?', [REINDEX_PENDING]);
      if (!rows.length) return;
      this.#fullPending = true;
      this.scheduleAll();
      this.#clearFullWhenDone();
    });
  }

  /** Queued after the reindexes it waits for: clears the flag if none of them (or any other) has failed. */
  #clearFullWhenDone(): void {
    this.queue.push(async () => {
      if (!this.#fullPending || this.#failed.size > this.#corrupt.size) return;
      await this.db.run('DELETE FROM meta WHERE key = ?', [REINDEX_PENDING]);
      this.#fullPending = false;
    });
  }

  /** Forgets a failed reindex of `id` (it left the index, so there is nothing to retry). */
  forget(id: string): void {
    this.#failed.delete(id);
    this.#corrupt.delete(id);
  }

  /** Queues one reindex of `id` (coalesced with any not yet started). It indexes the entity's doc as of when it runs. */
  schedule(id: string): void {
    if (this.#pending.has(id)) return;
    this.#pending.add(id);
    this.queue.push(async () => {
      this.#pending.delete(id);
      if (getEntry(this.index, id)) {
        try {
          await this.withDoc(id, async (doc) => {
            const { name } = entityMeta(doc);
            await this.db.exec('BEGIN');
            await this.db.run('DELETE FROM links WHERE src = ?', [id]);
            for (const dst of extractLinks(this.index, doc)) await this.db.run('INSERT INTO links (src, dst) VALUES (?, ?)', [id, dst]);
            await this.db.run('DELETE FROM anchors WHERE src = ?', [id]);
            for (const a of extractAnchors(this.index, doc)) {
              await this.db.run('INSERT INTO anchors (event, src, place) VALUES (?, ?, ?)', [a.event, id, placeOf(a.where)]);
            }
            await this.db.run('DELETE FROM search WHERE id = ?', [id]);
            await this.db.run('INSERT INTO search (id, name, body) VALUES (?, ?, ?)', [id, name, searchableText(this.index, doc)]);
            await this.db.exec('COMMIT');
          });
        } catch (e) {
          this.#failed.add(id); // first: ROLLBACK may itself fail (SQLite may have rolled back already)
          if (e instanceof EntityLoadError) this.#corrupt.add(id);
          else this.#corrupt.delete(id);
          await this.db.exec('ROLLBACK').catch(() => {});
          throw e;
        }
      } // else trashed meanwhile: nothing to index
      this.#failed.delete(id);
      this.#corrupt.delete(id);
    });
  }

  /** Reindexes every entity in the index (the campaign date moved, or derived tables were added). */
  scheduleAll(): void {
    for (const e of listEntries(this.index)) this.schedule(e.id);
  }

  /**
   * Reindexes every entity with facts anchored to `event` (its dates moved, or it left or rejoined the index, so
   * their values at a date did too). Follows chains: an entity whose existence is anchored to `event` moves with
   * it, so facts anchored to that entity are reindexed too, up to MAX_CHAIN levels deep.
   */
  scheduleAnchoredTo(event: string): void {
    this.queue.push(async () => {
      const seen = new Set([event]);
      let frontier = [event];
      for (let level = 0; frontier.length && level < MAX_CHAIN; level++) {
        const next: string[] = [];
        for (let i = 0; i < frontier.length; i += BATCH) {
          const ids = frontier.slice(i, i + BATCH);
          const rows = await this.db.all<{ src: string; place: string }>(
            `SELECT DISTINCT src, place FROM anchors WHERE event IN (${ids.map(() => '?').join(', ')})`,
            ids,
          );
          for (const r of rows) {
            this.schedule(r.src);
            if (r.place === 'exists' && !seen.has(r.src)) {
              seen.add(r.src);
              next.push(r.src);
            }
          }
        }
        frontier = next;
      }
    });
  }

  /**
   * Facts anchored to `event`, for its "Changes caused" list. Includes facts in GM-only fields: callers serving
   * players must filter them out.
   */
  async causedBy(event: string): Promise<CausedChange[]> {
    await this.queue.idle();
    const rows = await this.db.all<{ src: string; place: string }>('SELECT src, place FROM anchors WHERE event = ? ORDER BY src, place', [event]);
    return rows.map((r) => ({ id: r.src, where: whereOf(r.place) }));
  }

  /** Full-text search over names, text fields and bodies. Every word must match as a prefix. */
  async search(input: string, limit: number): Promise<SearchHit[]> {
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
    await this.queue.idle();
    const rows = await this.db.all<{ src: string }>('SELECT src FROM links WHERE dst = ? ORDER BY src', [id]);
    return rows.map((r) => r.src);
  }
}
