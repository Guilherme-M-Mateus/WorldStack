import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  ValidationError, addType, createEntity, forkWorld, getEntry, getWorldMeta, initWorld, removeEntity, removeType,
  restoreEntry,
} from '../src/index.js';

describe('forkWorld', () => {
  it('gives the world a new id and name, keeping the rest', () => {
    const index = new Y.Doc();
    const before = initWorld(index, { name: 'Ashfall', description: 'Ash and salt' });
    const after = forkWorld(index, 'Ashfall (restored)');
    expect(after.id).not.toBe(before.id);
    expect(after).toMatchObject({ name: 'Ashfall (restored)', description: 'Ash and salt', created: before.created });
    expect(getWorldMeta(index)).toEqual(after);
  });

  it('rejects an empty name or an uninitialised world', () => {
    const index = new Y.Doc();
    expect(() => forkWorld(index, 'X')).toThrow(ValidationError);
    initWorld(index, { name: 'Ashfall' });
    expect(() => forkWorld(index, ' ')).toThrow(ValidationError);
  });
});

describe('restoreEntry', () => {
  it('re-adds a removed entry from the entity doc', () => {
    const index = new Y.Doc();
    const t = addType(index, { name: 'Character', icon: '', color: '', fields: [] });
    const { entry, doc } = createEntity(index, t.id, 'Aria');
    removeEntity(index, entry.id);
    expect(getEntry(index, entry.id)).toBeUndefined();
    expect(restoreEntry(index, doc)).toMatchObject({ id: entry.id, typeId: t.id, name: 'Aria', owners: [] });
    expect(getEntry(index, entry.id)?.name).toBe('Aria');
  });

  it('refuses when the entry exists or the type is gone', () => {
    const index = new Y.Doc();
    const t = addType(index, { name: 'Character', icon: '', color: '', fields: [] });
    const { entry, doc } = createEntity(index, t.id, 'Aria');
    expect(() => restoreEntry(index, doc)).toThrow('already in index');
    removeEntity(index, entry.id);
    removeType(index, t.id);
    expect(() => restoreEntry(index, doc)).toThrow('Unknown type');
  });
});
