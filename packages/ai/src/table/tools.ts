// packages/ai/src/table/tools.ts
import * as C from '@worldstack/core';
import type { Db } from '@worldstack/storage';
import type { WorldStore } from '@worldstack/storage';
import { arg, schema, str } from '../args.js';
import type { ImagePort, Tool } from '../types.js';
import { bankAsset, credit, importAsset, type FetchImage } from '../assets/bank.js';
import { checkEncounterCard, checkNpcCard, type EncounterCard, type NpcCard } from './cards.js';
import { rateEncounter, type MonsterGroup } from './encounter.js';
import { recordGenerated, type Generated } from './history.js';
import type { Seeds } from './seeds.js';

export type Card = ({ kind: 'npc' } & NpcCard) | ({ kind: 'encounter' } & EncounterCard);
export interface TableAccess {
  world: WorldStore;
  images?: ImagePort;
  /** Called after edit_battlemap saves, so open views reload. */
  onBattleMap?: () => void;
  /** Downloads asset-bank images for maps and token faces. */
  assets?: FetchImage;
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

const HASH = /^[a-f0-9]{64}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const NUM = { type: 'number' };
const GRID = { type: ['object', 'null'], description: 'null removes the grid', properties: { kind: { enum: ['square', 'hex'] }, size: NUM, x: NUM, y: NUM, feet: NUM }, required: ['kind', 'size', 'x', 'y', 'feet'] };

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
  /** The image a token shows: its own, else its linked entity's. */
  async function tokenImage(t: C.BattleToken): Promise<string | undefined> {
    if (t.image) return t.image;
    if (t.ref?.kind !== 'entity' || !C.getEntry(a.world.index, t.ref.id)) return undefined;
    return C.entityImage(a.world.index, t.ref.id, await a.world.entity(t.ref.id));
  }
  async function battleMap(input: unknown) {
    const id = arg<string>(input, 'id', 'string');
    const map = (await a.world.listBattleMaps()).find((m) => m.id === id);
    if (!map) throw new Error('No battle map with that id. Use list_battlemaps.');
    return map;
  }
  const hasAsset = (h: string) => a.world.readAsset(h).then(() => true, () => false);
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
    {
      name: 'read_battlemap',
      description: 'Read a GM battle map: name, tags, grid and every token (id, label, x, y in image pixels, cells, color, ref, image: its own asset hash, "entity default" or none).',
      schema: schema({ id: str('Battle map id from list_battlemaps') }, ['id']),
      async run(input) {
        const map = await battleMap(input);
        return JSON.stringify({
          id: map.id, name: map.name, tags: map.tags, grid: map.grid,
          tokens: await Promise.all(map.tokens.map(async ({ id, label, x, y, cells, color, ref, image }) =>
            ({ id, label, x, y, cells, color, ref, image: image ?? ((await tokenImage({ id, label, x, y, cells, color, ...(ref && { ref }) })) ? 'entity default' : null) }))),
        });
      },
    },
    {
      name: 'edit_battlemap',
      description: "Edit a GM battle map directly (no approval step: battle maps are the GM's local table tool, not shared world data). Coordinates are image pixels and snap to the grid. Order: grid/tags, add, move, remove, images. If any row is invalid nothing is saved. A token linked with `entity` shows that entity's image unless it has its own.",
      schema: schema({
        id: str('Battle map id'),
        add: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, x: NUM, y: NUM, cells: { type: 'integer', description: '1 to 6, default 1' }, color: { type: 'string', description: '#rrggbb' }, entity: str('World entity id to link'), statblock: str('Rules creature id to link'), image: str('Asset hash (64 hex), or asset:<id> from find_assets') }, required: ['label', 'x', 'y'] } },
        move: { type: 'array', items: { type: 'object', properties: { token: { type: 'string' }, x: NUM, y: NUM }, required: ['token', 'x', 'y'] } },
        remove: { type: 'array', items: { type: 'string' }, description: 'Token ids' },
        images: { type: 'array', items: { type: 'object', properties: { token: { type: 'string' }, image: { type: ['string', 'null'], description: 'Asset hash, asset:<id> from find_assets, or null to use the entity default' } }, required: ['token', 'image'] } },
        grid: GRID, tags: { type: 'array', items: { type: 'string' } },
      }, ['id']),
      async run(input) {
        const map = await battleMap(input);
        const o = { ...(input as Record<string, unknown>) };
        // "asset:<id>" names an asset-bank image: copy it into the world first, then treat it like any hash.
        for (const key of ['add', 'images']) if (Array.isArray(o[key])) o[key] = await Promise.all((o[key] as unknown[]).map(async (r) => {
          if (!isObj(r) || typeof r.image !== 'string' || !r.image.startsWith('asset:')) return r;
          if (!a.assets) throw new Error('Asset-bank images cannot be downloaded here.');
          return { ...r, image: await importAsset(a.world, a.assets, await bankAsset(r.image.slice(6))) };
        }));
        const list = (k: string): unknown[] => (o[k] === undefined || o[k] === null ? [] : Array.isArray(o[k]) ? (o[k] as unknown[]) : [null]);
        const bad: string[] = [];
        const next: C.BattleMap = { ...map, tokens: map.tokens.map((t) => ({ ...t })) };
        if ('grid' in o) next.grid = o.grid as C.BattleGrid | null;
        if (Array.isArray(o.tags)) next.tags = o.tags as string[];
        const find = (what: string, i: number, id: unknown) => {
          const t = next.tokens.find((x) => x.id === id);
          if (!t) bad.push(`${what}[${i}]: no token ${String(id)}`);
          return t;
        };
        const real = async (what: string, i: number, h: unknown) => {
          if (typeof h !== 'string' || !HASH.test(h) || !(await hasAsset(h))) { bad.push(`${what}[${i}]: image must be an existing asset hash`); return false; }
          return true;
        };
        for (const [i, r] of list('add').entries()) {
          if (!isObj(r) || typeof r.label !== 'string' || typeof r.x !== 'number' || typeof r.y !== 'number') { bad.push(`add[${i}]: label, x, y required`); continue; }
          const cells = (r.cells ?? 1) as number;
          const [x, y] = C.snap(next.grid, r.x, r.y, Number.isInteger(cells) ? cells : 1);
          const t: C.BattleToken = { id: C.newId(), label: r.label, x, y, cells, color: typeof r.color === 'string' ? r.color : '#a3392f' };
          if (r.entity !== undefined) {
            if (typeof r.entity !== 'string' || !C.getEntry(a.world.index, r.entity)) { bad.push(`add[${i}]: no entity ${String(r.entity)}`); continue; }
            t.ref = { kind: 'entity', id: r.entity };
          } else if (r.statblock !== undefined) {
            if (typeof r.statblock !== 'string') { bad.push(`add[${i}]: statblock must be a string`); continue; }
            if (a.rules && !(await a.rules.all("SELECT 1 FROM entries WHERE kind = 'creature' AND id = ?", [r.statblock])).length) { bad.push(`add[${i}]: no creature ${r.statblock}`); continue; }
            t.ref = { kind: 'statblock', id: r.statblock };
          }
          if (r.image !== undefined) { if (!(await real('add', i, r.image))) continue; t.image = r.image as string; }
          next.tokens.push(t);
        }
        for (const [i, r] of list('move').entries()) {
          if (!isObj(r) || typeof r.x !== 'number' || typeof r.y !== 'number') { bad.push(`move[${i}]: token, x, y required`); continue; }
          const t = find('move', i, isObj(r) ? r.token : undefined);
          if (t) [t.x, t.y] = C.snap(next.grid, r.x, r.y, t.cells);
        }
        for (const [i, id] of list('remove').entries()) {
          const t = find('remove', i, id);
          if (t) next.tokens.splice(next.tokens.indexOf(t), 1);
        }
        for (const [i, r] of list('images').entries()) {
          if (!isObj(r)) { bad.push(`images[${i}]: token and image required`); continue; }
          const t = find('images', i, r.token);
          if (!t) continue;
          if (r.image === null) delete t.image;
          else if (await real('images', i, r.image)) t.image = r.image as string;
        }
        if (next.tokens.length > C.MAX_TOKENS) bad.push(`a map holds at most ${C.MAX_TOKENS} tokens`);
        if (!bad.length && !C.isBattleMap(next)) bad.push('the result is not a valid battle map (check grid, tags, colors #rrggbb, labels, cells 1 to 6, coordinates 0 or more)');
        if (bad.length) throw new Error('Nothing saved. ' + bad.join('; '));
        await a.world.saveBattleMap(next);
        a.onBattleMap?.();
        return `Saved ${map.name}: ${list('add').length} added, ${list('move').length} moved, ${list('remove').length} removed, ${list('images').length} images changed${'grid' in o ? ', grid changed' : ''}${o.tags ? ', tags changed' : ''}. Now ${next.tokens.length} tokens.`;
      },
    },
  ];
  const fetchImage = a.assets;
  if (fetchImage) tools.push({
    name: 'import_battlemap',
    description: 'When the GM requests an import, add a new map from the Battle Maps collection in find_assets.',
    schema: schema({ asset: str('Battle map asset id') }, ['asset']),
    async run(input) {
      const asset = await bankAsset(arg(input, 'asset', 'string'));
      if (asset.kind !== 'battlemap') throw new Error('Choose a Battle Maps asset from find_assets.');
      const image = await importAsset(a.world, fetchImage, asset);
      const id = C.newId();
      const grid: C.BattleGrid | null = asset.gridSize ? { kind: 'square', size: asset.gridSize, feet: 5, x: 0, y: 0 } : null;
      await a.world.saveBattleMap({ id, name: asset.title, image, tags: asset.tags, grid, tokens: [] });
      a.onBattleMap?.();
      return JSON.stringify({ id, credit: credit(asset) });
    },
  });
  const { images } = a;
  if (images) tools.push({
    name: 'view_battlemap',
    description: 'View a GM battle map with its grid and tokens.',
    schema: schema({ id: str('Battle map id from list_battlemaps') }, ['id']),
    async run(input, signal) {
      const map = await battleMap(input);
      const tokens = await Promise.all(map.tokens.map(async (t) => {
        const image = await tokenImage(t);
        return { x: t.x, y: t.y, cells: t.cells, label: t.label, color: t.color, ...(image && { image }) };
      }));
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
    'Battle maps: read_battlemap shows tokens and ids; edit_battlemap places, moves and removes tokens, sets token images and the grid or tags directly (coordinates are image pixels, they snap to the grid); link a token to an entity and it shows that entity\'s image, or give it an asset-bank image as asset:<id> from find_assets. Look with view_battlemap after editing.',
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
