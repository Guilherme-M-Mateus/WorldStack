import { MAP_TYPE } from './maps.js';
import * as Y from 'yjs';
import { formatDate } from './calendar.js';
import { parseDate } from './parse-date.js';
import { defaultCalendar } from './calendars.js';
import { convertValue } from './convert.js';
import type { DateText } from './convert.js';
import { FIELD_KINDS, ValidationError, newId } from './schema.js';
import type { FieldDef, FieldKind, FieldOptions, NewFieldDef, NewTypeDef, TypeDef } from './schema.js';

type YMap = Y.Map<unknown>;

const typesOf = (index: Y.Doc) => index.getMap<YMap>('types');
const fieldsOf = (t: YMap) => t.get('fields') as Y.Array<YMap>;

function readField(f: YMap): FieldDef {
  return {
    id: f.get('id') as string,
    label: f.get('label') as string,
    kind: f.get('kind') as FieldKind,
    options: structuredClone((f.get('options') ?? {}) as FieldOptions),
    gmOnly: f.get('gmOnly') === true,
  };
}

function readType(t: YMap): TypeDef {
  return {
    id: t.get('id') as string,
    name: t.get('name') as string,
    icon: t.get('icon') as string,
    color: t.get('color') as string,
    fields: fieldsOf(t).toArray().map(readField),
  };
}

export const OPTION_KEYS: Partial<Record<FieldKind, readonly string[]>> = { select: ['choices', 'many'], image: ['many'], link: ['many', 'allowedTypes'] };

/** Definitions may come from untrusted clients (sync server), so check shapes, not just TypeScript types. */
function checkField(index: Y.Doc, kind: FieldKind, label: unknown, options: unknown): void {
  if (!FIELD_KINDS.includes(kind)) throw new ValidationError(`Unknown field kind: ${String(kind)}`);
  if (typeof label !== 'string' || !label.trim()) throw new ValidationError('Field label is required');
  const proto = typeof options === 'object' && options !== null ? Object.getPrototypeOf(options) : undefined;
  if (proto !== Object.prototype && proto !== null) throw new ValidationError('Field options must be an object');
  const o = options as FieldOptions;
  for (const k of Object.keys(o)) {
    if (!OPTION_KEYS[kind]?.includes(k)) throw new ValidationError(`Option ${k} does not apply to ${kind} fields`);
  }
  if (kind === 'select') {
    const c: unknown = o.choices;
    if (!Array.isArray(c) || c.length === 0) throw new ValidationError('Select fields need at least one choice');
    if (c.length > 1000 || c.some(x => typeof x === 'string' && x.length > 1000)) throw new ValidationError('Select fields allow up to 1000 choices of 1000 characters each');
    if (!c.every((x) => typeof x === 'string' && x !== '') || new Set(c).size !== c.length) {
      throw new ValidationError('Select choices must be unique, non-empty text');
    }
  }
  if (o.many !== undefined && typeof o.many !== 'boolean') throw new ValidationError('Option many must be true or false');
  const at: unknown = o.allowedTypes;
  if (at !== undefined && !(Array.isArray(at) && at.every((t) => typeof t === 'string' && (t === MAP_TYPE || typesOf(index).has(t))))) {
    throw new ValidationError('Option allowedTypes must list existing type ids');
  }
}

function makeField(index: Y.Doc, def: NewFieldDef): YMap {
  const options = def.options === undefined ? {} : def.options;
  checkField(index, def.kind, def.label, options);
  if (def.gmOnly !== undefined && typeof def.gmOnly !== 'boolean') throw new ValidationError('gmOnly must be true or false');
  const f = new Y.Map<unknown>();
  f.set('id', newId());
  f.set('label', def.label.trim());
  f.set('kind', def.kind);
  f.set('options', structuredClone(options));
  f.set('gmOnly', def.gmOnly ?? false);
  return f;
}

function typeMap(index: Y.Doc, typeId: string): YMap {
  const t = typesOf(index).get(typeId);
  if (!t) throw new ValidationError(`Unknown type: ${typeId}`);
  return t;
}

function fieldMap(index: Y.Doc, typeId: string, fieldId: string): YMap {
  const f = fieldsOf(typeMap(index, typeId)).toArray().find((m) => m.get('id') === fieldId);
  if (!f) throw new ValidationError(`Unknown field: ${fieldId}`);
  return f;
}

/** Update constraints without converting or discarding existing values or timelines. */
export function setFieldOptions(index: Y.Doc, typeId: string, fieldId: string, options: FieldOptions): void {
  const field = fieldMap(index, typeId, fieldId);
  const { kind, label } = readField(field);
  checkField(index, kind, label, options);
  field.set('options', structuredClone(options));
}

export function ensureMapType(index: Y.Doc): TypeDef {
  if (index.getMap('meta').get('schemaVersion') === 1) index.getMap('meta').set('schemaVersion', 2);
  return getType(index, MAP_TYPE) ?? insertType(index, { name: 'Map', icon: 'map', color: '#496658', fields: [] }, MAP_TYPE);
}

export function addType(index: Y.Doc, def: NewTypeDef): TypeDef {
  return insertType(index, def, newId());
}

export function insertType(index: Y.Doc, def: NewTypeDef, id: string, ids?: readonly string[]): TypeDef {
  if (typeof def.name !== 'string' || !def.name.trim()) throw new ValidationError('Type name is required');
  if (typeof def.icon !== 'string' || typeof def.color !== 'string') throw new ValidationError('Type icon and color must be text');
  if (!Array.isArray(def.fields)) throw new ValidationError('Type fields must be a list');
  const fields = def.fields.map((f) => makeField(index, f)); // validate before touching the doc
  // fixed field ids keep concurrent lazy installs convergent
  ids?.forEach((fid, i) => fields[i]?.set('id', fid));
  const t = new Y.Map<unknown>();
  index.transact(() => {
    typesOf(index).set(id, t);
    t.set('id', id);
    t.set('name', def.name.trim());
    t.set('icon', def.icon);
    t.set('color', def.color);
    const arr = new Y.Array<YMap>();
    t.set('fields', arr);
    arr.push(fields);
  });
  return readType(t);
}

export function getType(index: Y.Doc, typeId: string): TypeDef | undefined {
  const t = typesOf(index).get(typeId);
  return t ? readType(t) : undefined;
}

export function listTypes(index: Y.Doc): TypeDef[] {
  return [...typesOf(index).values()].map(readType);
}

export function addField(index: Y.Doc, typeId: string, def: NewFieldDef): FieldDef {
  const t = typeMap(index, typeId);
  const f = makeField(index, def);
  index.transact(() => fieldsOf(t).push([f]));
  return readField(f);
}

/** Rename only changes the label; values are keyed by field id. */
export function renameField(index: Y.Doc, typeId: string, fieldId: string, label: string): void {
  if (typeof label !== 'string' || !label.trim()) throw new ValidationError('Field label is required');
  fieldMap(index, typeId, fieldId).set('label', label.trim());
}

/** Removes the definition only. Values stay in entity docs as orphans for manual cleanup. */
export function removeField(index: Y.Doc, typeId: string, fieldId: string): void {
  const arr = fieldsOf(typeMap(index, typeId));
  const i = arr.toArray().findIndex((m) => m.get('id') === fieldId);
  if (i < 0) throw new ValidationError(`Unknown field: ${fieldId}`);
  arr.delete(i, 1);
}

/**
 * Change a field's kind. `entityDocs` must contain every entity doc of this type: convertible values
 * are converted, the rest are kept unchanged and flagged in the doc's `attention` map.
 * Dates convert to and from text through the world's default calendar; calling this with the field's
 * current kind `date` re-parses text dates written by older versions.
 */
export function changeFieldKind(
  index: Y.Doc,
  typeId: string,
  fieldId: string,
  kind: FieldKind,
  options: FieldOptions,
  entityDocs: Y.Doc[],
  gmDocs: Y.Doc[] = [],
  lookup = index,
): { converted: number; flagged: number } {
  const f = fieldMap(index, typeId, fieldId);
  const before = readField(f);
  checkField(index, kind, before.label, options);
  const after: FieldDef = { ...before, kind, options };
  const given = new Set(entityDocs.map((d) => d.getMap('meta').get('id')));
  for (const [id, e] of index.getMap<YMap>('entities')) {
    if (e.get('typeId') === typeId && !given.has(id)) throw new ValidationError(`Missing entity doc: ${id}`);
  }
  const cal = defaultCalendar(index);
  const dates: DateText | undefined = cal && { parse: (t) => parseDate(cal, t), format: (d) => formatDate(cal, d) };
  let converted = 0;
  let flagged = 0;
  for (const doc of [...entityDocs.filter(d=>d.getMap('meta').get('typeId')===typeId),...gmDocs]) {
    const privateValue = !doc.share.has('meta');
    const values = doc.getMap<unknown>('fields');
    if (!values.has(fieldId)) continue;
    let r = convertValue(values.get(fieldId), before.kind, after, dates);
    const allowed = after.kind === 'link' ? after.options.allowedTypes ?? [] : [];
    const typeOf = (id: string) => lookup.getMap<YMap>('entities').get(id)?.get('typeId') as string | undefined;
    if (r.ok && allowed.length && (r.value as string[] | null)?.some((t) => !allowed.includes(typeOf(t) ?? ''))) r = { ok: false };
    doc.transact(() => {
      if (r.ok) {
        values.set(fieldId, r.value);
        if (!privateValue) doc.getMap('attention').delete(fieldId);
        converted++;
      } else {
        if (!privateValue) doc.getMap('attention').set(fieldId, `Could not convert ${before.kind} to ${kind}; original value kept`);
        flagged++;
      }
    });
  }
  index.transact(() => {
    f.set('kind', kind);
    f.set('options', structuredClone(options));
  });
  return { converted, flagged };
}

/** Blocked while any entity still uses the type. Offline clients can't see each other's entities, so the server must re-check. */
export function removeType(index: Y.Doc, typeId: string): void {
  typeMap(index, typeId);
  const inUse = [...index.getMap<YMap>('entities').values()].some((e) => e.get('typeId') === typeId);
  if (inUse) throw new ValidationError('Type is still used by entities; move or delete them first');
  typesOf(index).delete(typeId);
}
