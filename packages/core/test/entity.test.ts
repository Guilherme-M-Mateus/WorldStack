import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  TOUCH_INTERVAL_MS, ValidationError, addType, createEntity, entityMeta, getEntry, getFieldValues, listEntries, orphanFields, renameEntity,
  setField,
} from '../src/index.js';
import type { TypeDef } from '../src/index.js';

let index: Y.Doc;
let person: TypeDef;
let place: TypeDef;
beforeEach(() => {
  index = new Y.Doc();
  place = addType(index, { name: 'Location', icon: '', color: '', fields: [] });
  person = addType(index, {
    name: 'Character', icon: '', color: '',
    fields: [
      { label: 'Home', kind: 'link', options: { allowedTypes: [] } }, // empty = any type
      { label: 'Allies', kind: 'link', options: { many: true } },
      { label: 'Age', kind: 'number' },
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const fid = (label: string) => person.fields.find((f) => f.label === label)!.id;

describe('entities', () => {
  it('creates matching index entry and doc', () => {
    const { entry, doc } = createEntity(index, person.id, ' Aria Varn ');
    expect(entry).toMatchObject({ typeId: person.id, name: 'Aria Varn', owners: [] });
    expect(entityMeta(doc)).toEqual({ id: entry.id, typeId: person.id, name: 'Aria Varn' });
    expect(listEntries(index, person.id)).toHaveLength(1);
    expect(listEntries(index, place.id)).toHaveLength(0);
  });

  it('createEntity and renameEntity reject non-string names with ValidationError', () => {
    expect(() => createEntity(index, person.id, 42 as never)).toThrow(ValidationError);
    const { doc } = createEntity(index, person.id, 'Aria');
    expect(() => renameEntity(index, doc, null as never)).toThrow(ValidationError);
  });

  it('entityMeta rejects a doc that is not an entity', () => {
    expect(() => entityMeta(new Y.Doc())).toThrow(ValidationError);
  });

  it('rename rejects an empty name and an entity missing from the index', () => {
    const { doc } = createEntity(index, person.id, 'Aria');
    expect(() => renameEntity(index, doc, '  ')).toThrow(ValidationError);
    expect(() => renameEntity(new Y.Doc(), doc, 'Aria Varn')).toThrow('not in index');
    expect(entityMeta(doc).name).toBe('Aria');
  });

  it('rename updates both the index entry and the doc', () => {
    const { entry, doc } = createEntity(index, person.id, 'Aria');
    renameEntity(index, doc, 'Aria Varn');
    expect(getEntry(index, entry.id)!.name).toBe('Aria Varn');
    expect(entityMeta(doc).name).toBe('Aria Varn');
  });

  it('validates field values and clears with null', () => {
    const { doc } = createEntity(index, person.id, 'Aria');
    expect(() => setField(index, doc, fid('Age'), 'old')).toThrow(ValidationError);
    expect(() => setField(index, doc, 'nope', 1)).toThrow('Unknown field');
    setField(index, doc, fid('Age'), 30);
    expect(getFieldValues(doc)).toEqual({ [fid('Age')]: 30 });
    setField(index, doc, fid('Age'), null);
    expect(getFieldValues(doc)).toEqual({});
  });

  it('rejects values that cannot be copied with ValidationError', () => {
    const { doc } = createEntity(index, person.id, 'Aria');
    expect(() => setField(index, doc, fid('Age'), () => 1)).toThrow(new ValidationError('Age must be plain data'));
    expect(() => setField(index, doc, fid('Age'), new Y.Doc().getMap())).toThrow(new ValidationError('Age must be plain data'));
    const timeline = { timeline: [{ value: new Y.Doc().getMap() }] };
    expect(() => setField(index, doc, fid('Age'), timeline)).toThrow(new ValidationError('Age must be plain data'));
    expect(getFieldValues(doc)).toEqual({});
  });

  it('stores copies of array values and owners', () => {
    const corin = createEntity(index, person.id, 'Corin').entry;
    const { entry, doc } = createEntity(index, person.id, 'Aria');
    const allies = [corin.id];
    setField(index, doc, fid('Allies'), allies);
    allies.push(entry.id);
    expect(getFieldValues(doc)[fid('Allies')]).toEqual([corin.id]);
    getEntry(index, entry.id)!.owners.push('mallory');
    expect(getEntry(index, entry.id)!.owners).toEqual([]);
  });

  it('returns copies of stored array values', () => {
    const corin = createEntity(index, person.id, 'Corin').entry;
    const { doc } = createEntity(index, person.id, 'Aria');
    setField(index, doc, fid('Allies'), [corin.id]);
    (getFieldValues(doc)[fid('Allies')] as string[]).push('x');
    expect(getFieldValues(doc)[fid('Allies')]).toEqual([corin.id]);
    doc.getMap('fields').set('gone', ['a']);
    (orphanFields(index, doc)['gone'] as string[]).push('b');
    expect(getFieldValues(doc)['gone']).toEqual(['a']);
  });

  it('throttles index updated-time writes from setField', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const { entry, doc } = createEntity(index, person.id, 'Aria');
    let updates = 0;
    index.on('update', () => updates++);
    vi.setSystemTime(1_000_000 + TOUCH_INTERVAL_MS);
    setField(index, doc, fid('Age'), 30);
    expect(updates).toBe(0);
    expect(getEntry(index, entry.id)!.updated).toBe(1_000_000);
    vi.setSystemTime(1_000_001 + TOUCH_INTERVAL_MS);
    setField(index, doc, fid('Age'), 31);
    expect(updates).toBe(1);
    expect(getEntry(index, entry.id)!.updated).toBe(1_000_001 + TOUCH_INTERVAL_MS);
  });

  it('enforces allowed link target types', () => {
    const t = addType(index, { name: 'NPC', icon: '', color: '', fields: [{ label: 'Home', kind: 'link', options: { allowedTypes: [place.id] } }] });
    const portSel = createEntity(index, place.id, 'Port Sel').entry;
    const other = createEntity(index, t.id, 'Corin').entry;
    const { doc } = createEntity(index, t.id, 'Aria');
    setField(index, doc, t.fields[0]!.id, [portSel.id]);
    expect(() => setField(index, doc, t.fields[0]!.id, [other.id])).toThrow('not an allowed type');
    expect(() => setField(index, doc, t.fields[0]!.id, ['missing'])).toThrow('unknown entity');
  });

  it('rejects links to unknown entities even without allowedTypes', () => {
    const { doc } = createEntity(index, person.id, 'Aria');
    expect(() => setField(index, doc, fid('Allies'), ['missing'])).toThrow('unknown entity');
  });
});
