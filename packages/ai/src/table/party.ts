// packages/ai/src/table/party.ts
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';

export interface PartyMember {
  entityId: string;
  /** Used when the character's type has no Level field or it is empty. */
  level: number;
}

export async function loadParty(world: WorldStore, index = world.index): Promise<PartyMember[]> {
  const [row] = (await world.listLocal('party')) as { members?: PartyMember[] }[];
  return (row?.members ?? []).filter((m) => C.getEntry(index, m.entityId));
}
export const saveParty = (world: WorldStore, members: PartyMember[]) => world.putLocal('party', 'party', { members });

/** Each member's level: the number in a field labelled Level (the latest dated value), else the stored level. */
export async function partyLevels(world: WorldStore, index = world.index): Promise<number[]> {
  const out: number[] = [];
  for (const m of await loadParty(world,index)) {
    const entry = C.getEntry(index, m.entityId)!;
    const field = C.getType(world.index, entry.typeId)?.fields.find((f) => f.kind === 'number' && f.label.trim().toLowerCase() === 'level');
    const value = field
      ? await world.withEntity(m.entityId, (doc) => {
          const v = C.getFieldValues(doc)[field.id];
          return C.isTimeline(v) ? v.timeline.at(-1)?.value : v;
        })
      : undefined;
    out.push(typeof value === 'number' && value >= 1 && value <= 20 ? Math.round(value) : m.level);
  }
  return out;
}
