import { describe, expect, it } from 'vitest';
import { docAccess, parseDocName } from '../src/index.js';
import type { DocName, Role } from '../src/index.js';

const W = '01a27457-f324-753e-acab-59317b345dd6';
const E = '01a27457-f324-753e-acab-000000000001';
const ME = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';

describe('parseDocName', () => {
  it.each([
    [`${W}/index`, { world: W, kind: 'index' }],
    [`${W}/gm-index`, { world: W, kind: 'gm-index' }],
    [`${W}/entity/${E}`, { world: W, kind: 'entity', id: E }],
    [`${W}/entity/${E}/gm`, { world: W, kind: 'entity-gm', id: E }],
    [`${W}/known/${ME}`, { world: W, kind: 'known', id: ME }],
    [`${W}/journal`, { world: W, kind: 'journal' }],
    [`${W}/notes/${ME}`, { world: W, kind: 'notes', id: ME }],
  ])('reads %s', (name, expected) => {
    expect(parseDocName(name)).toEqual(expected);
  });

  it.each(['index', `${W}/index/extra`, `${W}/entity/`, `${W}/entity/${E}/gm/x`, `../${W}/index`, `${W.toUpperCase()}/index`, `${W}/secrets`])(
    'refuses %s',
    (name) => {
      expect(parseDocName(name)).toBeNull();
    },
  );
});

describe('docAccess', () => {
  const doc = (kind: DocName['kind'], id?: string): DocName => (id ? { world: W, kind, id } : { world: W, kind });
  const all: [string, DocName][] = [
    ['index', doc('index')],
    ['gm-index', doc('gm-index')],
    ['entity', doc('entity', E)],
    ['entity-gm', doc('entity-gm', E)],
    ['known/self', doc('known', ME)],
    ['known/other', doc('known', OTHER)],
    ['journal', doc('journal')],
    ['notes/self', doc('notes', ME)],
    ['notes/other', doc('notes', OTHER)],
  ];
  const table = (role: Role, notesShared = false) => Object.fromEntries(all.map(([k, d]) => [k, docAccess(role, ME, d, { notesShared })]));

  it('lets owners and GMs write everything except others\' private notes', () => {
    for (const role of ['owner', 'gm'] as const) {
      expect(table(role)).toEqual({
        index: 'write', 'gm-index': 'write', entity: 'write', 'entity-gm': 'write', 'known/self': 'write',
        'known/other': 'write', journal: 'write', 'notes/self': 'write', 'notes/other': null,
      });
      expect(table(role, true)['notes/other']).toBe('read');
    }
  });

  it('never gives players secrets, others\' reveals or others\' notes', () => {
    expect(table('player', true)).toEqual({
      index: 'read', 'gm-index': null, entity: 'own', 'entity-gm': null, 'known/self': 'read',
      'known/other': null, journal: 'write', 'notes/self': 'write', 'notes/other': null,
    });
  });

  it('gives viewers read access to public docs only', () => {
    expect(table('viewer', true)).toEqual({
      index: 'read', 'gm-index': null, entity: 'read', 'entity-gm': null, 'known/self': null,
      'known/other': null, journal: 'read', 'notes/self': null, 'notes/other': null,
    });
  });
});
