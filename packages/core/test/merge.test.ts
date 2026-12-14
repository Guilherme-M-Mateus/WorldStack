import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  addType, attentionFields, changeFieldKind, createEntity, entityBody, entityMeta, getEntry, getFieldValues, getType, listEntries, renameEntity, renameField,
  setField, syncEntry,
} from '../src/index.js';

/** Exchange updates both ways, like two clients reconnecting after editing offline. */
function sync(a: Y.Doc, b: Y.Doc): void {
  const ua = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const ub = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, ua);
  Y.applyUpdate(a, ub);
}

function clone(doc: Y.Doc): Y.Doc {
  const c = new Y.Doc();
  Y.applyUpdate(c, Y.encodeStateAsUpdate(doc));
  return c;
}

describe('concurrent edits converge', () => {
  it('index: two clients add entities and rename the same field', () => {
    const a = new Y.Doc();
    const t = addType(a, { name: 'Character', icon: '', color: '', fields: [{ label: 'Age', kind: 'number' }] });
    const b = clone(a);
    createEntity(a, t.id, 'Aria');
    createEntity(b, t.id, 'Corin');
    renameField(a, t.id, t.fields[0]!.id, 'Years');
    renameField(b, t.id, t.fields[0]!.id, 'Age (years)');
    sync(a, b);
    expect(a.getMap('entities').toJSON()).toEqual(b.getMap('entities').toJSON());
    expect(listEntries(a).map((e) => e.name).sort()).toEqual(['Aria', 'Corin']);
    expect(getType(a, t.id)).toEqual(getType(b, t.id)); // one label wins, the same on both sides
  });

  it('entity doc: different fields both survive, body text from both sides is kept', () => {
    const indexDoc = new Y.Doc();
    const t = addType(indexDoc, {
      name: 'Character', icon: '', color: '',
      fields: [{ label: 'Age', kind: 'number' }, { label: 'Title', kind: 'text' }],
    });
    const { doc: a } = createEntity(indexDoc, t.id, 'Aria');
    const b = clone(a);
    setField(indexDoc, a, t.fields[0]!.id, 30);
    setField(indexDoc, b, t.fields[1]!.id, 'Tide-Reader');
    const pa = new Y.XmlText('From A. ');
    const pb = new Y.XmlText('From B. ');
    entityBody(a).insert(0, [pa]);
    entityBody(b).insert(0, [pb]);
    sync(a, b);
    expect(getFieldValues(a)).toEqual({ [t.fields[0]!.id]: 30, [t.fields[1]!.id]: 'Tide-Reader' });
    expect(getFieldValues(a)).toEqual(getFieldValues(b));
    expect(entityBody(a).toString()).toBe(entityBody(b).toString());
    expect(entityBody(a).toString()).toContain('From A.');
    expect(entityBody(a).toString()).toContain('From B.');
  });

  it('entity rename: index entry follows the entity doc after concurrent renames', () => {
    const indexA = new Y.Doc();
    const t = addType(indexA, { name: 'Character', icon: '', color: '', fields: [] });
    const { entry, doc: docA } = createEntity(indexA, t.id, 'Aria');
    const indexB = clone(indexA);
    const docB = clone(docA);
    renameEntity(indexA, docA, 'Aria Varn');
    renameEntity(indexB, docB, 'Aria the Bold');
    sync(indexA, indexB);
    sync(docA, docB);
    syncEntry(indexA, docA);
    syncEntry(indexB, docB);
    for (const [index, doc] of [[indexA, docA], [indexB, docB]] as const) {
      expect(getEntry(index, entry.id)!.name).toBe(entityMeta(doc).name);
    }
    expect(getEntry(indexA, entry.id)).toEqual(getEntry(indexB, entry.id));
    expect(syncEntry(indexA, docA)).toBe(false); // equal: no write
  });

  it('kind change vs offline setField: the stale value is reported for attention', () => {
    const indexA = new Y.Doc();
    const t = addType(indexA, { name: 'Spell', icon: '', color: '', fields: [{ label: 'Level', kind: 'text' }] });
    const fieldId = t.fields[0]!.id;
    const { doc: docA } = createEntity(indexA, t.id, 'Wish');
    const indexB = clone(indexA);
    const docB = clone(docA);
    changeFieldKind(indexA, t.id, fieldId, 'number', {}, [docA]);
    setField(indexB, docB, fieldId, 'ninth');
    sync(indexA, indexB);
    sync(docA, docB);
    for (const [index, doc] of [[indexA, docA], [indexB, docB]] as const) {
      expect(attentionFields(index, doc)).toEqual({ [fieldId]: 'Value does not match field kind number' });
    }
  });
});
