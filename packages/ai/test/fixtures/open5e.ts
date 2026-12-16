// packages/ai/test/fixtures/open5e.ts
const srd24 = { key: 'srd-2024', name: 'System Reference Document 5.2', gamesystem: { key: '5e-2024' } };
const tob = { key: 'tob', name: 'Tome of Beasts', gamesystem: { key: '5e-2014' } };

export const documents = [
  { key: 'srd-2024', name: 'System Reference Document 5.2', display_name: '5e 2024 Rules', gamesystem: { key: '5e-2024', name: '5th Edition 2024' },
    publisher: { key: 'wizards-of-the-coast', name: 'Wizards of the Coast' }, licenses: [{ key: 'cc-by-40', name: 'CC-BY 4.0' }],
    permalink: 'https://dnd.wizards.com/resources/systems-reference-document' },
  { key: 'tob', name: 'Tome of Beasts', display_name: 'Tome of Beasts', gamesystem: { key: '5e-2014', name: '5th Edition 2014' },
    publisher: { key: 'kobold-press', name: 'Kobold Press' }, licenses: [{ key: 'ogl10a', name: 'OGL 1.0a' }],
    permalink: 'https://koboldpress.com/tome-of-beasts/' },
];

export const ooze = {
  key: 'srd-2024_gray-ooze', name: 'Gray Ooze', document: srd24, type: { key: 'ooze', name: 'Ooze' }, size: { key: 'medium', name: 'Medium' },
  challenge_rating: 0.5, experience_points: 100, alignment: 'unaligned', armor_class: 9, armor_detail: 'natural armor',
  hit_points: 22, hit_dice: '3d8 + 9', speed_all: { unit: 'feet', walk: 10, climb: 10, swim: 0, fly: 0, burrow: 0, hover: false },
  ability_scores: { strength: 12, dexterity: 6, constitution: 16, intelligence: 1, wisdom: 6, charisma: 2 },
  modifiers: { strength: 1, dexterity: -2, constitution: 3, intelligence: -5, wisdom: -2, charisma: -4 },
  skill_bonuses: { stealth: 2 }, passive_perception: 8,
  resistances_and_immunities: { damage_resistances_display: 'acid, cold, fire', damage_immunities_display: '', damage_vulnerabilities_display: '', condition_immunities_display: '' },
  blindsight_range: 60, darkvision_range: null, tremorsense_range: null, truesight_range: null,
  languages: { as_string: '' }, environments: [{ key: 'underdark', name: 'Underdark' }],
  traits: [{ name: 'Amorphous', desc: 'The ooze can move through a space as narrow as 1 inch.' }],
  actions: [{ name: 'Pseudopod', desc: 'Melee Attack Roll: +3, reach 5 ft. Hit: 10 (2d8 + 1) Acid damage.', action_type: 'ACTION', legendary_action_cost: null, usage_limits: null }],
};
export const drake = {
  ...ooze, key: 'tob_ash-drake', name: 'Ash Drake', document: tob, type: { key: 'dragon', name: 'Dragon' }, size: { key: 'small', name: 'Small' },
  challenge_rating: 4, experience_points: 1100, environments: [{ key: 'mountain', name: 'Mountain' }], traits: [],
  actions: [{ name: 'Ash Breath', desc: 'Recharge 6.', action_type: 'ACTION', legendary_action_cost: null, usage_limits: { type: 'RECHARGE_ON_ROLL', param: 6 } }],
};
export const goblin = { ...ooze, key: 'srd-2024_goblin-warrior', name: 'Goblin Warrior', type: { key: 'fey', name: 'Fey' }, size: { key: 'small', name: 'Small' },
  challenge_rating: 0.25, experience_points: 50, environments: [{ key: 'forest', name: 'Forest' }] };
export const grappling = { key: 'srd-2024_grappling', name: 'Grappling', document: 'srd-2024', desc: 'When you grapple a creature, the target has the Grappled condition.' };
export const grappled = { key: 'srd-2024_grappled', name: 'Grappled', document: srd24, descriptions: [{ desc: "A Grappled creature's Speed is 0." }] };
export const cloak = { key: 'srd-2024_cloak-of-elvenkind', name: 'Cloak of Elvenkind', document: srd24, category: { key: 'wondrous-item', name: 'Wondrous Item' },
  rarity: { key: 'uncommon', name: 'Uncommon', rank: 2 }, requires_attunement: true, desc: 'While you wear this cloak, Wisdom (Perception) checks made to see you have Disadvantage.' };

const page = (results: unknown[], next: string | null = null) => JSON.stringify({ count: results.length, next, previous: null, results });

/** A fake Open5e: answers the paths the importer asks for. */
export function fakeOpen5e(log: string[] = []) {
  return async (path: string): Promise<string> => {
    log.push(path);
    if (path.startsWith('documents/')) return page(documents);
    const [endpoint, query] = path.split('/?');
    const key = new URLSearchParams(query).get('document__key');
    const pageNo = new URLSearchParams(query).get('page');
    const content: Record<string, unknown[]> = {
      creatures: key === 'tob' ? [drake] : pageNo === '2' ? [goblin] : [ooze],
      rules: key === 'srd-2024' ? [grappling] : [],
      conditions: key === 'srd-2024' ? [grappled] : [],
      magicitems: key === 'srd-2024' ? [cloak] : [],
    };
    const next = endpoint === 'creatures' && key === 'srd-2024' && !pageNo
      ? `https://api.open5e.com/v2/creatures/?document__key=srd-2024&format=json&limit=200&page=2` : null;
    return page(content[endpoint!] ?? [], next);
  };
}
