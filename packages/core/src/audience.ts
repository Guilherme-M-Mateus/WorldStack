import * as Y from 'yjs';
import { createEntity, getEntry, removeEntity } from './entity.js';
import type { IndexEntry } from './schema.js';

export type Audience = { role: 'owner' | 'gm' | 'viewer' } | { role: 'player'; userId: string };
export type Snippet = {
  snippetId: string;
  entityId: string;
  kind: 'text' | 'field' | 'entity';
  at: number;
  fieldId?: string;
  value?: unknown;
  body?: Y.XmlFragment;
};
export type Known = { userId: string; entries: IndexEntry[]; snippets: Snippet[] };
const valid = (v: Audience) => manager(v) || v?.role === 'viewer' || (v?.role === 'player' && !!v.userId);
export const manager = (v: Audience) => v?.role === 'owner' || v?.role === 'gm';
const own = (v: Audience, k?: Known) => (v.role === 'player' && k?.userId === v.userId ? k : undefined);
export function visibleEntries(v: Audience, pub: IndexEntry[], hidden: IndexEntry[], k?: Known) {
  if (!valid(v)) return [];
  const out = new Map(pub.map((e) => [e.id, e]));
  for (const e of manager(v) ? hidden : (own(v, k)?.entries ?? [])) if (!out.has(e.id)) out.set(e.id, e);
  return [...out.values()];
}
export function visiblePage(
  v: Audience,
  id: string,
  pub: Record<string, unknown>,
  secret: Record<string, unknown>,
  k?: Known,
) {
  if (!valid(v)) return { fields: {} as Record<string, unknown>, gm: false, snippets: [] as Snippet[] };
  const snippets = (own(v, k)?.snippets ?? []).filter((s) => s.entityId === id);
  const fields = manager(v)
    ? { ...secret }
    : Object.fromEntries(
        snippets.filter((s) => s.kind === 'field' && s.fieldId).map((s) => [s.fieldId!, s.value]),
      );
  return { fields: { ...fields, ...pub }, gm: manager(v), snippets };
}
export function putEntry(index: Y.Doc, entry: IndexEntry) {
  const { id, ...rest } = structuredClone(entry);
  index.getMap<Y.Map<unknown>>('entities').set(id, new Y.Map<unknown>(Object.entries(rest)));
}
export function moveEntry(from: Y.Doc, to: Y.Doc, id: string) {
  const e = getEntry(from, id);
  if (!e || getEntry(to, id)) throw Error('Visibility changed. Reload the page.');
  putEntry(to, e);
  removeEntity(from, id);
}
export function createTableEntity(
  index: Y.Doc,
  gm: Y.Doc,
  type: string,
  name: string,
  visibility: 'secret' | 'public' = 'secret',
) {
  return createEntity(index, type, name, visibility === 'secret' ? gm : index);
}
export function assign(index: Y.Doc, id: string, ids: string[], players: string[]) {
  const e = index.getMap<Y.Map<unknown>>('entities').get(id);
  if (!e || ids.some((uid) => !players.includes(uid))) throw Error('Refresh players and entity');
  e.set('owners', [...new Set(ids)]);
}
export function pinned(entries: IndexEntry[], v: Audience) {
  if (v.role !== 'player') return entries;
  const rank = (e: IndexEntry) => Number(e.owners.includes(v.userId));
  return entries.slice().sort((a, b) => rank(b) - rank(a));
}
