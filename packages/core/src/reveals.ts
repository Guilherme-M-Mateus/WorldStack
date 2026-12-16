import * as Y from 'yjs';
import { entityBody, entityMeta, getFieldValues, listEntries, removeEntity, setField } from './entity.js';
import { getType } from './types.js';
import { putEntry, type Known, type Snippet } from './audience.js';
import { newId, type IndexEntry } from './schema.js';

export type Source =
  | { kind: 'field'; fieldId: string; value: unknown }
  | { kind: 'entity'; entry: IndexEntry; doc: Y.Doc }
  | { kind: 'text'; body: Y.XmlFragment };
export type Reveal = Pick<Snippet, 'snippetId' | 'kind' | 'fieldId' | 'at'> & {
  userId: string;
  sourceHash: string;
};
const records = (g: Y.Doc) => g.getMap<Reveal>('reveals');
const rows = (k: Y.Doc) => k.getMap<Y.Map<unknown>>('snippets');
export function readKnown(k: Y.Doc, userId: string): Known {
  return {
    userId,
    entries: listEntries(k),
    snippets: [...rows(k)].map(([snippetId, m]) => ({ ...Object.fromEntries(m), snippetId }) as Snippet),
  };
}
export function appendRich(to: Y.XmlFragment, from: Y.XmlFragment) {
  const nodes = from.toArray().map((n) => {
    if (n instanceof Y.XmlElement || n instanceof Y.XmlText) return n.clone();
    throw Error('Unsupported rich text');
  });
  to.insert(to.length, nodes);
}
export function publishText(to: Y.XmlFragment, selection: Y.XmlFragment, cut: () => void) {
  if (!selection.length) throw Error('Select text first');
  appendRich(to, selection);
  cut();
}
export function publishField(index: Y.Doc, doc: Y.Doc, g: Y.Doc, id: string) {
  const fields = g.getMap('fields');
  if (!fields.has(id) || doc.getMap('fields').has(id)) throw Error('Check field visibility');
  setField(index, doc, id, fields.get(id));
  fields.delete(id);
}
function xml(f: Y.XmlFragment): unknown[] {
  return f.toArray().map((n) => {
    if (n instanceof Y.XmlText) return n.toDelta();
    if (n instanceof Y.XmlElement) return [n.nodeName, n.getAttributes(), xml(n)];
    throw Error('Unsupported node');
  });
}
function capture(s: Source) {
  const d = new Y.Doc();
  const body = entityBody(d);
  if (s.kind !== 'field') appendRich(body, s.kind === 'text' ? s.body : entityBody(s.doc));
  const entry = s.kind === 'entity' ? structuredClone(s.entry) : undefined;
  const value =
    s.kind === 'entity' ? getFieldValues(s.doc) : s.kind === 'field' ? structuredClone(s.value) : undefined;
  const fieldId = s.kind === 'field' ? s.fieldId : undefined;
  const data = JSON.stringify([s.kind, fieldId, value, entry && { ...entry, updated: 0 }, xml(body)], (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((key) => [key, v[key]]),
        )
      : v,
  );
  return { entry, value, fieldId, body, data };
}
async function digest(data: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}
export const sourceHash = (s: Source) => digest(capture(s).data);
export async function share(g: Y.Doc, k: Y.Doc, userId: string, entityId: string, s: Source): Promise<Reveal> {
  const { entry, value, fieldId, body, data } = capture(s);
  if (entry && entry.id !== entityId) throw Error('Wrong entity');
  if (s.kind === 'field' && value === undefined) throw Error('Field is empty');
  const sourceHash = await digest(data);
  // Text selections have no stable source range. Never offer Update for them.
  const prior =
    s.kind === 'text'
      ? undefined
      : [...records(g).values()].find((r) => r.userId === userId && r.kind === s.kind && r.fieldId === fieldId);
  const snippetId = prior?.snippetId ?? newId(),
    at = Date.now();
  const r: Reveal = { snippetId, userId, kind: s.kind, sourceHash, at, ...(fieldId ? { fieldId } : {}) };
  k.transact(() => {
    if (entry) putEntry(k, entry);
    const m = new Y.Map<unknown>();
    rows(k).set(snippetId, m);
    m.set('entityId', entityId);
    m.set('kind', s.kind);
    m.set('at', at);
    if (fieldId) m.set('fieldId', fieldId);
    if (value !== undefined) m.set('value', value);
    if (s.kind !== 'field') m.set('body', body.clone());
  });
  records(g).set(snippetId, r);
  return r;
}
export function unshare(g: Y.Doc, k: Y.Doc, userId: string, id: string) {
  const r = records(g).get(id),
    m = rows(k).get(id);
  if (!r || r.userId !== userId || !m) throw Error('Reload reveals');
  const entity = m.get('entityId') as string;
  const gone = [id];
  k.transact(() => {
    rows(k).delete(id);
    if (
      r.kind === 'entity' &&
      ![...rows(k).values()].some((x) => x.get('kind') === 'entity' && x.get('entityId') === entity)
    ) {
      removeEntity(k, entity);
      // Without the entity the player cannot open its page, so its field and text snippets go too
      for (const [sid, x] of [...rows(k)]) if (x.get('entityId') === entity) { rows(k).delete(sid); gone.push(sid); }
    }
  });
  for (const sid of gone) records(g).delete(sid);
}

/**
 * Before Plan 9, GM-only field values were stored in the public doc (mirror and AI imports).
 * Moves them into the entity's GM doc so they are not shown as revealed; returns how many moved.
 * Run once per world (see WorldStore.moveGmValues): after that a GM-only value in the public doc means "revealed".
 */
export function moveGmValues(index: Y.Doc, doc: Y.Doc, gm: Y.Doc): number {
  const type = getType(index, entityMeta(doc).typeId);
  const pub = doc.getMap<unknown>('fields'), secret = gm.getMap<unknown>('fields');
  const ids = (type?.fields ?? []).filter((f) => f.gmOnly && pub.has(f.id)).map((f) => f.id);
  if (!ids.length) return 0;
  gm.transact(() => { for (const id of ids) if (!secret.has(id)) secret.set(id, structuredClone(pub.get(id))); });
  doc.transact(() => { for (const id of ids) pub.delete(id); });
  return ids.length;
}
