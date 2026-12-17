import { isCheckpoint } from './terrain.js';
import { MAP_TYPE, isMapBase } from './maps.js';
import * as Y from 'yjs';
import { ValidationError, newId } from './schema.js';
import type { FieldDef, IndexEntry, TypeDef } from './schema.js';
import { inRange, isRange, isTimeline, rangeIssues, resolver, timelineIssues, valueAt } from './time.js';
import type { Bound, Range, Resolve } from './time.js';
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
    ...(isRange(e.get('exists')) ? { exists: structuredClone(e.get('exists') as Range) } : {}),
  };
}

export interface EntityMeta {
  id: string;
  typeId: string;
  name: string;
  exists?: Range;
}

export function entityMeta(doc: Y.Doc): EntityMeta {
  const meta = doc.getMap('meta').toJSON() as EntityMeta;
  if (typeof meta.id !== 'string' || typeof meta.typeId !== 'string') throw new ValidationError('Not an entity doc');
  return meta;
}

/** Creates the index entry and a fresh entity doc. The caller persists the doc (storage package). */
export function createEntity(index: Y.Doc, typeId: string, name: string, target = index): { entry: IndexEntry; doc: Y.Doc } {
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
  target.transact(() => {
    entriesOf(target).set(id, e);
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
 * Re-adds the index entry of an entity whose entry was removed (restoring from trash), with its existence
 * range, so event anchors to it resolve again. Owners are not kept across trash and restore; the GM reassigns them.
 */
export function restoreEntry(index: Y.Doc, doc: Y.Doc, target = index): IndexEntry {
  const { id, typeId, name, exists } = entityMeta(doc);
  if (entriesOf(target).has(id)) throw new ValidationError(`Entity already in index: ${id}`);
  if (!getType(index, typeId)) throw new ValidationError(`Unknown type: ${typeId}`);
  const e = new Y.Map<unknown>();
  target.transact(() => {
    entriesOf(target).set(id, e);
    e.set('typeId', typeId);
    e.set('name', name);
    e.set('updated', Date.now());
    e.set('owners', []);
    if (isRange(exists)) e.set('exists', structuredClone(exists));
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
 * The existence range is mirrored only when valid; otherwise the entry has none (the entity counts as timeless).
 */
export function syncEntry(index: Y.Doc, doc: Y.Doc): boolean {
  const meta = entityMeta(doc);
  const { id, typeId, name } = meta;
  // only a valid range is mirrored: anchors resolve through the index, so it must not hold what a peer made up
  const exists = isRange(meta.exists) ? meta.exists : undefined;
  const e = entriesOf(index).get(id);
  const sameExists = JSON.stringify(e?.get('exists') ?? null) === JSON.stringify(exists ?? null);
  if (!e || (e.get('name') === name && e.get('typeId') === typeId && sameExists)) return false;
  index.transact(() => {
    if (e.get('name') !== name) e.set('name', name);
    if (e.get('typeId') !== typeId) e.set('typeId', typeId);
    if (!sameExists) {
      if (exists) e.set('exists', structuredClone(exists));
      else e.delete('exists');
    }
  });
  return true;
}

/**
 * Sets when the entity exists in-world (null: timeless). Like the name, it lives in the entity doc and is mirrored
 * in the index entry, so lists and event anchors resolve without loading every entity.
 */
export function setExistence(index: Y.Doc, doc: Y.Doc, range: Range | null): void {
  if (range !== null && !isRange(range)) throw new ValidationError('Not a valid date range');
  const { id } = entityMeta(doc);
  if (!entriesOf(index).get(id)) throw new ValidationError(`Entity not in index: ${id}`);
  const meta = doc.getMap<unknown>('meta');
  if (range) meta.set('exists', structuredClone(range));
  else meta.delete('exists');
  syncEntry(index, doc);
  touch(index, id);
}

/** Ends an ongoing existence (an event concluding, a character dying) at `at`. */
export function endExistence(index: Y.Doc, doc: Y.Doc, at: Bound): void {
  setExistence(index, doc, { ...entityMeta(doc).exists, to: at });
}

/** Whether an index entry exists at `day`; timeless entries always do. */
export function existsAt(entry: IndexEntry, day: number, resolve: Resolve): boolean {
  return inRange(entry.exists, day, resolve);
}

function linkIssue(index: Y.Doc, field: FieldDef, value: unknown): string | undefined {
  if (field.kind !== 'link') return;
  const targets = isTimeline(value) ? value.timeline.flatMap((e) => e.value as string[]) : value;
  if (Array.isArray(targets)) {
    const allowed = field.options.allowedTypes ?? [];
    for (const target of targets as string[]) {
      const t = getEntry(index, target);
      if (!t) return `unknown entity ${target}`;
      if (allowed.length && !allowed.includes(t.typeId)) {
        return `${t.name} is not an allowed type`;
      }
    }
  }
}

/**
 * Sets a field's value (null clears it; so does an empty timeline). The value is copied first and the copy is what
 * gets validated and stored, so getters or prototypes can't show validation one thing and storage another.
 */
export function setField(index: Y.Doc, doc: Y.Doc, fieldId: string, input: unknown, target = doc): void {
  const { id, typeId } = entityMeta(doc);
  const field = getType(index, typeId)?.fields.find((f) => f.id === fieldId);
  if (!field) throw new ValidationError(`Unknown field: ${fieldId}`);
  let value: unknown;
  try {
    value = structuredClone(input);
  } catch {
    throw new ValidationError(`${field.label} must be plain data`); // functions, symbols, proxies, Y types
  }
  if (isTimeline(value) && value.timeline.length === 0) value = null;
  const err = validateFieldValue(field, value);
  if (err) throw new ValidationError(`${field.label} ${err}`);
  const issue = linkIssue(index, field, value);
  if (issue) throw new ValidationError(`${field.label}: ${issue}`);
  target.transact(() => {
    const values = target.getMap<unknown>('fields');
    if (value === null) values.delete(fieldId);
    else values.set(fieldId, value);
    if (target === doc) doc.getMap('attention').delete(fieldId);
  });
  if (target === doc) touch(index, id);
}

export function getFieldValues(doc: Y.Doc): Record<string, unknown> {
  return structuredClone(doc.getMap('fields').toJSON()); // toJSON hands out the stored arrays themselves
}

/** Every field's value as it was at `day`: timelines resolve to the entry covering that day (null if none). */
export function fieldValuesAt(index: Y.Doc, doc: Y.Doc, day: number): Record<string, unknown> {
  const resolve = resolver(index);
  return Object.fromEntries(Object.entries(getFieldValues(doc)).map(([k, v]) => [k, valueAt(v, day, resolve)]));
}

/** Values whose field definition was removed from the type. */
export function orphanFields(index: Y.Doc, doc: Y.Doc): Record<string, unknown> {
  const known = new Set(getType(index, entityMeta(doc).typeId)?.fields.map((f) => f.id) ?? []);
  return Object.fromEntries(Object.entries(getFieldValues(doc)).filter(([k]) => !known.has(k)));
}

/**
 * Problems with when an entity and its dated body blocks exist: unresolvable anchors and ranges that end before
 * they start. Kept and flagged, never rejected.
 */
export function existenceIssues(index: Y.Doc, doc: Y.Doc): string[] {
  const resolve = resolver(index);
  const { exists } = entityMeta(doc);
  const out = isRange(exists) ? rangeIssues(exists, resolve) : [];
  for (const b of entityBody(doc).toArray()) {
    // the block's `when` attribute (see blocks.ts, which imports this module)
    const when: unknown = b instanceof Y.XmlElement ? b.getAttribute('when') : undefined;
    if (isRange(when)) out.push(...rangeIssues(when, resolve).map((i) => `a block: ${i}`));
  }
  return out;
}

/**
 * fieldId → reason, for values that need the user's attention: stored flags (e.g. failed kind conversion)
 * plus any value that no longer fits its field, since concurrent edits can invalidate values without a flag.
 * Problems with the entity's own dates (existenceIssues) are under the key `exists`.
 */
export function attentionFields(index: Y.Doc, doc: Y.Doc): Record<string, string> {
  const values = getFieldValues(doc);
  const resolve = resolver(index);
  const out: Record<string, string> = {};
  for (const f of getType(index, entityMeta(doc).typeId)?.fields ?? []) {
    const v = values[f.id];
    if (!(f.id in values)) continue;
    if (validateFieldValue(f, v) !== null) out[f.id] = `Value does not match field kind ${f.kind}`;
    else if (f.options.allowedTypes?.length) {
      const issue = linkIssue(index, f, v);
      if (issue) out[f.id] = issue;
    }
    if (!out[f.id] && isTimeline(v)) {
      const issues = timelineIssues(v, resolve);
      if (issues.length) out[f.id] = `Timeline: ${issues.join('; ')}`;
    }
  }
  const dates = existenceIssues(index, doc);
  if (dates.length) out.exists = `Dates: ${dates.join('; ')}`;
  return { ...out, ...(doc.getMap('attention').toJSON() as Record<string, string>) };
}

/** Rich-text body (ProseMirror/TipTap via y-prosemirror). Mentions are `mention` elements with an `entityId` attribute. */
export function entityBody(doc: Y.Doc): Y.XmlFragment {
  return doc.getXmlFragment('body');
}

/** Only typed image fields grant asset access. Include dated images just like other public facts. */
export function imageHashes(doc: Y.Doc, type: TypeDef | undefined): Set<string> {
  const hashes = new Set<string>();
  if (type?.id === MAP_TYPE && doc.share.has('map')) {
    const base = doc.getMap('map').get('base');
    if (isMapBase(base)) {
      hashes.add(base.hash);
      const checkpoint=doc.getMap('map').get('checkpoint');
      if(base.kind==='terrain' && isCheckpoint(checkpoint)) hashes.add(checkpoint.hash);
      for (const level of base.tiles?.hashes ?? []) for (const hash of level) hashes.add(hash);
    }
  }
  for (const field of type?.fields ?? []) {
    if (field.kind !== 'image' || field.gmOnly) continue;
    const value = doc.getMap('fields').get(field.id);
    const values = isTimeline(value) ? value.timeline.map(e => e.value) : [value];
    for (const item of values) {
      const images = field.options.many ? item : [item];
      if (!Array.isArray(images)) continue;
      for (const hash of images) if (typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)) hashes.add(hash);
    }
  }
  return hashes;
}
