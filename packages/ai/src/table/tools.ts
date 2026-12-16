// packages/ai/src/table/tools.ts
import type { Db } from '@worldstack/storage';
import type { WorldStore } from '@worldstack/storage';
import { arg, schema, str } from '../args.js';
import type { ImagePort, Tool } from '../types.js';
import { checkEncounterCard, checkNpcCard, type EncounterCard, type NpcCard } from './cards.js';
import { rateEncounter, type MonsterGroup } from './encounter.js';
import { recordGenerated, type Generated } from './history.js';
import type { Seeds } from './seeds.js';

export type Card = ({ kind: 'npc' } & NpcCard) | ({ kind: 'encounter' } & EncounterCard);
export interface TableAccess {
  world: WorldStore;
  images?: ImagePort;
  /** The rules database from 8b, when downloaded. */
  rules?: Db;
  levels(): Promise<number[]>;
  onCard(card: Card): void;
}

const NPC_SCHEMA = schema({
  name: str('Full name, uncommon and fitting the world'), role: str('What they do here'), look: str('One striking visual detail'),
  voice: str('How they talk or a mannerism'), want: str('What they want right now'), secret: str('What they hide'),
  stall: str('How they keep the party busy'), links: { type: 'array', items: { type: 'string' }, description: 'Names of related existing entities' },
}, ['name', 'role', 'look', 'voice', 'want', 'secret', 'stall']);
const GROUPS = { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, count: { type: 'integer' } }, required: ['id', 'count'] } };

export function tableTools(a: TableAccess): Tool[] {
  async function groups(list: { id: string; count: number }[]): Promise<MonsterGroup[]> {
    if (!a.rules) throw new Error('Encounter math needs the D&D rules reference: ask the GM to download it under Assistant settings.');
    const out: MonsterGroup[] = [];
    for (const g of list) {
      if (!Number.isInteger(g?.count) || g.count < 1 || g.count > 30) throw new Error('count: a whole number from 1 to 30 for each group');
      const [row] = await a.rules.all<{ xp: number | null; cr: number | null }>(
        "SELECT e.xp, e.cr FROM entries e JOIN documents d ON d.key = e.document WHERE d.enabled = 1 AND e.kind = 'creature' AND e.id = ?", [g.id]);
      if (!row || row.xp === null) throw new Error(`${g.id} is not a creature in the enabled books. Use ids from find_monsters.`);
      out.push({ xp: row.xp, cr: row.cr ?? 0, count: g.count });
    }
    return out;
  }
  const rate = async (list: { id: string; count: number }[]) => rateEncounter(await a.levels(), await groups(list));

  const tools: Tool[] = [
    {
      name: 'rate_encounter',
      description: "Encounter difficulty for the GM's party by the SRD 5.2 XP budget: total XP, the low/moderate/high budgets, the difficulty band and warnings. Use it to tune an encounter before showing it.",
      schema: schema({ monsters: GROUPS }, ['monsters']),
      async run(input) {
        return JSON.stringify(await rate(arg<{ id: string; count: number }[]>(input, 'monsters', 'array')));
      },
    },
    {
      name: 'list_battlemaps',
      description: "The GM's battle maps, optionally only those with all the given tags. Pick one that fits the scene for show_encounter.",
      schema: schema({ tags: { type: 'array', items: { type: 'string' } } }),
      async run(input) {
        const tags = (arg<string[]>(input, 'tags', 'array', true) ?? []).map((t) => String(t).toLowerCase());
        const maps = await a.world.listBattleMaps();
        return JSON.stringify(maps
          .filter((m) => tags.every((t) => m.tags.some((x) => x.toLowerCase() === t)))
          .map((m) => ({ id: m.id, name: m.name, tags: m.tags, grid: m.grid?.kind ?? 'none' })));
      },
    },
    {
      name: 'show_npc',
      description: 'Show the GM an NPC card. Call once per NPC, after reading the relevant world entries.',
      schema: NPC_SCHEMA,
      async run(input) {
        const problems = checkNpcCard(input);
        if (problems.length) throw new Error('Card not shown: ' + problems.join('; '));
        const card = { ...(input as NpcCard), links: (input as NpcCard).links ?? [] };
        await recordGenerated(a.world, { kind: 'npc', name: card.name, monsters: [], twist: card.secret });
        a.onCard({ ...card, kind: 'npc' });
        return 'Shown to the GM.';
      },
    },
    {
      name: 'show_encounter',
      description: 'Show the GM an encounter card. Monster ids must come from find_monsters; rate it with rate_encounter first. Name a battle map id from list_battlemaps when one fits.',
      schema: schema({
        title: str('Short title'), hook: str('One line: why this happens here and now'), twist: str('One twist'),
        terrain: { type: 'array', items: { type: 'string' } }, battlemap: str('Battle map id'),
        monsters: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, count: { type: 'integer' }, role: { type: 'string' }, tactics: { type: 'string' } }, required: ['id', 'name', 'count', 'role', 'tactics'] } },
      }, ['title', 'hook', 'twist', 'monsters']),
      async run(input) {
        const problems = checkEncounterCard(input);
        if (problems.length) throw new Error('Card not shown: ' + problems.join('; '));
        const card = { ...(input as EncounterCard), terrain: (input as EncounterCard).terrain ?? [] };
        if (card.battlemap && !(await a.world.listBattleMaps()).some((m) => m.id === card.battlemap))
          throw new Error('No battle map with that id. Use list_battlemaps, or leave battlemap out.');
        card.rating = await rate(card.monsters);
        await recordGenerated(a.world, { kind: 'encounter', name: card.title, monsters: card.monsters.map((m) => m.id), twist: card.twist });
        a.onCard({ ...card, kind: 'encounter' });
        return `Shown to the GM. Difficulty: ${card.rating.difficulty} (${card.rating.total} XP; moderate budget ${card.rating.budget.moderate}).`;
      },
    },
  ];
  const { images } = a;
  if (images) tools.push({
    name: 'view_battlemap',
    description: 'View a GM battle map with its grid and tokens.',
    schema: schema({ id: str('Battle map id from list_battlemaps') }, ['id']),
    async run(input, signal) {
      const id = arg<string>(input, 'id', 'string');
      const map = (await a.world.listBattleMaps()).find(m => m.id === id);
      if (!map) throw new Error('No battle map with that id. Use list_battlemaps.');
      const tokens = map.tokens.map(({ x, y, cells, label, color }) => ({ x, y, cells, label, color }));
      const { image, width, height } = await images.render({ kind: 'battlemap', hash: map.image, grid: map.grid, tokens }, signal);
      return { text: `${map.name}, ${width}×${height} px sent`, images: [image] };
    },
  });
  return tools;
}

export function tablePrompt(levels: number[]): string {
  return [
    levels.length
      ? `The party: ${levels.length} characters, levels ${levels.join(', ')}.`
      : 'There is no party set up yet; if asked for encounter difficulty, tell the GM to set up the party under Assistant settings.',
    'Table assistant. When the GM asks for an encounter: read the place and situation (read_entity, timeline), call find_monsters with fitting filters and the excluded ids you are given, call rate_encounter and adjust until it matches the difficulty asked for (moderate if unsaid), call list_battlemaps and choose one that fits, then call show_encounter. Give each monster group a role and concrete tactics tied to the terrain.',
    'When the GM needs an NPC, for example to stall the party: read what is relevant, then call show_npc with a vivid, specific character woven into this world.',
    'When asked whether an encounter or item is fair: for encounters use rate_encounter and explain the numbers and the warnings; for items compare against 3 to 5 items of the same rarity from find_items and say clearly that this is judgement, not a rule.',
    'After showing a card, add at most two sentences. Never repeat the card in text.',
  ].join('\n');
}

/** The user message for Create mode: the request, this draw's seeds, and what to avoid. */
export function createRequest(request: string, seeds: Seeds, recent: Generated[]): string {
  return [
    request.trim(),
    '',
    'Weave in at least one of these facts from the world (read them first):',
    ...seeds.facts.map((f) => `- ${f}`),
    'Draw on this inspiration where it fits:',
    ...seeds.inspiration.map((i) => `- ${i}`),
    ...(recent.length
      ? [
          'Do not reuse these recent names, twists or monsters:',
          `- names: ${recent.map((r) => r.name).join(', ')}`,
          `- twists: ${recent.map((r) => r.twist).filter(Boolean).join(' | ')}`,
          `- monster ids (pass as exclude_ids): ${[...new Set(recent.flatMap((r) => r.monsters))].join(', ') || 'none'}`,
        ]
      : []),
  ].join('\n');
}
