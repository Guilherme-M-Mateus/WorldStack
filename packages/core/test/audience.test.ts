import { expect, it } from 'vitest';
import * as Y from 'yjs';
import * as C from '../src/index.js';

it('places new entries only in gm-index and projects four audiences', () => {
  const index = new Y.Doc(),
    gm = new Y.Doc(),
    known = new Y.Doc();
  const t = C.addType(index, { name: 'Place', icon: '', color: '', fields: [] });
  const a = C.createEntity(index, t.id, 'Port').entry;
  const b = C.createTableEntity(index, gm, t.id, 'Vault').entry;
  expect(C.listEntries(index)).toEqual([a]);
  expect(C.listEntries(gm)).toEqual([b]);
  C.putEntry(known, b);
  const pub = [a],
    hidden = [b];
  const player = { role: 'player', userId: 'p' } as const;
  const k = {
    userId: 'p',
    entries: [b],
    snippets: [{ entityId: b.id, kind: 'field' as const, fieldId: 'f', value: 0, at: 1, snippetId: 's' }],
  };
  for (const role of ['owner', 'gm'] as const) {
    expect(C.visibleEntries({ role }, pub, hidden, k)).toEqual([a, b]);
    expect(C.visiblePage({ role }, b.id, {}, { f: 3 }, k)).toMatchObject({ fields: { f: 3 }, gm: true });
  }
  expect(C.visibleEntries(player, pub, hidden, k)).toEqual([a, b]);
  expect(C.visiblePage(player, b.id, {}, { f: 3 }, k).fields).toEqual({ f: 0 });
  expect(C.visiblePage(player, b.id, { f: false }, { f: 3 }, k).fields).toEqual({ f: false });
  for (const v of [{ role: 'viewer' } as const, { ...player, userId: 'q' }]) {
    expect(C.visibleEntries(v, pub, hidden, k)).toEqual([a]);
    expect(C.visiblePage(v, b.id, {}, { f: 3 }, k)).toEqual({ fields: {}, gm: false, snippets: [] });
  }
  C.moveEntry(gm, index, b.id);
  expect(C.getEntry(index, b.id)).toEqual(b);
  expect(C.getEntry(gm, b.id)).toBeUndefined();
  C.moveEntry(index, gm, b.id);
  expect(C.getEntry(gm, b.id)).toEqual(b);
});

it('denies unresolved roles and converts GM fields without writing public roots', () => {
  const index = new Y.Doc(),
    gm = new Y.Doc();
  const t = C.addType(index, {
    name: 'Place',
    icon: '',
    color: '',
    fields: [{ label: 'Count', kind: 'text', gmOnly: true }],
  });
  const { doc, entry } = C.createEntity(index, t.id, 'Port');
  const f = t.fields[0]!.id;
  C.setField(index, doc, f, '42', gm);
  C.changeFieldKind(index, t.id, f, 'number', {}, [doc], [gm]);
  expect(C.getFieldValues(gm)[f]).toBe(42);
  expect(C.getFieldValues(doc)).toEqual({});
  expect(C.checkGmDoc(gm)).toEqual([]);
  const unresolved = {} as C.Audience;
  expect(C.visibleEntries(unresolved, [entry], [])).toEqual([]);
  expect(C.visiblePage(unresolved, entry.id, { [f]: 1 }, { [f]: 2 }).fields).toEqual({});
});

it('assigns current players once and pins only their entries', () => {
  const i = new Y.Doc();
  const t = C.addType(i, { name: 'Hero', icon: '', color: '', fields: [] });
  const a = C.createEntity(i, t.id, 'A').entry,
    b = C.createEntity(i, t.id, 'B').entry;
  C.assign(i, b.id, ['p', 'p'], ['p']);
  const rows = C.listEntries(i);
  expect(rows[1]!.owners).toEqual(['p']);
  expect(C.pinned(rows, { role: 'player', userId: 'p' }).map((e) => e.id)).toEqual([b.id, a.id]);
  expect(C.pinned(rows, { role: 'viewer' })).toEqual(rows);
  expect(() => C.assign(i, b.id, ['gm'], ['p'])).toThrow();
  C.assign(i, b.id, [], ['p']);
  expect(C.getEntry(i, b.id)?.owners).toEqual([]);
});
