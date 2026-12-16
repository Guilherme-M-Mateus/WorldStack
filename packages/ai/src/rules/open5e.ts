// packages/ai/src/rules/open5e.ts
import type { Db } from '@worldstack/storage';
import { shortName } from './attribution.js';
import { entryText } from './statblock.js';

export const API = 'https://api.open5e.com/v2/';
export const ENDPOINTS = { creature: 'creatures', spell: 'spells', item: 'items', magicitem: 'magicitems', condition: 'conditions', rule: 'rules', feat: 'feats' } as const;
export type Kind = keyof typeof ENDPOINTS;
type Fetch = (path: string) => Promise<string>;
type O = Record<string, any>;

async function* pages(fetch: Fetch, first: string): AsyncGenerator<O[]> {
  let path: string | null = first;
  while (path) {
    const page = JSON.parse(await fetch(path)) as { results?: O[]; next?: string | null };
    // A reply without a results list must not count as an empty last page: that would replace a book with part of it.
    if (!Array.isArray(page.results)) throw new Error('Unexpected reply from Open5e');
    yield page.results;
    if (!page.next) break;
    if (!page.next.startsWith(API)) throw new Error('Unexpected link from Open5e: ' + page.next);
    path = page.next.slice(API.length);
  }
}

export async function refreshDocuments(db: Db, fetch: Fetch): Promise<void> {
  for await (const list of pages(fetch, 'documents/?limit=100&format=json'))
    for (const d of list)
      await db.run(
        `INSERT INTO documents (key, name, short, gamesystem, publisher, licenses, permalink, enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET name = excluded.name, short = excluded.short, gamesystem = excluded.gamesystem,
           publisher = excluded.publisher, licenses = excluded.licenses, permalink = excluded.permalink`,
        [d.key, d.name, shortName(d.key, d.display_name ?? d.name), d.gamesystem?.key ?? '', d.publisher?.name ?? '',
          (d.licenses ?? []).map((l: O) => l.name).join(', '), d.permalink ?? '', d.key === 'srd-2024' ? 1 : 0],
      );
}

function row(kind: Kind, o: O, document: string): unknown[] {
  return [
    o.key, document, kind, o.name,
    kind === 'creature' ? o.challenge_rating ?? null : null,
    kind === 'creature' ? o.experience_points ?? null : null,
    o.type?.key ?? (kind === 'spell' ? o.school?.key ?? null : null),
    o.size?.key ?? null,
    (o.environments ?? []).map((e: O) => e.key).join(',') || null,
    o.rarity?.key ?? null,
    o.category?.key ?? null,
    JSON.stringify(o),
  ];
}

/** Downloads one book and replaces its entries in a single transaction. */
export async function importDocument(db: Db, fetch: Fetch, key: string, onProgress?: (p: string) => void): Promise<void> {
  if (!/^[a-z0-9-]{1,60}$/.test(key)) throw new Error('Invalid book');
  const rows: unknown[][] = [];
  for (const [kind, endpoint] of Object.entries(ENDPOINTS) as [Kind, string][]) {
    onProgress?.(`${endpoint}…`);
    for await (const list of pages(fetch, `${endpoint}/?document__key=${key}&format=json&limit=200`))
      for (const o of list) rows.push(row(kind, o, key));
  }
  await db.exec('BEGIN');
  try {
    await db.run('DELETE FROM rules_search WHERE id IN (SELECT id FROM entries WHERE document = ?)', [key]);
    await db.run('DELETE FROM entries WHERE document = ?', [key]);
    for (const r of rows) {
      await db.run('INSERT OR REPLACE INTO entries (id, document, kind, name, cr, xp, type, size, environments, rarity, category, json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', r as never);
      const o = JSON.parse(r[11] as string);
      await db.run('INSERT INTO rules_search (id, name, body) VALUES (?, ?, ?)', [r[0], r[3], entryText(r[2] as string, o)] as never);
    }
    await db.run('UPDATE documents SET fetched = ? WHERE key = ?', [Date.now(), key]);
    await db.exec('COMMIT');
  } catch (e) {
    await db.exec('ROLLBACK').catch(() => {});
    throw e;
  }
  onProgress?.(`${rows.length} entries`);
}

export async function removeDocument(db: Db, key: string): Promise<void> {
  await db.exec('BEGIN');
  try {
    await db.run('DELETE FROM rules_search WHERE id IN (SELECT id FROM entries WHERE document = ?)', [key]);
    await db.run('DELETE FROM entries WHERE document = ?', [key]);
    await db.run('UPDATE documents SET fetched = NULL, enabled = 0 WHERE key = ?', [key]);
    await db.exec('COMMIT');
  } catch (e) {
    await db.exec('ROLLBACK').catch(() => {});
    throw e;
  }
}
