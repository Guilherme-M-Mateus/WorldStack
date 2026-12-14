import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  ValidationError, addField, addType, attentionFields, changeFieldKind, createEntity,
  getFieldValues, getType, listTypes, orphanFields, removeEntity, removeField,
  removeType, renameField, setField,
} from '../src/index.js';

let index: Y.Doc;
beforeEach(() => {
  index = new Y.Doc();
});

describe('types', () => {
  it('adds a type with fields and reads it back', () => {
    const t = addType(index, { name: 'Spell', icon: 'sparkles', color: '#000', fields: [{ label: 'Level', kind: 'number' }] });
    expect(getType(index, t.id)).toEqual(t);
    expect(t.fields[0]).toMatchObject({ label: 'Level', kind: 'number', options: {}, gmOnly: false });
  });

  it('rejects bad definitions without touching the doc', () => {
    expect(() => addType(index, { name: ' ', icon: '', color: '', fields: [] })).toThrow(ValidationError);
    expect(() =>
      addType(index, { name: 'X', icon: '', color: '', fields: [{ label: 'S', kind: 'select' }] }),
    ).toThrow('at least one choice');
    expect(listTypes(index)).toEqual([]);
  });

  it('rejects malformed field definitions with ValidationError', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [] });
    const bad: unknown[] = [
      { label: '', kind: 'text' },
      { label: 42, kind: 'text' },
      { label: 'X', kind: 'bogus' },
      { label: 'X', kind: 'text', options: null },
      { label: 'X', kind: 'text', options: [] },
      { label: 'X', kind: 'text', options: 'x' },
      { label: 'X', kind: 'text', options: new Date() },
      { label: 'X', kind: 'text', options: { choices: ['a'] } },
      { label: 'X', kind: 'number', options: { foo: 1 } },
      { label: 'X', kind: 'select', options: { choices: [] } },
      { label: 'X', kind: 'select', options: { choices: 'a' } },
      { label: 'X', kind: 'select', options: { choices: ['a', 'a'] } },
      { label: 'X', kind: 'select', options: { choices: ['a', ''] } },
      { label: 'X', kind: 'select', options: { choices: [1] } },
      { label: 'X', kind: 'link', options: { many: 'yes' } },
      { label: 'X', kind: 'link', options: { allowedTypes: 'x' } },
      { label: 'X', kind: 'link', options: { allowedTypes: [1] } },
      { label: 'X', kind: 'link', options: { allowedTypes: ['nope'] } },
      { label: 'X', kind: 'text', gmOnly: 'yes' },
    ];
    for (const def of bad) expect(() => addField(index, t.id, def as never), JSON.stringify(def)).toThrow(ValidationError);
    expect(getType(index, t.id)!.fields).toEqual([]);
    addField(index, t.id, { label: 'Home', kind: 'link', options: { many: true, allowedTypes: [t.id] } });
  });

  it('rejects malformed type definitions with ValidationError', () => {
    for (const def of [
      { name: 42, icon: '', color: '', fields: [] },
      { name: 'X', icon: 1, color: '', fields: [] },
      { name: 'X', icon: '', color: null, fields: [] },
    ]) expect(() => addType(index, def as never)).toThrow(ValidationError);
    expect(listTypes(index)).toEqual([]);
  });

  it('link to link kind change flags values whose targets break the new allowedTypes', () => {
    const place = addType(index, { name: 'Location', icon: '', color: '', fields: [] });
    const t = addType(index, { name: 'NPC', icon: '', color: '', fields: [{ label: 'Home', kind: 'link' }] });
    const fieldId = t.fields[0]!.id;
    const port = createEntity(index, place.id, 'Port Sel').entry;
    const corin = createEntity(index, t.id, 'Corin');
    const aria = createEntity(index, t.id, 'Aria');
    setField(index, aria.doc, fieldId, [port.id]);
    setField(index, corin.doc, fieldId, [aria.entry.id]);
    const result = changeFieldKind(index, t.id, fieldId, 'link', { allowedTypes: [place.id] }, [aria.doc, corin.doc]);
    expect(result).toEqual({ converted: 1, flagged: 1 });
    expect(getFieldValues(corin.doc)[fieldId]).toEqual([aria.entry.id]);
    expect(attentionFields(index, corin.doc)[fieldId]).toBeDefined();
    expect(attentionFields(index, aria.doc)).toEqual({});
  });

  it('rename keeps values because they are keyed by field id', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [{ label: 'Level', kind: 'number' }] });
    const { doc } = createEntity(index, t.id, 'Fireball');
    setField(index, doc, t.fields[0]!.id, 3);
    renameField(index, t.id, t.fields[0]!.id, 'Circle');
    expect(getType(index, t.id)!.fields[0]!.label).toBe('Circle');
    expect(getFieldValues(doc)).toEqual({ [t.fields[0]!.id]: 3 });
  });

  it('remove keeps the value as an orphan', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [{ label: 'Level', kind: 'number' }] });
    const { doc } = createEntity(index, t.id, 'Fireball');
    const fieldId = t.fields[0]!.id;
    setField(index, doc, fieldId, 3);
    removeField(index, t.id, fieldId);
    expect(getType(index, t.id)!.fields).toEqual([]);
    expect(orphanFields(index, doc)).toEqual({ [fieldId]: 3 });
  });

  it('kind change converts what it can and flags the rest without overwriting', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [{ label: 'Level', kind: 'text' }] });
    const fieldId = t.fields[0]!.id;
    const a = createEntity(index, t.id, 'Fireball').doc;
    const b = createEntity(index, t.id, 'Wish').doc;
    setField(index, a, fieldId, '3');
    setField(index, b, fieldId, 'ninth');
    const result = changeFieldKind(index, t.id, fieldId, 'number', {}, [a, b]);
    expect(result).toEqual({ converted: 1, flagged: 1 });
    expect(getFieldValues(a)[fieldId]).toBe(3);
    expect(getFieldValues(b)[fieldId]).toBe('ninth');
    expect(attentionFields(index, b)[fieldId]).toMatch(/Could not convert/);
    setField(index, b, fieldId, 9); // fixing the value clears the flag
    expect(attentionFields(index, b)).toEqual({});
  });

  it('kind change requires a doc for every entity of the type, before mutating', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [{ label: 'Level', kind: 'text' }] });
    const fieldId = t.fields[0]!.id;
    const a = createEntity(index, t.id, 'Fireball').doc;
    createEntity(index, t.id, 'Wish');
    setField(index, a, fieldId, '3');
    expect(() => changeFieldKind(index, t.id, fieldId, 'number', {}, [a])).toThrow(ValidationError);
    expect(getType(index, t.id)!.fields[0]!.kind).toBe('text');
    expect(getFieldValues(a)[fieldId]).toBe('3');
  });

  it('blocks deleting a type that is in use', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [] });
    const { entry } = createEntity(index, t.id, 'Fireball');
    expect(() => removeType(index, t.id)).toThrow('still used');
    removeEntity(index, entry.id);
    removeType(index, t.id);
    expect(getType(index, t.id)).toBeUndefined();
  });

  it('renameField rejects a non-string label with ValidationError', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [{ label: 'Level', kind: 'number' }] });
    expect(() => renameField(index, t.id, t.fields[0]!.id, 42 as never)).toThrow(ValidationError);
  });

  it('addType rejects non-array fields with ValidationError', () => {
    expect(() => addType(index, { name: 'X', icon: '', color: '', fields: {} as never })).toThrow(ValidationError);
  });

  it('removeType rejects an unknown id', () => {
    expect(() => removeType(index, 'nope')).toThrow(ValidationError);
  });

  it('kind change skips docs of other types', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [{ label: 'Level', kind: 'text' }] });
    const other = addType(index, { name: 'Item', icon: '', color: '', fields: [] });
    const fieldId = t.fields[0]!.id;
    const { doc } = createEntity(index, other.id, 'Sword');
    doc.getMap('fields').set(fieldId, 'ninth');
    expect(changeFieldKind(index, t.id, fieldId, 'number', {}, [doc])).toEqual({ converted: 0, flagged: 0 });
    expect(getFieldValues(doc)[fieldId]).toBe('ninth');
    expect(doc.getMap('attention').size).toBe(0);
  });

  it('addField keeps gmOnly', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [] });
    const f = addField(index, t.id, { label: 'Secret', kind: 'text', gmOnly: true });
    expect(f.gmOnly).toBe(true);
    expect(getType(index, t.id)!.fields[0]!.gmOnly).toBe(true);
  });

  it('addField appends a field', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [] });
    const f = addField(index, t.id, { label: 'School', kind: 'select', options: { choices: ['Fire'] } });
    expect(getType(index, t.id)!.fields).toEqual([f]);
  });
});
