import type * as Y from 'yjs';
import { SCHEMA_VERSION, ValidationError, newId } from './schema.js';

export interface WorldMeta {
  id: string;
  name: string;
  description: string;
  created: number;
  schemaVersion: number;
}

export function initWorld(index: Y.Doc, opts: { name: string; description?: string }): WorldMeta {
  const meta = index.getMap<unknown>('meta');
  if (meta.has('id')) throw new ValidationError('World already initialised');
  if (typeof opts.name !== 'string' || !opts.name.trim()) throw new ValidationError('World name is required');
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
  if (!meta.has('id')) throw new ValidationError('World not initialised');
  return meta.toJSON() as WorldMeta;
}

/** A world written by a newer WorldStack must not be edited by older code. */
export function worldAccess(index: Y.Doc): 'readwrite' | 'readonly' {
  const v: unknown = getWorldMeta(index).schemaVersion;
  return typeof v === 'number' && v <= SCHEMA_VERSION ? 'readwrite' : 'readonly';
}

/** Gives a copied world (e.g. a restored snapshot) a new id and name so it never collides with the original. */
export function forkWorld(index: Y.Doc, name: string): WorldMeta {
  if (typeof name !== 'string' || !name.trim()) throw new ValidationError('World name is required');
  getWorldMeta(index);
  const meta = index.getMap<unknown>('meta');
  index.transact(() => {
    meta.set('id', newId());
    meta.set('name', name.trim());
  });
  return getWorldMeta(index);
}
