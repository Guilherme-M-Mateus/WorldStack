// packages/ai/src/table/history.ts
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';

export const HISTORY_LIMIT = 200;
export interface Generated {
  id: string;
  at: number;
  kind: 'npc' | 'encounter';
  name: string;
  monsters: string[];
  twist: string;
}

export async function recordGenerated(world: WorldStore, g: Omit<Generated, 'id' | 'at'>): Promise<void> {
  const row: Generated = { ...g, id: C.newId(), at: Date.now() };
  await world.putLocal('generated', row.id, row);
  const all = (await world.listLocal('generated')) as Generated[];
  for (const old of all.slice(0, Math.max(0, all.length - HISTORY_LIMIT))) await world.deleteLocal('generated', old.id);
}

/** The latest `n`, oldest first. */
export async function recentGenerated(world: WorldStore, n = 30): Promise<Generated[]> {
  return ((await world.listLocal('generated')) as Generated[]).slice(-n);
}
