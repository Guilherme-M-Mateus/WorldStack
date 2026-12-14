import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { SCHEMA_VERSION, getWorldMeta, initWorld, worldAccess } from '../src/index.js';

describe('world', () => {
  it('initialises meta once', () => {
    const index = new Y.Doc();
    const meta = initWorld(index, { name: 'Ashfall' });
    expect(getWorldMeta(index)).toEqual(meta);
    expect(meta.schemaVersion).toBe(SCHEMA_VERSION);
    expect(() => initWorld(index, { name: 'Again' })).toThrow('already initialised');
  });

  it('opens worlds from a newer schema read-only', () => {
    const index = new Y.Doc();
    initWorld(index, { name: 'Ashfall' });
    expect(worldAccess(index)).toBe('readwrite');
    index.getMap('meta').set('schemaVersion', SCHEMA_VERSION + 1);
    expect(worldAccess(index)).toBe('readonly');
  });
});
