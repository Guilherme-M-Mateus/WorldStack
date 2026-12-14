import * as Y from 'yjs';
import { ValidationError, newId } from './schema.js';
import type { IndexEntry } from './schema.js';
import { getType } from './types.js';
import { validateFieldValue } from './validate.js';

type YMap = Y.Map<unknown>;

const entriesOf = (index: Y.Doc) => index.getMap<YMap>('entities');

function readEntry(id: string, e: YMap): IndexEntry {
  return {
    id,
    typeId: e.get('typeId') as string,
    name: e.get('name') as string,
    updated: e.get('updated') as number,
    owners: [...((e.get('owners') ?? []) as string[])],
  };
}

export interface EntityMeta {
  id: string;
  typeId: string;
  name: string;
}

export function entityMeta(doc: Y.Doc): EntityMeta {
  const meta = doc.getMap('meta').toJSON() as EntityMeta;
  if (typeof meta.id !== 'string' || typeof meta.typeId !== 'string') throw new ValidationError('Not an entity doc');
  return meta;
}

/** Creates the index entry and a fresh entity doc. The caller persists the doc (storage package). */
export function createEntity(index: Y.Doc, typeId: string, name: string): { entry: IndexEntry; doc: Y.Doc } {
  if (!getType(index, typeId)) throw new ValidationError(`Unknown type: ${typeId}`);
  if (typeof name !== 'string' || !name.trim()) throw new ValidationError('Entity name is required');
  const id = newId();
  const doc = new Y.Doc();
  doc.transact(() => {
    const meta = doc.getMap<unknown>('meta');
    meta.set('id', id);
    meta.set('typeId', typeId);
    meta.set('name', name.trim());
  });
  const e = new Y.Map<unknown>();
  index.transact(() => {
    entriesOf(index).set(id, e);
    e.set('typeId', typeId);
    e.set('name', name.trim());
    e.set('updated', Date.now());
    e.set('owners', []);
  });
  return { entry: readEntry(id, e), doc };
}

export function getEntry(index: Y.Doc, id: string): IndexEntry | undefined {
  const e = entriesOf(index).get(id);
  return e ? readEntry(id, e) : undefined;
}

export function listEntries(index: Y.Doc, typeId?: string): IndexEntry[] {
  return [...entriesOf(index).entries()]
    .map(([id, e]) => readEntry(id, e))
    .filter((e) => typeId === undefined || e.typeId === typeId);
}

/**
 * Re-adds the index entry of an entity whose entry was removed (restoring from trash).
 * Owners are not kept across trash and restore; the GM reassigns them.
 */
export function restoreEntry(index: Y.Doc, doc: Y.Doc): IndexEntry {
  const { id, typeId, name } = entityMeta(doc);
  if (entriesOf(index).has(id)) throw new ValidationError(`Entity already in index: ${id}`);
  if (!getType(index, typeId)) throw new ValidationError(`Unknown type: ${typeId}`);
  const e = new Y.Map<unknown>();
  index.transact(() => {
    entriesOf(index).set(id, e);
    e.set('typeId', typeId);
    e.set('name', name);
    e.set('updated', Date.now());
    e.set('owners', []);
  });
  return readEntry(id, e);
}

/** Removes the index entry. Deleting or trashing the entity doc itself is the storage layer's job. */
export function removeEntity(index: Y.Doc, id: string): void {
  entriesOf(index).delete(id);
}

/** Minimum age of an entry's `updated` before a value edit rewrites it; each write broadcasts an index update. */
export const TOUCH_INTERVAL_MS = 60_000;

function touch(index: Y.Doc, id: string): void {
  const e = entriesOf(index).get(id);
  const now = Date.now();
  if (e && now - ((e.get('updated') as number | undefined) ?? 0) > TOUCH_INTERVAL_MS) e.set('updated', now);
}

/** Name lives in both the index entry and the entity doc; always change it here. */
export function renameEntity(index: Y.Doc, doc: Y.Doc, name: string): void {
  if (typeof name !== 'string' || !name.trim()) throw new ValidationError('Entity name is required');
  const { id } = entityMeta(doc);
  const e = entriesOf(index).get(id);
  if (!e) throw new ValidationError(`Entity not in index: ${id}`);
  doc.getMap('meta').set('name', name.trim());
  index.transact(() => {
    e.set('name', name.trim());
    e.set('updated', Date.now());
  });
}

/**
 * The entity doc is the source of truth for name and typeId; concurrent renames can leave the index entry
 * disagreeing with it. Storage/sync must call this whenever an entity doc changes. Returns whether it wrote.
 */
export function syncEntry(index: Y.Doc, doc: Y.Doc): boolean {
  const { id, typeId, name } = entityMeta(doc);
  const e = entriesOf(index).get(id);
  if (!e || (e.get('name') === name && e.get('typeId') === typeId)) return false;
  index.transact(() => {
    if (e.get('name') !== name) e.set('name', name);
    if (e.get('typeId') !== typeId) e.set('typeId', typeId);
  });
  return true;
}

export function setField(index: Y.Doc, doc: Y.Doc, fieldId: string, value: unknown): void {
  const { id, typeId } = entityMeta(doc);
  const field = getType(index, typeId)?.fields.find((f) => f.id === fieldId);
  if (!field) throw new ValidationError(`Unknown field: ${fieldId}`);
  const err = validateFieldValue(field, value);
  if (err) throw new ValidationError(`${field.label} ${err}`);
  if (field.kind === 'link' && Array.isArray(value)) {
    const allowed = field.options.allowedTypes ?? [];
    for (const target of value as string[]) {
      const t = getEntry(index, target);
      if (!t) throw new ValidationError(`${field.label}: unknown entity ${target}`);
      if (allowed.length && !allowed.includes(t.typeId)) {
        throw new ValidationError(`${field.label}: ${t.name} is not an allowed type`);
      }
    }
  }
  doc.transact(() => {
    const values = doc.getMap<unknown>('fields');
    if (value === null) values.delete(fieldId);
    else values.set(fieldId, Array.isArray(value) ? [...(value as unknown[])] : value);
    doc.getMap('attention').delete(fieldId);
  });
  touch(index, id);
}

export function getFieldValues(doc: Y.Doc): Record<string, unknown> {
  return structuredClone(doc.getMap('fields').toJSON()); // toJSON hands out the stored arrays themselves
}

/** Values whose field definition was removed from the type. */
export function orphanFields(index: Y.Doc, doc: Y.Doc): Record<string, unknown> {
  const known = new Set(getType(index, entityMeta(doc).typeId)?.fields.map((f) => f.id) ?? []);
  return Object.fromEntries(Object.entries(getFieldValues(doc)).filter(([k]) => !known.has(k)));
}

/**
 * fieldId → reason, for values that need the user's attention: stored flags (e.g. failed kind conversion)
 * plus any value that no longer fits its field, since concurrent edits can invalidate values without a flag.
 */
export function attentionFields(index: Y.Doc, doc: Y.Doc): Record<string, string> {
  const values = getFieldValues(doc);
  const out: Record<string, string> = {};
  for (const f of getType(index, entityMeta(doc).typeId)?.fields ?? []) {
    if (f.id in values && validateFieldValue(f, values[f.id]) !== null) out[f.id] = `Value does not match field kind ${f.kind}`;
  }
  return { ...out, ...(doc.getMap('attention').toJSON() as Record<string, string>) };
}

/** Rich-text body (ProseMirror/TipTap via y-prosemirror). Mentions are `mention` elements with an `entityId` attribute. */
export function entityBody(doc: Y.Doc): Y.XmlFragment {
  return doc.getXmlFragment('body');
}
