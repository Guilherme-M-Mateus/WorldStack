import * as Y from 'yjs';
import { convertValue } from './convert.js';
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

function checkField(kind: FieldKind, label: string, options: FieldOptions): void {
  if (!FIELD_KINDS.includes(kind)) throw new ValidationError(`Unknown field kind: ${String(kind)}`);
  if (!label.trim()) throw new ValidationError('Field label is required');
  if (kind === 'select' && !(options.choices && options.choices.length > 0)) {
    throw new ValidationError('Select fields need at least one choice');
  }
}

function makeField(def: NewFieldDef): YMap {
  const options = def.options ?? {};
  checkField(def.kind, def.label, options);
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

export function addType(index: Y.Doc, def: NewTypeDef): TypeDef {
  if (!def.name.trim()) throw new ValidationError('Type name is required');
  const fields = def.fields.map(makeField); // validate before touching the doc
  const t = new Y.Map<unknown>();
  const id = newId();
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
  const f = makeField(def);
  index.transact(() => fieldsOf(t).push([f]));
  return readField(f);
}

/** Rename only changes the label; values are keyed by field id. */
export function renameField(index: Y.Doc, typeId: string, fieldId: string, label: string): void {
  if (!label.trim()) throw new ValidationError('Field label is required');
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
 */
export function changeFieldKind(
  index: Y.Doc,
  typeId: string,
  fieldId: string,
  kind: FieldKind,
  options: FieldOptions,
  entityDocs: Y.Doc[],
): { converted: number; flagged: number } {
  const f = fieldMap(index, typeId, fieldId);
  const before = readField(f);
  checkField(kind, before.label, options);
  const after: FieldDef = { ...before, kind, options };
  const given = new Set(entityDocs.map((d) => d.getMap('meta').get('id')));
  for (const [id, e] of index.getMap<YMap>('entities')) {
    if (e.get('typeId') === typeId && !given.has(id)) throw new ValidationError(`Missing entity doc: ${id}`);
  }
  let converted = 0;
  let flagged = 0;
  for (const doc of entityDocs) {
    if (doc.getMap('meta').get('typeId') !== typeId) continue;
    const values = doc.getMap<unknown>('fields');
    if (!values.has(fieldId)) continue;
    const r = convertValue(values.get(fieldId), before.kind, after);
    doc.transact(() => {
      if (r.ok) {
        values.set(fieldId, r.value);
        doc.getMap('attention').delete(fieldId);
        converted++;
      } else {
        doc.getMap('attention').set(fieldId, `Could not convert ${before.kind} to ${kind}; original value kept`);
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

/** Blocked while any entity still uses the type. */
export function removeType(index: Y.Doc, typeId: string): void {
  typeMap(index, typeId);
  const inUse = [...index.getMap<YMap>('entities').values()].some((e) => e.get('typeId') === typeId);
  if (inUse) throw new ValidationError('Type is still used by entities; move or delete them first');
  typesOf(index).delete(typeId);
}
