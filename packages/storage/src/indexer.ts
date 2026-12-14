import type * as Y from 'yjs';
import { entityMeta, extractLinks, getEntry } from '@worldstack/core';
import type { Db } from './ports.js';
import type { Queue } from './queue.js';
import { ftsQuery, searchableText } from './text.js';

export interface SearchHit {
  id: string;
  name: string;
  snippet: string;
}

/** Keeps the search and links tables in step with entity docs, and queries them. */
export class Indexer {
  readonly #pending = new Set<string>();
  /** Entities whose search/link rows failed to update; reindexed again on `retry()`. */
  readonly #failed = new Map<string, Y.Doc>();

  constructor(private readonly db: Db, private readonly queue: Queue, private readonly index: Y.Doc) {}

  /** Number of entities whose reindex failed and has not yet succeeded. */
  get failed(): number {
    return this.#failed.size;
  }

  /** Queues a reindex of every entity whose reindex failed. */
  retry(): void {
    for (const [id, doc] of this.#failed) this.schedule(id, doc);
  }

  /** Queues one reindex of `id` (coalesced with any not yet started). */
  schedule(id: string, doc: Y.Doc): void {
    if (this.#pending.has(id)) return;
    this.#pending.add(id);
    this.queue.push(async () => {
      this.#pending.delete(id);
      if (getEntry(this.index, id)) {
        const { name } = entityMeta(doc);
        try {
          await this.db.exec('BEGIN');
          await this.db.run('DELETE FROM links WHERE src = ?', [id]);
          for (const dst of extractLinks(this.index, doc)) await this.db.run('INSERT INTO links (src, dst) VALUES (?, ?)', [id, dst]);
          await this.db.run('DELETE FROM search WHERE id = ?', [id]);
          await this.db.run('INSERT INTO search (id, name, body) VALUES (?, ?, ?)', [id, name, searchableText(this.index, doc)]);
          await this.db.exec('COMMIT');
        } catch (e) {
          this.#failed.set(id, doc); // first: ROLLBACK may itself fail (SQLite may have rolled back already)
          await this.db.exec('ROLLBACK').catch(() => {});
          throw e;
        }
      } // else trashed meanwhile: nothing to index
      this.#failed.delete(id);
    });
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
