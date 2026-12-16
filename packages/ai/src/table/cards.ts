// packages/ai/src/table/cards.ts
import { isOverusedName } from './seeds.js';
import type { Rating } from './encounter.js';

export interface NpcCard {
  name: string;
  role: string;
  look: string;
  voice: string;
  want: string;
  secret: string;
  /** How this NPC can hold the party's attention for a while. */
  stall: string;
  /** Names of existing entities this NPC is tied to. */
  links: string[];
}
export interface EncounterCard {
  title: string;
  hook: string;
  monsters: { id: string; name: string; count: number; role: string; tactics: string }[];
  terrain: string[];
  twist: string;
  /** Id of one of the GM's battle maps. */
  battlemap?: string;
  /** Added by the tool, not the model. */
  rating?: Rating;
}

const text = (v: unknown, max = 600) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const list = (v: unknown, max: number) => Array.isArray(v) && v.length <= max && v.every((x) => text(x, 200));

export function checkNpcCard(v: unknown): string[] {
  const c = (v ?? {}) as Record<string, unknown>;
  const out: string[] = [];
  for (const k of ['name', 'role', 'look', 'voice', 'want', 'secret', 'stall']) if (!text(c[k])) out.push(`${k}: required`);
  if (!list(c.links ?? [], 10)) out.push('links: a list of entity names');
  if (text(c.name) && isOverusedName(c.name as string)) out.push(`name: "${c.name}" is an overused name; choose something less common`);
  return out;
}

export function checkEncounterCard(v: unknown): string[] {
  const c = (v ?? {}) as Record<string, unknown>;
  const out: string[] = [];
  for (const k of ['title', 'hook', 'twist']) if (!text(c[k])) out.push(`${k}: required`);
  if (!list(c.terrain ?? [], 8)) out.push('terrain: a list of short features');
  if (c.battlemap !== undefined && !text(c.battlemap, 100)) out.push('battlemap: a battle map id from list_battlemaps');
  if (!Array.isArray(c.monsters) || !c.monsters.length || c.monsters.length > 6) out.push('monsters: 1 to 6 groups');
  else
    c.monsters.forEach((m: Record<string, unknown>, i) => {
      for (const k of ['id', 'name', 'role', 'tactics']) if (!text(m?.[k])) out.push(`monsters[${i}].${k}: required`);
      if (!Number.isInteger(m?.count) || (m.count as number) < 1 || (m.count as number) > 30) out.push(`monsters[${i}].count: a whole number from 1 to 30`);
    });
  return out;
}
