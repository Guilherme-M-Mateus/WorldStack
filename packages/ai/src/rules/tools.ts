// packages/ai/src/rules/tools.ts
import type { Db } from '@worldstack/storage';
import { arg, num, schema, str } from '../args.js';
import type { Tool } from '../types.js';
import { citation, crText } from './attribution.js';
import { entryText } from './statblock.js';

/** Any word may match; ranking prefers entries matching more words and names. */
/** A whole number from 1 to 20: SQLite reads a negative LIMIT as no limit. */
const cap = (n: number) => Math.min(Math.max(Math.trunc(n) || 1, 1), 20);

export function orQuery(input: string): string | null {
  const terms = input.split(/\s+/).map((t) => t.replace(/["\p{Cc}]/gu, '')).filter(Boolean);
  return terms.length ? terms.map((t) => `"${t}"`).join(' OR ') : null;
}

type Row = { id: string; name: string; kind: string; document: string; docname: string; cr: number | null; xp: number | null; type: string | null; size: string | null; rarity: string | null; category: string | null; json: string };
const SELECT = `SELECT e.id, e.name, e.kind, e.document, d.name AS docname, e.cr, e.xp, e.type, e.size, e.rarity, e.category, e.json
  FROM entries e JOIN documents d ON d.key = e.document WHERE d.enabled = 1`;
const cite = (r: Row) => citation(r.document, r.docname, r.name);
const ids = (input: unknown) => {
  const list = arg<unknown[]>(input, 'exclude_ids', 'array', true) ?? [];
  return list.filter((x): x is string => typeof x === 'string').slice(0, 200);
};
const marks = (n: number) => new Array(n).fill('?').join(',');

export function rulesTools(db: Db): Tool[] {
  async function one(id: string, kind?: string): Promise<Row> {
    const [r] = await db.all<Row>(`${SELECT} AND e.id = ?${kind ? ' AND e.kind = ?' : ''}`, kind ? [id, kind] : [id]);
    if (!r) throw new Error(`${id} is not in the enabled rules. Search again, or tell the user the enabled books don't cover it.`);
    return r;
  }
  return [
    {
      name: 'search_rules',
      description: 'Search the enabled 5e rules books (rules sections, conditions, spells, creatures, items, feats). Returns ids, citations and snippets; read full text with get_rule.',
      schema: schema({
        query: str('Words to find'),
        kinds: { type: 'array', items: { type: 'string', enum: ['rule', 'condition', 'spell', 'creature', 'item', 'magicitem', 'feat'] } },
        limit: num('At most 20, default 8'),
      }, ['query']),
      async run(input) {
        const q = orQuery(arg<string>(input, 'query', 'string'));
        if (!q) return '[]';
        const kinds = (arg<string[]>(input, 'kinds', 'array', true) ?? []).filter((k) => typeof k === 'string');
        const limit = cap(arg<number>(input, 'limit', 'number', true) ?? 8);
        const rows = await db.all<Row & { snippet: string }>(
          `SELECT e.id, e.name, e.kind, e.document, d.name AS docname, snippet(rules_search, 2, '', '', '…', 24) AS snippet
           FROM rules_search s JOIN entries e ON e.id = s.id JOIN documents d ON d.key = e.document
           WHERE rules_search MATCH ? AND d.enabled = 1${kinds.length ? ` AND e.kind IN (${marks(kinds.length)})` : ''}
           ORDER BY bm25(rules_search, 0, 5.0, 1.0) LIMIT ?`,
          [q, ...kinds, limit],
        );
        return JSON.stringify(rows.map((r) => ({ id: r.id, kind: r.kind, cite: cite(r), snippet: r.snippet })));
      },
    },
    {
      name: 'get_rule',
      description: 'Full text of one entry from search_rules, starting with its citation.',
      schema: schema({ id: str('Entry id') }, ['id']),
      async run(input) {
        const r = await one(arg<string>(input, 'id', 'string'));
        return `${cite(r)}\n${entryText(r.kind, JSON.parse(r.json)).slice(0, 8000)}`;
      },
    },
    {
      name: 'get_statblock',
      description: 'A creature statblock as plain text, starting with its citation.',
      schema: schema({ id: str('Creature id') }, ['id']),
      async run(input) {
        const r = await one(arg<string>(input, 'id', 'string'), 'creature');
        return `${cite(r)}\n${entryText('creature', JSON.parse(r.json))}`;
      },
    },
    {
      name: 'find_monsters',
      description: 'Creatures from the enabled books matching filters, in random order (call again for different picks). Types and environments are lowercase keys such as "undead", "forest", "underdark".',
      schema: schema({
        cr_min: num('Lowest challenge rating, e.g. 0.25'), cr_max: num('Highest challenge rating'),
        type: str('Creature type key'), environment: str('Environment key'), size: str('tiny, small, medium, large, huge, gargantuan'),
        exclude_ids: { type: 'array', items: { type: 'string' } }, limit: num('At most 20, default 10'),
      }),
      async run(input) {
        const where: string[] = ["e.kind = 'creature'"];
        const params: unknown[] = [];
        const min = arg<number>(input, 'cr_min', 'number', true);
        const max = arg<number>(input, 'cr_max', 'number', true);
        if (min !== undefined) where.push('e.cr >= ?'), params.push(min);
        if (max !== undefined) where.push('e.cr <= ?'), params.push(max);
        for (const key of ['type', 'size'] as const) {
          const v = arg<string>(input, key, 'string', true);
          if (v) where.push(`e.${key} = ?`), params.push(v.toLowerCase());
        }
        const env = arg<string>(input, 'environment', 'string', true);
        if (env) where.push("(',' || e.environments || ',') LIKE ?"), params.push(`%,${env.toLowerCase()},%`);
        const skip = ids(input);
        if (skip.length) where.push(`e.id NOT IN (${marks(skip.length)})`), params.push(...skip);
        const limit = cap(arg<number>(input, 'limit', 'number', true) ?? 10);
        const rows = await db.all<Row>(`${SELECT} AND ${where.join(' AND ')} ORDER BY random() LIMIT ?`, [...params, limit] as never);
        return JSON.stringify(rows.map((r) => ({ id: r.id, name: r.name, cr: crText(r.cr ?? 0), xp: r.xp, type: r.type, size: r.size, cite: cite(r) })));
      },
    },
    {
      name: 'find_items',
      description: 'Magic items (default) or mundane items from the enabled books, by rarity and category, in random order.',
      schema: schema({
        rarity: str('common, uncommon, rare, very-rare, legendary, artifact'), category: str('Category key such as weapon, armor, wondrous-item'),
        mundane: { type: 'boolean', description: 'Search mundane items instead of magic items' },
        exclude_ids: { type: 'array', items: { type: 'string' } }, limit: num('At most 20, default 5'),
      }),
      async run(input) {
        const where = [`e.kind = ?`];
        const params: unknown[] = [arg<boolean>(input, 'mundane', 'boolean', true) ? 'item' : 'magicitem'];
        for (const key of ['rarity', 'category'] as const) {
          const v = arg<string>(input, key, 'string', true);
          if (v) where.push(`e.${key} = ?`), params.push(v.toLowerCase());
        }
        const skip = ids(input);
        if (skip.length) where.push(`e.id NOT IN (${marks(skip.length)})`), params.push(...skip);
        const limit = cap(arg<number>(input, 'limit', 'number', true) ?? 5);
        const rows = await db.all<Row>(`${SELECT} AND ${where.join(' AND ')} ORDER BY random() LIMIT ?`, [...params, limit] as never);
        return JSON.stringify(rows.map((r) => ({ id: r.id, name: r.name, rarity: r.rarity, category: r.category, cite: cite(r) })));
      },
    },
  ];
}

export function rulesPrompt(books: string[]): string {
  if (!books.length)
    return 'No rules reference is enabled. For rules questions, say you cannot check the rules, and label any answer as general guidance (**Not RAW**).';
  return [
    `Rules reference: the GM enabled these open-licensed 5e books: ${books.join(', ')}.`,
    'For any rules or mechanics question, call search_rules and get_rule first and answer only from what they return. Cite every rules claim as a Markdown link with the citation and id, like [SRD 5.2 · Grappling](rule:srd-2024_grappling).',
    "If the enabled books do not cover it, say: \"This isn't in the open rules you have enabled; it may be in the Player's Handbook or Dungeon Master's Guide.\" You may then suggest a ruling, labelled **Not RAW**.",
    'Paraphrase; do not paste long passages.',
  ].join('\n');
}
