import type * as Y from 'yjs';
import { SCHEMA_VERSION, newId } from './schema.js';

export interface WorldMeta {
  id: string;
  name: string;
  description: string;
  created: number;
  schemaVersion: number;
}

export function initWorld(index: Y.Doc, opts: { name: string; description?: string }): WorldMeta {
  const meta = index.getMap<unknown>('meta');
  if (meta.has('id')) throw new Error('World already initialised');
  const world: WorldMeta = {
    id: newId(),
    name: opts.name,
    description: opts.description ?? '',
    created: Date.now(),
    schemaVersion: SCHEMA_VERSION,
  };
  index.transact(() => {
    for (const [k, v] of Object.entries(world)) meta.set(k, v);
  });
  return world;
}

export function getWorldMeta(index: Y.Doc): WorldMeta {
  const meta = index.getMap<unknown>('meta');
  if (!meta.has('id')) throw new Error('World not initialised');
  return meta.toJSON() as WorldMeta;
}

/** A world written by a newer WorldStack must not be edited by older code. */
export function worldAccess(index: Y.Doc): 'readwrite' | 'readonly' {
  return getWorldMeta(index).schemaVersion > SCHEMA_VERSION ? 'readonly' : 'readwrite';
}
