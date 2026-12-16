// packages/ai/src/table/seeds.ts
import type * as Y from 'yjs';
import * as C from '@worldstack/core';
import { pick } from './random.js';

const MOTIVES = [
  'repaying a debt they cannot afford', 'protecting a sibling who does not want protecting', 'proving a rival wrong in public',
  'hiding an injury from the people who depend on them', 'buying back something they sold in a weak moment', 'keeping a promise to the dead',
  'escaping a contract signed under a false name', 'winning the approval of someone who will never give it', 'collecting proof of a crime nobody believes happened',
  'getting home before a deadline only they know about', 'finding out who has been leaving them gifts', 'quietly changing sides',
];
const COMPLICATIONS = [
  'the ground is unstable and gives way under weight', 'a third party arrives halfway through with their own agenda', 'someone on the other side wants to surrender but cannot say so',
  'the light source is failing', 'an innocent bystander refuses to leave', 'the objective is moving', 'weather turns hard in the second round',
  'one enemy carries something the party needs intact', 'retreat routes are being cut off one by one', 'the noise will draw something worse',
  'the enemies are protecting something rather than attacking', 'a trusted ally is not where they should be',
];
const TWISTS = [
  'the leader is an impostor', 'the attackers were hired by someone the party trusts', 'the creatures are fleeing something, not hunting',
  'the reward is cursed', 'the victim staged the whole thing', 'two factions both think the party works for them',
  'what looks like treasure is a message', 'the fight was a distraction from a theft elsewhere', 'an old enemy is quietly helping',
  'the map is wrong on purpose', 'the creatures were once people', 'winning makes a local problem worse',
];
export const INSPIRATION = { motive: MOTIVES, complication: COMPLICATIONS, twist: TWISTS };

/** Names language models reach for again and again. */
export const BANNED_NAMES = [
  'Elara', 'Thorne', 'Kael', 'Lyra', 'Seraphina', 'Aria', 'Elias', 'Vex', 'Zephyr', 'Thalia', 'Aldric', 'Grimble',
  'Mira', 'Finn', 'Brom', 'Eldrin', 'Lirael', 'Varis', 'Sylas', 'Isolde', 'Kaelen', 'Nyx', 'Moonwhisper', 'Shadowmere',
];
export function isOverusedName(name: string): boolean {
  const words = name.toLowerCase().split(/[^a-z]+/);
  return BANNED_NAMES.some((b) => words.includes(b.toLowerCase()));
}

const FACT_TYPES = ['location', 'faction', 'event', 'item', 'deity', 'organization', 'region', 'city'];

/** Short "Type: Name" facts about places, factions, events and things in the world. */
export function worldFacts(index: Y.Doc, visible: (e: C.IndexEntry) => boolean): string[] {
  const types = new Map(C.listTypes(index).map((t) => [t.id, t.name]));
  return C.listEntries(index)
    .filter((e) => visible(e) && FACT_TYPES.includes((types.get(e.typeId) ?? '').toLowerCase()))
    .map((e) => `${types.get(e.typeId)}: ${e.name}`);
}

export interface Seeds {
  facts: string[];
  inspiration: string[];
}
export function drawSeeds(rng: () => number, facts: string[]): Seeds {
  const kinds = pick(rng, Object.keys(INSPIRATION) as (keyof typeof INSPIRATION)[], 2);
  return {
    facts: pick(rng, facts, 4),
    inspiration: kinds.map((k) => `${k}: ${pick(rng, INSPIRATION[k], 1)[0]}`),
  };
}
