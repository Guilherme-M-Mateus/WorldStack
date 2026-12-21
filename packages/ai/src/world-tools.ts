// packages/ai/src/world-tools.ts
import * as C from '@worldstack/core';
import { tableView, type TableView, type WorldStore } from '@worldstack/storage';
import { arg, num, schema, str } from './args.js';
import { imageSize } from './image-size.js';
import { draft } from './changes/engine.js';
import { isOp, type Op } from './changes/ops.js';
import type { ChangeSet, changeSetWriter } from './changes/sets.js';
import { imageEntry } from './changes/image.js';
import { bankAsset, collections, credit, importAsset, loadBank, searchBank, type FetchImage } from './assets/bank.js';
import { H, W, biomeTable } from '@worldstack/core/geo';
import { areaCells, areaPoints, cellAt, cellsAround, describeCell, inside, pointOf, resolvePlane, riverPath, summary, terrainOf, terrainWorld } from './terrain.js';
import { cityEdits, cityOf, cityWorld, mergeCityParams, mergeCitySite } from './city.js';
import type { ImagePort, Tool } from './types.js';

export interface WorldAccess {
  world: WorldStore;
  audience?: C.Audience;
  day?: number;
  images?: ImagePort;
  attachments?: () => { hash: string; name: string }[];
  /** Downloads asset-bank images; without it the assistant can search the bank but not use its images. */
  assets?: FetchImage;
  /** Same filter as the navigator: hides entries outside the viewing date for restricted users. */
  visible(entry: C.IndexEntry): boolean;
  /** Present only when the user can edit the world. */
  propose?: { author: string; writer: ReturnType<typeof changeSetWriter> };
}

type Input = Parameters<ReturnType<typeof changeSetWriter>['add']>[0][number];
const entity = str('Entity id or ref:eN from propose_entity');
const note = str('One line for the GM');
const planeArg = { description: `Preset name (${C.planePresets.map(p => p.plane.name).join(', ')}) or a plane object { name, sea, seaColor, lake, lakeColor, riverColor (#rrggbb), seasons, rivers, landmarks (percent), looks: [{ biome: built-in name, name?, color? }], custom: [{ name, color, texture (${C.textures.join(', ')}), density 0-5, icons: [[sprite, weight]], temp?, rain?, height?: [min, max] (°C, mm, m), replaces?: [built-in biome names] }] } (missing fields default to the Material plane)`,
  anyOf: [{ type: 'string' }, { type: 'object' }] };
const areas = { type: 'array', items: schema({
  entity, points: { type: 'array', description: 'Ordered perimeter vertices, 3 to 4096. Follow terrain bends. No crossing edges.', items: { type: 'array', items: { type: 'number' } } },
  snap: { type: 'string', enum: ['land', 'water'], description: 'Generated terrain only. Trace the largest connected outer shoreline of this surface inside the rough polygon. Includes enclosed holes. Draw separate polygons for islands.' },
  color: str('Hex colour'), secret: { type: 'boolean' },
}, ['entity', 'points']) };
const fieldDefs = { type: 'array', items: schema({ label: str('Field label'), kind: str('Field kind'), options: { type: 'object' } }, ['label', 'kind']) };
const json = (v: unknown) => JSON.stringify(v);
const palette = ['#9b3d2e', '#2f5d8a', '#6a4c93', '#2e7d5b', '#b07a1f', '#8a2f5d', '#3d6f6f', '#7a5230'];
/** Same colour per entity as the map editor picks. */
const colorFor = (id: string) => id.startsWith('#') ? id : palette[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % palette.length]!;

export function worldTools(a: WorldAccess): Tool[] {
  // The pending proposal belongs to the conversation. Each call gets its own current audience projection.
  const state: { current?: ChangeSet } = {};
  return buildTools(a, state).map(tool => ({
    ...tool,
    async run(input, signal) {
      const view = await tableView(a.world, a.audience ?? { role: 'viewer' }, a.day, a.visible);
      for (const e of view.entries) if (!a.visible(e)) C.removeEntity(view.index, e.id);
      return buildTools(a, state, view).find(t => t.name === tool.name)!.run(input, signal);
    },
  }));
}

function buildTools(a: WorldAccess, state: { current?: ChangeSet }, view?: TableView): Tool[] {
  const { world, images } = a;
  const audience = a.audience ?? { role: 'viewer' };
  const index = view?.index ?? world.index;
  const typeName = (id: string) => C.getType(index, id)?.name ?? id;
  const visibleEntry = (id: string) => {
    const e = C.getEntry(index, id);
    if (!e || !a.visible(e)) throw new Error(`There is no entity with id ${id}. Use search or list_entities.`);
    return e;
  };
  async function markdown(id:string) {
    const e = visibleEntry(id);
    const doc = await view!.doc(id,true);
    const ctx = C.mirrorContext(index);
    return view!.gm ? C.entityToMarkdown(ctx,doc,true,{gm:await world.named('entity/'+id+'/gm')})
      : C.playerMarkdown(ctx,e,doc,view!.k?.snippets ?? [],!C.getEntry(world.index,id),true);
  }
  const findType = (wanted: string) => {
    const t = C.listTypes(index).find((t) => t.id === wanted || t.name.toLowerCase() === wanted.trim().toLowerCase());
    if (!t) throw new Error(`No type "${wanted}". Types: ${C.listTypes(index).map((t) => t.name).join(', ')}`);
    return t;
  };
  async function pending() {
    if (!C.manager(audience) || !a.propose) throw Error('No proposals available');
    const copy = await draft(world);
    for (const op of state.current?.ops ?? []) await copy.preview(op);
    return copy;
  }
  type Draft = Awaited<ReturnType<typeof pending>>;
  function target(copy: Draft, id: string) {
    const entry = C.getEntry(copy.index, copy.lookup(id));
    // A ref: entity was created earlier in this change set; the visibility filter only knows existing ones.
    if (!entry || (!id.startsWith('ref:') && !a.visible(entry))) throw new Error(`There is no entity with id ${id}. Use search or list_entities.`);
    return entry;
  }
  async function propose(input: unknown, items: unknown[], build: (item: unknown, copy: Draft) => Input | Promise<Input>) {
    const why = arg<string>(input, 'note', 'string', true) ?? '';
    if (why.length > 2000) throw new Error('The note is too long (2000 characters).');
    if (!items.length) throw new Error('items must have at least one entry');
    const copy = await pending();
    const ops: Input[] = [];
    const problems: string[] = [];
    let n = state.current?.ops.filter(op => op.kind === 'entity').length ?? 0;
    for (const [i, item] of items.entries()) {
      try {
        const op = await build(item, copy);
        const candidate = { ...op, id: 'check', ...(op.kind === 'entity' && { ref: 'e' + ++n }) };
        if (!isOp(candidate)) throw new Error(`Invalid or oversized ${op.kind} operation`);
        if ('entityId' in candidate && candidate.kind !== 'restore') target(copy, candidate.entityId);
        const preview = await copy.preview(candidate);
        if (preview.problems.length) throw new Error(preview.problems.join('; '));
        ops.push(op);
      } catch (e) {
        problems.push(`Item ${i + 1}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (problems.length) throw new Error('Not proposed. Fix these and try again: ' + problems.join('; '));
    const { set, refs } = await a.propose!.writer.add(ops, why);
    state.current = set;
    return `Proposed. The GM will review it in the Proposals tab (id ${set.id}).` +
      (refs.length ? ' Use ' + refs.map(ref => 'ref:' + ref).join(', ') + ' in later calls.' : '');
  }

  function batch(kind: string, description: string, properties: Record<string, unknown>, build: (item: unknown, copy: Draft) => Input): Tool {
    return {
      name: 'propose_' + kind,
      description: `Propose ${description}. The GM reviews these proposals before applying them.`,
      schema: schema({ items: { type: 'array', items: schema(properties, kind === 'type_change' ? ['type'] : Object.keys(properties)) }, note }, ['items']),
      async run(input) { return propose(input, arg(input, 'items', 'array'), build); },
    };
  }
  const entityId = (item: unknown) => arg<string>(item, 'entity', 'string');

  const map = str('Map id from list_maps');
  const pin = str('Pin id from read_map');
  const xy = { x: num('Fraction of image width'), y: num('Fraction of image height') };
  function visibleMap(input: unknown) {
    const entry = visibleEntry(arg(input, 'map', 'string'));
    if (entry.typeId !== C.MAP_TYPE) throw new Error('Expected a map id from list_maps');
    return entry;
  }
  function mapData(id: string) {
    return view!.doc(id,true).then(doc => {
      const base = doc.getMap('map').get('base');
      const pins = C.mapPins(doc).flatMap(([key, { entityId, coordinates: [x, y] }]) => {
        const e = C.getEntry(index, entityId);
        return e && a.visible(e) ? [{ pin: key.slice(4), entityId, name: e.name, x: +x.toFixed(3), y: +y.toFixed(3) }] : [];
      });
      return {
        hash: C.isMapBase(base) && base.kind === 'image' ? base.hash : null,
        terrain: C.isTerrain(base) ? { width: 2048, height: 1024 } : null, // terrain v2 canvas (geo W × H)
        pins,
      };
    });
  }

  const r3 = (v: number) => +v.toFixed(3);
  /** Shapes and claims visible to this audience at the viewing date, plus fog to hide things under it from players. */
  async function mapLayers(id: string) {
    const doc = await view!.projected(id, false);
    const secret = view!.gm ? (await world.named('entity/' + id + '/gm')).getMap('map') : undefined;
    const resolve = C.resolver(index);
    const features = [...C.mapFeatures(doc)].filter(([, f]) => f.type !== 'Claim' || a.day === undefined || C.inRange(f, a.day, resolve));
    const fog = view!.gm ? [] : features.flatMap(([, f]) => f.type === 'Fog' ? [f.coordinates] : []);
    const hidden = (x: number, y: number) => fog.some(poly => inside([x, y], poly));
    const named = (entityId?: string) => {
      const e = entityId ? C.getEntry(index, entityId) : undefined;
      return e && a.visible(e) ? { entityId, name: e.name } : undefined;
    };
    const centre = (pts: C.MapPoint[]) => [r3(pts.reduce((t, p) => t + p[0], 0) / pts.length), r3(pts.reduce((t, p) => t + p[1], 0) / pts.length)];
    const list = features.flatMap(([key, f]): Record<string, unknown>[] => {
      if (f.type === 'Point') return [];
      const common = { key, ...(secret?.has(key) && { secret: true }) };
      if (f.type === 'Fog') return view!.gm ? [{ ...common, type: 'fog', points: f.coordinates.length, centre: centre(f.coordinates) }] : [];
      if (f.type === 'Label') return hidden(...f.coordinates) ? [] : [{ ...common, type: 'label', text: f.text, x: r3(f.coordinates[0]), y: r3(f.coordinates[1]), color: f.color }];
      if (f.type === 'Claim') { const who = named(f.entityId); return who ? [{ ...common, type: 'claim', ...who, cells: f.cells.length, color: f.color }] : []; }
      const who = named(f.entityId);
      if (f.type === 'Polygon' && !who) return [];
      const pts = f.coordinates.length > 24 ? f.coordinates.filter((_, i) => i % Math.ceil(f.coordinates.length / 24) === 0) : f.coordinates;
      return [{ ...common, type: f.type === 'Polygon' ? (f.territory ? 'territory' : 'region') : 'path', ...who, color: f.color, ...(f.type === 'LineString' && f.speed && { speed: f.speed }),
        centre: centre(f.coordinates), points: pts.map(([x, y]) => [r3(x), r3(y)]) }];
    });
    const settings = doc.getMap('map').get('settings');
    return { doc, features, list, hidden, settings: C.isMapSettings(settings) ? settings : undefined };
  }

  const tools: Tool[] = [
    {
      name: 'search',
      description: 'Full-text search over entity names, field values and page text. Returns ids, names, types and snippets.',
      schema: schema({ query: str('Words to find'), limit: num('Maximum results, default 20, at most 50') }, ['query']),
      async run(input) {
        const limit = Math.min(arg<number>(input, 'limit', 'number', true) ?? 20, 50);
        const hits = await view!.search(arg<string>(input, 'query', 'string'), limit * 2);
        return json(hits.flatMap((h) => {
          const e = C.getEntry(index, h.id);
          return e && a.visible(e) ? [{ id: h.id, name: h.name, type: typeName(e.typeId), snippet: h.snippet }] : [];
        }).slice(0, limit));
      },
    },
    {
      name: 'list_types',
      description: 'The entity types of this world and their fields. Field labels are the keys used in entity files.',
      schema: schema({}),
      async run() {
        return json(C.listTypes(index).map((t) => ({
          id: t.id, name: t.name,
          fields: [...C.fieldKeys(t).pub,...(C.manager(audience)?C.fieldKeys(t).gm:[])].map(([label, f]) => ({ label, kind: f.kind, ...(f.gmOnly && {gmOnly:true}), ...(Object.keys(f.options).length && { options: f.options }) })),
        })));
      },
    },
    {
      name: 'list_entities',
      description: 'Entities in this world, optionally of one type (id or name). At most 300.',
      schema: schema({ type: str('Type id or name') }),
      async run(input) {
        const wanted = arg<string>(input, 'type', 'string', true);
        const typeId = wanted ? findType(wanted).id : undefined;
        return json(C.listEntries(index, typeId).filter(a.visible).slice(0, 300).map((e) => ({ id: e.id, name: e.name, type: typeName(e.typeId) })));
      },
    },
    {
      name: 'read_entity',
      description: 'One entity as a Markdown file: YAML frontmatter with its fields (dated values as timelines) and its page text. Links are written [[Name]].',
      schema: schema({ id: entity }, ['id']),
      async run(input) {
        const id = arg<string>(input, 'id', 'string');
        if (id.startsWith('ref:')) {
          const copy = await pending();
          target(copy, id);
          return copy.markdown(id);
        }
        visibleEntry(id);
        return markdown(id);
      },
    },
    {
      name: 'timeline',
      description: 'Dated facts. With entityId: that entity\'s lifespan and every dated field value. Without: every entity whose lifespan overlaps the from/to window (events, reigns, lives). Dates use the world calendar, as in entity files.',
      schema: schema({ entityId: entity, from: str('Start date, inclusive'), to: str('End date, exclusive') }),
      async run(input) {
        const id = arg<string>(input, 'entityId', 'string', true);
        const copy = id?.startsWith('ref:') ? await pending() : undefined;
        const source = copy?.index ?? index;
        const ctx = C.mirrorContext(source);
        const resolve = C.resolver(source);
        const from = arg<string>(input, 'from', 'string', true);
        const to = arg<string>(input, 'to', 'string', true);
        const window = from || to ? ctx.parseBound({ ...(from && { from }), ...(to && { to }) }) : {};
        if (!window) throw new Error('Cannot read those dates. Write them the way entity files do.');
        const lo = C.startOf(window, resolve);
        const hi = window.to === undefined ? Infinity : resolve(window.to) ?? Infinity;
        const overlaps = (r: C.Range) => C.startOf(r, resolve) < hi && (r.to === undefined ? Infinity : resolve(r.to) ?? Infinity) > lo;
        const out: Record<string, unknown>[] = [];
        const entries = id ? [copy ? target(copy, id) : visibleEntry(id)] : C.listEntries(index).filter(a.visible);
        for (const e of entries)
          if (e.exists && overlaps(e.exists)) out.push({ entity: e.name, id: id ?? e.id, type: typeName(e.typeId), what: 'exists', ...ctx.bound(e.exists) });
        if (id) {
          const type = C.getType(source, entries[0]!.typeId);
          const values = copy ? C.getFieldValues(await copy.entity(copy.lookup(id))) : C.getFieldValues(await view!.projected(id,false));
          for (const f of type?.fields ?? []) {
            const v = values[f.id];
            if (!C.isTimeline(v)) continue;
            for (const t of v.timeline)
              if (overlaps(t)) out.push({ field: f.label, value: C.formatValue(ctx, f, t.value), ...ctx.bound(C.rangeOf(t)) });
          }
        }
        return json(out.slice(0, 300));
      },
    },
    {
      name: 'backlinks',
      description: 'Up to 100 visible entities linking to this entity by mention or field.',
      schema: schema({ entity }, ['entity']),
      async run(input) {
        const id = entityId(input);
        const copy = id.startsWith('ref:') ? await pending() : undefined;
        const wanted = copy ? target(copy, id).id : visibleEntry(id).id;
        const source = copy?.index ?? index;
        const out = [];
        for (const e of C.listEntries(source).filter(a.visible)) {
          const links = copy ? C.extractLinks(source, await copy.entity(e.id)) : C.extractLinks(index,await view!.projected(e.id));
          if (links.includes(wanted)) out.push({ id: copy?.publicId(e.id) ?? e.id, name: e.name });
          if (out.length === 100) break;
        }
        return json(out);
      },
    },
    {
      name: 'list_maps',
      description: 'Visible maps with pin counts and whether they have a base image.',
      schema: schema({}),
      async run() {
        const maps = [];
        for (const { id, name } of C.listEntries(index, C.MAP_TYPE).filter(a.visible)) {
          const { pins, hash } = await mapData(id);
          maps.push({ id, name, pins: pins.length, hasImage: !!hash });
        }
        return json(maps);
      },
    },
    {
      name: 'read_map',
      description: 'Read a map: size in pixels, scale settings, visible pins, regions, territories, paths, labels and claims with fractional coordinates from the top left. For generated terrain maps also biomes, rivers, lakes and named landmarks. Generated cities report canvas size in metres.',
      schema: schema({ map }, ['map']),
      async run(input) {
        const { id, name } = visibleMap(input);
        const { hash, pins, terrain } = await mapData(id);
        let size = terrain;
        if (hash) {
          try { size = imageSize(await world.readAsset(hash)); }
          catch { /* The image may not have synced yet. */ }
        }
        const layers = await mapLayers(id);
        const city = cityOf(layers.doc);
        if (city) {
          const { size: metres } = cityWorld(city);
          size = { width: metres, height: metres };
        }
        const t = terrainOf(layers.doc);
        let land;
        if (t) {
          try { land = summary(await terrainWorld(t, h => world.readAsset(h)), layers.hidden); }
          catch { land = 'unavailable: the terrain data has not synced yet'; }
        }
        return json({ id, name, width: size?.width ?? null, height: size?.height ?? null, pins,
          ...(city && { city: true, units: 'metres' }),
          ...(layers.settings && { settings: layers.settings }), ...(layers.list.length && { features: layers.list }),
          ...(t && { terrain: { template: t.base.template, seed: t.base.seed, climate: t.climate, ...(typeof land === 'string' ? { status: land } : land) } }) });
      },
    },
    {
      name: 'read_city',
      description: 'Read a generated city map: basic parameters, overrides, resolved plan, site, edit counts, notable buildings and wards. Positions are fractions of the canvas from the top left.',
      schema: schema({ map }, ['map']),
      async run(input) {
        const { id, name } = visibleMap(input);
        const layers = await mapLayers(id);
        const data = cityOf(layers.doc);
        if (!data) throw new Error('Expected a generated city map. Use read_map for other maps.');
        const { overrides, ...params } = data.params;
        const city = cityWorld(data);
        const { counts, ...plan } = city.plan;
        const position = (b: C.Building): [number, number] => [0, 1].map(axis =>
          b.polygon.reduce((sum, p) => sum + p[axis]!, 0) / (b.polygon.length * city.size)) as [number, number];
        const buildings = [];
        for (const b of city.buildings) {
          if (!b.name) continue;
          const at = position(b);
          if (layers.hidden(...at)) continue;
          buildings.push({ kind: C.kindName(b.kind, params.era), name: b.name, at });
          if (buildings.length === 40) break;
        }
        const wards: Partial<Record<C.WardKind, number>> = {};
        for (const { kind } of city.wards) wards[kind] = (wards[kind] ?? 0) + 1;
        const { pins } = await mapData(id);
        const countSummary: Record<string, number> = {};
        for (const [kind, count] of Object.entries(counts)) {
          if (!count) continue;
          const label = C.kindName(kind, params.era);
          countSummary[label] = (countSummary[label] ?? 0) + count;
        }
        return json({ name, seed: data.base.seed, params, overrides,
          plan: { ...plan, counts: countSummary }, site: data.site, editCount: data.edits.length, skippedCount: city.stats.skipped,
          notables: { pins: pins.filter(p => !layers.hidden(p.x, p.y)), buildings }, wards });
      },
    },
    {
      name: 'inspect_map',
      description: 'What is at one point of a map, like hovering it: terrain, elevation, climate, river, landmark (terrain maps), plus the regions, territories and claims containing it and pins within 0.03.',
      schema: schema({ map, ...xy }, ['map', 'x', 'y']),
      async run(input) {
        const { id } = visibleMap(input);
        const x = arg<number>(input, 'x', 'number'), y = arg<number>(input, 'y', 'number');
        if (x < 0 || x > 1 || y < 0 || y > 1) throw new Error('Coordinates must be between 0 and 1');
        const layers = await mapLayers(id);
        if (layers.hidden(x, y)) return json({ x, y, hidden: 'This part of the map is covered by fog.' });
        const t = terrainOf(layers.doc);
        const city = cityOf(layers.doc);
        const generated = city ? cityWorld(city) : undefined;
        const building = generated && C.buildingAt(generated, x * generated.size, y * generated.size);
        const ward = generated && C.wardAt(generated, x * generated.size, y * generated.size);
        const w = t ? await terrainWorld(t, h => world.readAsset(h)) : undefined;
        const cell = w ? cellAt(w, x, y) : -1;
        const within = layers.features.flatMap(([key, f]) => {
          const e = 'entityId' in f && f.entityId ? C.getEntry(index, f.entityId) : undefined;
          const hit = f.type === 'Polygon' ? inside([x, y], f.coordinates) : f.type === 'Claim' && cell >= 0 && f.cells.includes(cell);
          return hit && e && a.visible(e) ? [{ key, type: f.type === 'Claim' ? 'claim' : f.type === 'Polygon' && f.territory ? 'territory' : 'region', entityId: e.id, name: e.name }] : [];
        });
        const { pins } = await mapData(id);
        return json({ x, y, ...(w && describeCell(w, cell)),
          ...(city && { city: true, ...(building && { building: { kind: C.kindName(building.kind, city.params.era), name: building.name } }),
            ...(ward && { ward: ward.kind }) }), ...(within.length && { within }),
          ...(pins.length && { nearby: pins.filter(p => Math.hypot(p.x - x, p.y - y) <= 0.03) }) });
      },
    },
  ];
  tools.push({
    name: 'find_assets',
    description: 'Search public-domain and CC0 images for entities, tokens and maps. Artwork contains historical art. Search Characters by race, profession, clothes or age, Items by equipment, Locations by setting and Battle Maps by terrain.',
    schema: schema({ query: str('Words such as "dwarf", "steel armor", "town", "castle". Omit to browse a collection.'),
      collection: { type: 'string', enum: collections },
      kind: { type: 'string', enum: ['person', 'creature', 'animal', 'place', 'weather', 'item', 'scene', 'battlemap'] }, limit: num('Default 12, at most 30') }),
    async run(input) {
      const kind = arg<string>(input, 'kind', 'string', true);
      const found = searchBank(await loadBank(), arg<string>(input, 'query', 'string', true) ?? '', kind,
        Math.min(arg<number>(input, 'limit', 'number', true) ?? 12, 30), arg(input, 'collection', 'string', true));
      return found.length ? json(found.map(({ id, collection, kind, title, creator, date, tags }) => ({ id, collection, kind, title, creator, date, tags: tags.slice(0, 8) })))
        : 'Nothing matched. Try fewer or broader words.';
    },
  });
  const field = str('Public image field label');
  if (images) tools.push(
    {
      name: 'view_map',
      description: 'View a map (image or generated terrain) with a labelled grid, pins, regions, territories, paths, labels and fog. Zoom with fractional bounds from the top left.',
      schema: schema({ map, clean: { type: 'boolean', description: 'Hide pins and drawings to trace geography. Fog stays visible.' }, region: schema({
        x0: num('Left'), y0: num('Top'), x1: num('Right'), y1: num('Bottom'),
      }, ['x0', 'y0', 'x1', 'y1']) }, ['map']),
      async run(input, signal) {
        const { id, name } = visibleMap(input);
        const bounds = arg(input, 'region', 'object', true);
        let region;
        if (bounds) {
          const value = (key: string) => arg<number>(bounds, key, 'number');
          const x0 = value('x0'), y0 = value('y0'), x1 = value('x1'), y1 = value('y1');
          if (x0 < 0 || y0 < 0 || x1 > 1 || y1 > 1 || Math.min(x1 - x0, y1 - y0) < 0.05 - Number.EPSILON)
            throw new Error('Region must be within 0 to 1 and at least 0.05 wide and tall.');
          region = { x0, y0, x1, y1 };
        }
        const { doc, features } = await mapLayers(id);
        const base = doc.getMap('map').get('base');
        const terrain = terrainOf(doc);
        if (C.isCityBase(base)) throw new Error('Use read_city for this generated city map or inspect_map for a point.');
        if (!terrain && (!C.isMapBase(base) || base.kind !== 'image')) throw new Error('This map has no image or terrain. Use read_map for its pins.');
        const clean = arg<boolean>(input, 'clean', 'boolean', true);
        const pins = clean ? [] : C.mapPins(doc).flatMap(([, { entityId, coordinates: [x, y] }]) => {
          const e = view!.entries.find(e=>e.id===entityId);
          return e ? [{ x, y, ...(a.visible(e) && { name: e.name }) }] : [];
        });
        const shapes = features.flatMap(([, f]) => f.type === 'Claim' || f.type === 'Point' || (clean && f.type !== 'Fog') ? [] : [{
          ...(f.type === 'Polygon' && f.territory && { territory: true as const }),
          type: f.type, color: f.type === 'Fog' ? '#808080' : f.color,
          points: f.type === 'Label' ? [f.coordinates] : f.coordinates, ...(f.type === 'Label' && { text: f.text }),
        }]);
        const source = terrain ? { terrain } : { hash: (base as { hash: string }).hash };
        const { image, width, height } = await images.render({ kind: 'map', ...source, pins, shapes, opaqueFog: !view!.gm, ...(region && { region }) }, signal);
        const text = `${name}, ${width}×${height} px sent; grid lines every 0.1 (labelled) and 0.05 of the full map; red dots are pins; solid outlines are regions, dashed outlines are territories, lines are paths, grey areas are fog`;
        return { text: text + (region ? `; region ${json(region)}` : ''), images: [image] };
      },
    },
    {
      name: 'view_image',
      description: 'View an entity image. Defaults to the first public image field with a value.',
      schema: schema({ entity: str('Entity id'), field, index: num('Gallery index, starting at 0') }, ['entity']),
      async run(input, signal) {
        const entry = visibleEntry(entityId(input));
        const label = arg<string>(input, 'field', 'string', true);
        const i = arg<number>(input, 'index', 'number', true) ?? 0;
        const fields = [...C.fieldKeys(C.getType(index, entry.typeId)).pub].filter(([key, f]) =>
          f.kind === 'image' && (!label || key === label));
        if (!fields.length) throw new Error('No such public image field. Use list_types.');
        const values = C.getFieldValues(await view!.doc(entry.id,true));
        for (const [key, f] of fields) {
          const raw = values[f.id];
          const value = C.isTimeline(raw) ? raw.timeline[imageEntry(index, raw.timeline)]?.value : raw;
          const hashes = f.options.many && Array.isArray(value) ? value : [value];
          const gallery = hashes.filter((v): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v));
          if (!gallery.length) continue;
          const hash = gallery[i];
          if (!hash) throw new Error(`${key} has ${gallery.length} image(s). Use an index from 0 to ${gallery.length - 1}.`);
          const { image, width, height } = await images.render({ kind: 'image', hash }, signal);
          return { text: `${entry.name}, ${key}, ${width}×${height} px sent`, images: [image] };
        }
        throw new Error('No image in the selected field(s).');
      },
    },
  );
  if (images && a.assets) tools.push({
    name: 'view_assets',
    description: 'Look at up to 9 asset-bank images side by side, numbered in the order given, before choosing one.',
    schema: schema({ ids: { type: 'array', items: str('Asset id from find_assets') } }, ['ids']),
    async run(input, signal) {
      const ids = arg<string[]>(input, 'ids', 'array');
      if (!ids.length || ids.length > 9) throw new Error('Give 1 to 9 asset ids.');
      const assets = await Promise.all(ids.map(bankAsset));
      const { image } = await images.render({ kind: 'sheet', items: assets.map((x, i) => ({ url: x.thumb, label: `${i + 1}. ${x.title}`.slice(0, 40) })) }, signal);
      return { text: assets.map((x, i) => `${i + 1}. ${x.id}`).join('\n'), images: [image] };
    },
  });
  if (!a.propose || !C.manager(audience)) return tools;
  // Trashed names can be spoilers, and only editors can restore.
  tools.push(
    {
      name: 'list_trash',
      description: 'List trashed entities with their ids, names, types and deletion dates.',
      schema: schema({}),
      async run() {
        return json((await world.listTrash()).map(t => ({ id: t.id, name: t.name, type: typeName(t.typeId), deletedAt: t.deletedAt })));
      },
    },
  );
  tools.push(
    {
      name: 'propose_image',
      description: 'Propose setting an image field or appending to a gallery, using a user attachment or an asset-bank image (asset id from find_assets).',
      schema: schema({ entity, field, attachment: num('Image number in this conversation, oldest first, starting at 1'), asset: str('Asset id from find_assets'), note },
        ['entity', 'field']),
      async run(input) {
        const n = arg<number>(input, 'attachment', 'number', true);
        const id = arg<string>(input, 'asset', 'string', true);
        if ((n === undefined) === (id === undefined)) throw new Error('Give either attachment or asset.');
        let hash: string, source = '';
        if (id !== undefined) {
          if (!a.assets) throw new Error('Asset-bank images cannot be downloaded here.');
          const asset = await bankAsset(id);
          hash = await importAsset(world, a.assets, asset);
          source = 'Image: ' + credit(asset);
        } else {
          const attachments = a.attachments?.() ?? [];
          if (!attachments.length) throw new Error('No images attached in this conversation.');
          const attachment = attachments[n! - 1];
          if (!attachment) throw new Error(`Choose an attachment from 1 to ${attachments.length}.`);
          hash = attachment.hash;
        }
        const why = arg<string>(input, 'note', 'string', true);
        const noted = source ? { ...(input as object), note: [why, source].filter(Boolean).join(' ').slice(0, 2000) } : input;
        return propose(noted, [input], (_, copy) => {
          const id = entityId(input);
          const { typeId } = target(copy, id);
          const label = arg<string>(input, 'field', 'string');
          const f = C.fieldKeys(C.getType(copy.index, typeId)).pub.get(label);
          if (f?.kind !== 'image') throw new Error('No such public image field');
          if (!C.getType(index, typeId)?.fields.some(existing => existing.id === f.id))
            throw new Error('Apply the proposed field before adding an image.');
          return { kind: 'image', entityId: id, field: f.id, hash };
        });
      },
    },
    {
      name: 'propose_edit',
      description: 'Propose a change to one entity. Send the COMPLETE revised file in the read_entity format (read it first). Only your differences are proposed; the GM accepts or rejects. You cannot change the world directly.',
      schema: schema({ entityId: entity, markdown: str('The complete revised file'), note: str('One line for the GM: what and why') }, ['entityId', 'markdown']),
      async run(input) {
        const entityId = arg<string>(input, 'entityId', 'string');
        return propose(input, [input], async (_, copy) => {
          target(copy, entityId);
          const base = entityId.startsWith('ref:') ? await copy.markdown(entityId) : await markdown(entityId);
          return { kind: 'edit', entityId, base, proposed: arg<string>(input, 'markdown', 'string') };
        });
      },
    },
    {
      name: 'propose_entity',
      description: 'Propose a new entity for GM review. Returns a ref:eN for later calls. Send a Markdown file with a name: line, field labels as keys, and page text after the frontmatter. Call list_types first for the field labels.',
      schema: schema({ type: str('Type id or name'), markdown: str('The new file'), note: str('One line for the GM') }, ['type', 'markdown']),
      async run(input) {
        return propose(input, [input], () => ({ kind: 'entity', typeId: findType(arg<string>(input, 'type', 'string')).id, proposed: arg<string>(input, 'markdown', 'string') }));
      },
    },
    {
      name: 'propose_type',
      description: 'Propose a new entity type for GM review. Field kinds: text, number, date, boolean, select (options.choices), link, image, list.',
      schema: schema({
        name: str('Type name'), icon: str('Icon name, default book'), color: str('Hex colour like #6b7a3a'),
        fields: fieldDefs, note,
      }, ['name', 'fields']),
      async run(input) {
        const def: C.NewTypeDef = {
          name: arg<string>(input, 'name', 'string'),
          icon: arg<string>(input, 'icon', 'string', true) ?? 'book',
          color: arg<string>(input, 'color', 'string', true) ?? '#6b6b6b',
          fields: arg<C.NewFieldDef[]>(input, 'fields', 'array'),
        };
        return propose(input, [input], () => ({ kind: 'type', def }));
      },
    },
    batch('fields', 'field updates by label, including dated values and exists. Use null to clear', { entity, set: { type: 'object' } },
      item => ({ kind: 'fields', entityId: entityId(item), set: arg(item, 'set', 'object') })),
    batch('page', 'appending to or replacing page text', { entity, mode: { type: 'string', enum: ['append', 'replace'] }, markdown: str('Page text') },
      item => {
        const mode = arg<string>(item, 'mode', 'string');
        if (mode !== 'append' && mode !== 'replace') throw new Error('mode must be append or replace');
        return { kind: 'page', entityId: entityId(item), mode, markdown: arg(item, 'markdown', 'string') };
      }),
    batch('rename', 'new entity names', { entity, name: str('New name') },
      item => ({ kind: 'rename', entityId: entityId(item), name: arg(item, 'name', 'string') })),
    batch('trash', 'moving entities to the trash', { entity }, item => ({ kind: 'trash', entityId: entityId(item) })),
    batch('restore', 'restoring entities from list_trash', { entity }, item => ({ kind: 'restore', entityId: entityId(item) })),
    batch('type_change', 'adding fields, removing fields by label or replacing select choices', {
      type: str('Type name or id'), add: fieldDefs, remove: { type: 'array', items: str('Field label') },
      choices: { type: 'array', items: schema({ field: str('Field label'), choices: { type: 'array', items: str('Choice') } }, ['field', 'choices']) },
    }, (item, copy) => {
      const typeId = findType(arg(item, 'type', 'string')).id;
      const fields = C.fieldKeys(C.getType(copy.index, typeId)).pub;
      const fieldId = (label: string) => {
        const field = fields.get(label);
        if (!field) throw new Error(`${label}: no such field`);
        if (!C.getType(index, typeId)?.fields.some(f => f.id === field.id))
          throw new Error(`${label}: this field is still proposed. Include its options in the original add.`);
        return field.id;
      };
      const add = arg<C.NewFieldDef[]>(item, 'add', 'array', true);
      const remove = arg<string[]>(item, 'remove', 'array', true);
      const choices = arg<unknown[]>(item, 'choices', 'array', true);
      return {
        kind: 'type_change', typeId, ...(add && { add }), ...(remove && { remove: remove.map(fieldId) }),
        ...(choices && { choices: choices.map(c => ({ fieldId: fieldId(arg(c, 'field', 'string')), choices: arg<string[]>(c, 'choices', 'array') })) }),
      };
    }),
    {
      name: 'propose_pins',
      description: 'Propose map pins for GM review. Read the map first. Coordinates are fractions from the top left.',
      schema: schema({
        map, add: { type: 'array', items: schema({ entity, ...xy }, ['entity', 'x', 'y']) },
        move: { type: 'array', items: schema({ pin, ...xy }, ['pin', 'x', 'y']) },
        remove: { type: 'array', items: pin }, note,
      }, ['map']),
      async run(input) {
        return propose(input, [input], async (_, copy) => {
          const mapId = visibleMap(input).id;
          const problems: string[] = [];
          // Keep the original item numbers when malformed rows are omitted from draft validation.
          const rows: Record<'add' | 'move' | 'remove', number[]> = { add: [], move: [], remove: [] };
          function list<T>(key: keyof typeof rows, parse: (item: unknown) => T) {
            const items = arg<unknown[]>(input, key, 'array', true) ?? [];
            if (items.length > 200) throw new Error(`${key} allows at most 200 entries`);
            return items.flatMap((item, i): T[] => {
              try {
                const parsed = parse(item);
                rows[key].push(i + 1);
                return [parsed];
              } catch (e) {
                problems.push(`${key} ${i + 1}: ${e instanceof Error ? e.message : String(e)}`);
                return [];
              }
            });
          }
          function position(item: unknown) {
            const x = arg<number>(item, 'x', 'number');
            const y = arg<number>(item, 'y', 'number');
            if (x < 0 || x > 1 || y < 0 || y > 1) throw new Error('Coordinates must be between 0 and 1');
            return { x, y };
          }
          const add = list('add', item => {
            const entity = entityId(item);
            target(copy, entity);
            return { pin: C.newId(), entity, ...position(item) };
          });
          const move = list('move', item => ({ pin: arg<string>(item, 'pin', 'string'), ...position(item) }));
          const remove = list('remove', pin => arg<string>({ pin }, 'pin', 'string'));
          const op = { kind: 'pins' as const, mapId, ...(add.length && { add }), ...(move.length && { move }), ...(remove.length && { remove }) };
          if (problems.length) {
            const preview = await copy.preview({ ...op, id: 'check' }, rows);
            throw new Error([...problems, ...preview.problems].join('; '));
          }
          return op;
        });
      },
    },

    {
      name: 'propose_map',
      description: 'Propose map layers for GM review: regions (geographic areas linked to places), territories (claims or turf linked to the holder on any map), paths (roads, rivers, routes; optional entity and travel speed in map units per day), labels, fog (hides an area from players), claims (terrain maps only: cells around a point that a faction or person holds, or grow/shrink an existing claim), removing features by key from read_map, the map scale and the terrain climate. Points are [x, y] fractions from the top left. secret: true keeps a region, territory, path, label or claim GM-only.',
      schema: schema({
        map,
        regions: areas, territories: areas,
        paths: { type: 'array', items: schema({ points: { type: 'array', items: { type: 'array', items: { type: 'number' } } }, entity, speed: num('Map units per day'), color: str('Hex colour'), secret: { type: 'boolean' } }, ['points']) },
        labels: { type: 'array', items: schema({ text: str('Label text'), ...xy, color: str('Hex colour'), secret: { type: 'boolean' } }, ['text', 'x', 'y']) },
        fog: { type: 'array', items: schema({ points: { type: 'array', items: { type: 'array', items: { type: 'number' } } } }, ['points']) },
        claims: { type: 'array', items: schema({
          entity: str('Entity for a new claim'), claim: str('Existing claim key to change instead'), ...xy,
          radius: num('Fraction of map width, 0.005 to 0.25'), unclaim: { type: 'boolean', description: 'Remove these cells from the claim' },
          color: str('Hex colour'), secret: { type: 'boolean' },
        }, ['x', 'y', 'radius']) },
        remove: { type: 'array', items: str('Feature key from read_map') },
        scale: schema({ pixels: num('Map pixels per unit'), unit: str('Unit name, e.g. mile'), grid: { type: 'string', enum: ['none', 'square', 'hex'] }, size: num('Grid cell size in units') }, ['pixels', 'unit']),
        climate: schema({ temperature: num('-40 to 40'), humidity: num('-100 to 100') }, ['temperature', 'humidity']),
        note,
      }, ['map']),
      async run(input) {
        return propose(input, [input], async (_, copy) => {
          const { id: mapId } = visibleMap(input);
          const doc = await world.entity(mapId);
          const gmMap = (await world.named('entity/' + mapId + '/gm')).getMap('map');
          const data = doc.getMap('map');
          const problems: string[] = [];
          const set: NonNullable<Extract<Op, { kind: 'map' }>['set']> = [];
          const rows = (key: string) => arg<unknown[]>(input, key, 'array', true) ?? [];
          const points = (item: unknown) => arg<number[][]>(item, 'points', 'array').map(p => {
            if (!Array.isArray(p) || p.length !== 2 || p.some(n => typeof n !== 'number' || n < 0 || n > 1)) throw new Error('points must be [x, y] pairs between 0 and 1');
            return p as C.MapPoint;
          });
          const color = (item: unknown, id?: string) => arg<string>(item, 'color', 'string', true) ?? colorFor(id ?? '');
          const secret = (item: unknown) => arg<boolean>(item, 'secret', 'boolean', true) ? { secret: true } : {};
          const linked = (item: unknown, required: boolean) => {
            const id = arg<string>(item, 'entity', 'string', !required);
            if (id) target(copy, id);
            return id;
          };
          function each(key: string, build: (item: unknown) => void) {
            for (const [i, item] of rows(key).entries()) {
              try { build(item); }
              catch (e) { problems.push(`${key} ${i + 1}: ${e instanceof Error ? e.message : String(e)}`); }
            }
          }
          const add = (value: C.MapShape | C.MapClaim, extra: { secret?: boolean } = {}, key = (value.type === 'Claim' ? 'claim:' : 'shape:') + C.newId()) => {
            if (!C.isMapFeature(key, value)) throw new Error('invalid shape: check point count, colour (#rrggbb) and text');
            set.push({ key, value, ...extra });
          };
          const terrain = terrainOf(doc);
          const snapRequested = [...rows('regions'), ...rows('territories')].some(item => arg(item, 'snap', 'string', true));
          const surface = snapRequested && terrain ? await terrainWorld(terrain, h => world.readAsset(h)) : undefined;
          for (const key of ['regions', 'territories']) each(key, item => {
            const id = linked(item, true)!;
            const coordinates = areaPoints(points(item), arg(item, 'snap', 'string', true), surface);
            add({ type: 'Polygon', ...(key === 'territories' && { territory: true }), entityId: id, coordinates, color: color(item, id) }, secret(item));
          });
          each('paths', item => {
            const id = linked(item, false), speed = arg<number>(item, 'speed', 'number', true);
            add({ type: 'LineString', coordinates: points(item), color: color(item, id ?? '#31759a'), ...(id && { entityId: id }), ...(speed && { speed }) } as C.MapShape, secret(item));
          });
          each('labels', item => add({ type: 'Label', text: arg(item, 'text', 'string'), coordinates: [arg(item, 'x', 'number'), arg(item, 'y', 'number')], color: color(item, '#3b3324') }, secret(item)));
          each('fog', item => add({ type: 'Fog', coordinates: points(item) }));
          if (rows('claims').length) {
            const t = terrainOf(doc);
            if (!t) throw new Error('claims need a generated terrain map');
            const w = await terrainWorld(t, h => world.readAsset(h));
            each('claims', item => {
              const x = arg<number>(item, 'x', 'number'), y = arg<number>(item, 'y', 'number'), radius = arg<number>(item, 'radius', 'number');
              if (x < 0 || x > 1 || y < 0 || y > 1 || radius < 0.005 || radius > 0.25) throw new Error('x and y from 0 to 1, radius from 0.005 to 0.25');
              const cells = cellsAround(w, x, y, radius).filter(c => w.water[c] === 0);
              const key = arg<string>(item, 'claim', 'string', true);
              if (key) {
                const pending = set.find(f => f.key === key)?.value;
                const old = pending ?? gmMap.get(key) ?? data.get(key);
                if (!C.isMapClaim(old)) throw new Error('no such claim key');
                const next = new Set(old.cells);
                for (const c of cells) arg<boolean>(item, 'unclaim', 'boolean', true) ? next.delete(c) : next.add(c);
                const value = { ...old, cells: [...next].sort((p, q) => p - q) };
                if (pending) set.find(f => f.key === key)!.value = value;
                else add(value, {}, key);
              } else {
                const id = linked(item, true)!;
                if (!cells.length) throw new Error('no land there');
                add({ type: 'Claim', entityId: id, cells: cells.sort((p, q) => p - q), color: color(item, id) }, secret(item));
              }
            });
          }
          const remove = rows('remove').map(String);
          for (const key of remove) if (!/^(shape|claim):/.test(key)) problems.push(`remove ${key}: use propose_pins for pins`);
          const scale = arg<Record<string, unknown>>(input, 'scale', 'object', true);
          const settings = scale && { grid: 'none', size: 1, x: 0, y: 0, ...(C.isMapSettings(data.get('settings')) ? data.get('settings') as object : {}), ...scale };
          if (settings && !C.isMapSettings(settings)) problems.push('scale: pixels and size must be positive and unit at most 24 characters');
          const climate = arg<C.Climate>(input, 'climate', 'object', true);
          if (climate && !C.isClimate(climate)) problems.push('climate: whole numbers, temperature -40 to 40, humidity -100 to 100');
          if (problems.length) throw new Error(problems.join('; '));
          return { kind: 'map', mapId, ...(set.length && { set }), ...(remove.length && { remove }),
            ...(settings && { settings: settings as C.MapSettings }), ...(climate && { climate }) };
        });
      },
    },
    {
      name: 'propose_terrain',
      description: `Propose terrain for a map, for GM review. generate makes a new world on a map with no base yet (templates: ${C.templates.join(', ')}; peaks 25-300 % mountain height, rough 0-100, erosion 0-300 %; plane: a preset (${C.planePresets.map(p => p.plane.name).join(', ')}, whose template, sea, shape and climate apply unless given) or a plane object). A top-level plane sets or replaces the plane (a custom dimension: sea/lake names and colours, built-in biome looks, custom biomes) on an existing terrain map. edits reshape an existing terrain map in order. Each has a tool and one area: { x, y, radius } brush, { fill: [x, y] } the connected patch (same biome, lake or ocean), { polygon: [[x, y], ...] }, or { region: key } of a region or territory from read_map. Tools: Raise/Lower (250 m), Land/Water, Height (value metres), Temperature (value degrees C added), Rainfall (value % change), Biome (biome name, built-in or a custom one from the plane), Clear biome, River (points: source to mouth, joined along cells), No river, Landmark (x, y and landmark name, text, icon), Remove landmark. Coordinates are fractions from the top left.`,
      schema: schema({
        map,
        generate: schema({ template: str('Template'), seed: num('Seed, random if left out'), sea: num('Sea percent 1 to 99, default 50'),
          cells: num('10000, 20000 or 40000; default 20000'), north: num('Latitude at the top, default 60'), south: num('Latitude at the bottom, default 10'),
          peaks: num('Mountain height percent 25 to 300, default 100'), rough: num('Ruggedness 0 to 100, default 0'), erosion: num('Erosion percent 0 to 300, default 100'),
          plane: planeArg }),
        plane: planeArg,
        climate: schema({ temperature: num('-40 to 40'), humidity: num('-100 to 100') }, ['temperature', 'humidity']),
        edits: { type: 'array', items: schema({ tool: { type: 'string', enum: [...C.edits] },
          x: num('Brush centre or landmark position'), y: num('Brush centre or landmark position'), radius: num('Brush radius as a fraction of map width, 0.005 to 0.25'),
          fill: { type: 'array', items: { type: 'number' }, description: '[x, y] inside the patch to fill' },
          polygon: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: 'Outline [[x, y], ...]' },
          region: str('Region or territory key from read_map'),
          points: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: 'River only: [[x, y], ...] from source to mouth' },
          value: num('Height metres -11000 to 9000; Temperature degrees -60 to 60; Rainfall percent -100 to 900'),
          biome: str(`Biome name: ${C.biomes.map(b => b.name).join(', ')}, or a custom biome of the plane`),
          landmark: schema({ name: str('Name'), text: str('Description'), icon: { type: 'string', enum: [...C.sprites] } }, ['name', 'icon']) }, ['tool']) },
        note,
      }, ['map']),
      async run(input) {
        return propose(input, [input], async () => {
          const { id: mapId } = visibleMap(input);
          const doc = await world.entity(mapId);
          const g = arg<Record<string, unknown>>(input, 'generate', 'object', true);
          const { plane: inner, peaks, rough, erosion, ...rest } = g ?? {};
          const planeIn = (input as { plane?: unknown }).plane ?? inner;
          const set = planeIn === undefined ? undefined : resolvePlane(planeIn);
          const hint = g && set?.preset;
          const given = Object.fromEntries(Object.entries({ peaks, rough, erosion }).filter(([, v]) => v !== undefined));
          const shape = hint?.shape || Object.keys(given).length ? { ...C.defaultShape, ...hint?.shape, ...given } : undefined;
          const generate = g && { version: 2 as const, seed: Math.floor(Math.random() * 2147483647), sea: 50, cells: 20000, north: 60, south: 10,
            ...(hint?.template && { template: hint.template }), ...(hint?.sea !== undefined && { sea: hint.sea }), ...rest, ...(shape && { shape }) } as C.TerrainParams;
          if (generate && !C.isTerrain({ ...generate, kind: 'terrain', hash: '0'.repeat(64) }))
            throw new Error(`generate: template one of ${C.templates.join(', ')}; whole numbers, sea 1-99, cells 10000/20000/40000, south at least 10 below north, peaks 25-300, rough 0-100, erosion 0-300`);
          const climate = arg<C.Climate>(input, 'climate', 'object', true) ?? (generate ? hint?.climate : undefined);
          if (climate && !C.isClimate(climate)) throw new Error('climate: whole numbers, temperature -40 to 40, humidity -100 to 100');
          const items = arg<unknown[]>(input, 'edits', 'array', true) ?? [];
          if (items.length > 256) throw new Error('edits: at most 256 per proposal');
          const t = terrainOf(doc);
          if (set && !generate && !t) throw new Error('plane needs a generated terrain map; generate one first and wait for the GM to accept it');
          const edits: C.Edit[] = [];
          if (items.length) {
            if (!t) throw new Error('edits need a generated terrain map; generate one first and wait for the GM to accept it');
            const w = await terrainWorld(t, h => world.readAsset(h));
            const table = set ? biomeTable(set.plane) : w.table;
            const layers = items.some(i => (i as { region?: unknown })?.region !== undefined) ? await mapLayers(mapId) : undefined;
            const region = (key: string) => { const f = layers?.features.find(([k]) => k === key)?.[1]; return f?.type === 'Polygon' ? f.coordinates : undefined; };
            const problems: string[] = [];
            for (const [i, item] of items.entries()) {
              try {
                const tool = arg<C.Edit['tool']>(item, 'tool', 'string');
                if (!C.edits.includes(tool)) throw new Error('unknown tool');
                const o = item as Record<string, unknown>;
                const frac = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 1;
                if (tool === 'Landmark' && !(frac(o.x) && frac(o.y))) throw new Error('Landmark needs x and y from 0 to 1');
                const cells = tool === 'River' ? riverPath(w, o.points) : tool === 'Landmark' ? [cellAt(w, o.x as number, o.y as number)] : areaCells(w, item, region);
                const extra: Partial<C.Edit> = {};
                if (tool === 'Biome') {
                  const name = arg<string>(item, 'biome', 'string').trim().toLowerCase();
                  const k = table.findIndex(b => b.name.toLowerCase() === name);
                  const id = k >= 0 ? k : C.biomes.findIndex(b => b.name.toLowerCase() === name);
                  if (id === -1) throw new Error(`unknown biome; use ${table.map(b => b.name).join(', ')}`);
                  extra.biome = id;
                }
                if (tool === 'Height' || tool === 'Temperature' || tool === 'Rainfall') extra.value = Math.round(arg<number>(item, 'value', 'number'));
                if (tool === 'Landmark') {
                  const l = arg<Record<string, unknown>>(item, 'landmark', 'object');
                  extra.landmark = { name: arg<string>(l, 'name', 'string'), text: typeof l.text === 'string' ? l.text : '', icon: arg<string>(l, 'icon', 'string') };
                }
                for (let k = 0; k < cells.length; k += 4096) {
                  const edit = { tool, cells: cells.slice(k, k + 4096), ...extra };
                  if (!C.isEdit(edit)) throw new Error('invalid edit: check value range, landmark name (80 chars), text (400) and icon');
                  edits.push(edit);
                }
              } catch (e) { problems.push(`edits ${i + 1}: ${e instanceof Error ? e.message : String(e)}`); }
            }
            if (problems.length) throw new Error(problems.join('; '));
          }
          if (!generate && !edits.length && !set) throw new Error('Give generate, plane or edits');
          return { kind: 'map', mapId, ...(generate && { generate }), ...(set && { plane: set.plane }), ...(climate && { climate }), ...(edits.length && { edits }) };
        });
      },
    },
    {
      name: 'propose_city',
      description: `Propose a generated city for GM review. Create on an image or terrain world map, or update a city map. The UI creates notable building entities when the GM first opens the city. Basic params: population (20–500000), era (${C.eras.join(', ')}), wealth (1–10), economy (0–10 per activity: ${C.economies.join(', ')}), defense (0–10), layout (${C.layouts.join(', ')}), style (${C.styles.join(', ')}), notables (0–100). Overrides take resolved plan keys from read_city; use catalog keys for counts and null to remove an override or individual count. Wall and port overrides take the complete object. Edits use { op, ... }: building (at, kind?, material?, storeys?, name?), add (polygon, kind, material?, storeys?), remove (polygon), ward (at, kind), road (points, width in metres), wall (points or "none"), tower / gate / remove feature (at). Use catalog keys or era-specific building names. All positions are fractions from the top left.`,
      schema: schema({ map, params: { type: 'object' }, overrides: { type: 'object' }, site: { type: 'object' },
        create: schema({ world_map: map, ...xy, name: str('Settlement name'), params: { type: 'object' },
          overrides: { type: 'object' }, site: { type: 'object' } }, ['world_map', 'x', 'y', 'name']),
        regenerate: schema({ seed: num('Integer seed, 0 to 2147483647. Omit for a new random seed.') }),
        edits: { type: 'array', maxItems: 256, items: { type: 'object' } }, note }),
      async run(input) {
        const create = arg(input, 'create', 'object', true);
        const randomSeed = () => Math.floor(Math.random() * 2147483648);
        if (create) {
          if (['map', 'params', 'overrides', 'site', 'regenerate', 'edits'].some(key => Object.hasOwn(input as object, key)))
            throw new Error('Use create by itself and put params, overrides and site inside it.');
          const worldMap = arg<string>(create, 'world_map', 'string');
          visibleMap({ map: worldMap });
          const x = arg<number>(create, 'x', 'number'), y = arg<number>(create, 'y', 'number');
          if (Math.min(x, y) < 0 || Math.max(x, y) > 1) throw new Error('Coordinates must be between 0 and 1');
          const name = arg<string>(create, 'name', 'string').trim();
          if (name.length > 1000) throw new Error('City name is too long');
          const doc = await view!.doc(worldMap, true);
          const base = doc.getMap('map').get('base'), terrain = terrainOf(doc);
          if (!terrain && (!C.isMapBase(base) || base.kind !== 'image'))
            throw new Error('City creation needs an image or generated terrain world map');
          const found = terrain ? C.siteAt(await terrainWorld(terrain, h => world.readAsset(h)), x * W, y * H) : C.defaultSite();
          // shortcut: untiled images count as square for road bearings; read the image size if skewed bearings matter.
          const [width, height] = terrain ? [W, H] : C.isMapBase(base) && base.kind === 'image' && base.tiles ? [base.tiles.width, base.tiles.height] : [1, 1];
          const paths = (await mapLayers(worldMap)).features.flatMap(([, f]) => f.type === 'LineString' ? [f] : []);
          const roads = C.roadsAt(paths, x, y, width, height, width * .015);
          const site = mergeCitySite(create, roads?.length ? { ...found, roads } : found);
          const city = mergeCityParams(create, C.defaultParams(), site);
          const location = C.listTypes(index).find(t => t.name.toLowerCase() === 'location');
          const fields = C.fieldKeys(location).pub;
          const n = state.current?.ops.filter(op => op.kind === 'entity').length ?? 0;
          const locationRef = `ref:e${n + 1}`, mapId = `ref:e${n + (location ? 2 : 1)}`;
          const nameLine = `name: ${json(name)}\n`;
          const ops: Input[] = [];
          if (location) {
            const population = fields.get('Population')?.kind === 'number' ? `Population: ${city.population}\n` : '';
            ops.push({ kind: 'entity', typeId: location.id, proposed: `---\n${nameLine}${population}---\n` });
          }
          ops.push({ kind: 'entity', typeId: C.MAP_TYPE, proposed: `---\n${nameLine}---\n` });
          const maps = fields.get('Maps');
          if (maps?.kind === 'link') ops.push({ kind: 'fields', entityId: locationRef, set: { Maps: [`[[${mapId}]]`] } });
          ops.push({ kind: 'map', mapId, cityBase: { kind: 'city', version: 1, seed: randomSeed() }, city, site,
            settings: { pixels: 1, unit: 'm', grid: 'none', size: 1, x: 0, y: 0 } });
          ops.push({ kind: 'pins', mapId: worldMap, add: [{ pin: C.newId(), entity: mapId, x, y }] });
          return propose(input, ops, item => item as Input);
        }
        return propose(input, [input], async (_, copy) => {
          const mapId = arg<string>(input, 'map', 'string');
          const entry = target(copy, mapId);
          if (entry.typeId !== C.MAP_TYPE) throw new Error('Expected a map id from list_maps');
          const current = cityOf(await copy.entity(entry.id));
          if (!current) throw new Error('City changes need a generated city map');
          const site = arg(input, 'site', 'object', true) ? mergeCitySite(input, current.site) : undefined;
          const city = arg(input, 'params', 'object', true) || arg(input, 'overrides', 'object', true)
            ? mergeCityParams(input, current.params, site ?? current.site) : undefined;
          const regenerate = arg<Record<string, unknown>>(input, 'regenerate', 'object', true);
          const edits = arg<unknown[]>(input, 'edits', 'array', true);
          if (!city && !site && !regenerate && !edits?.length) throw new Error('Supply params, overrides, site, regenerate or edits');
          let base = current.base;
          if (regenerate) {
            if (Object.keys(regenerate).some(key => key !== 'seed')) throw new Error('regenerate accepts only seed');
            const random = randomSeed();
            const seed = arg<number>(regenerate, 'seed', 'number', !Object.hasOwn(regenerate, 'seed'))
              ?? (random === base.seed ? (random + 1) % 2147483648 : random);
            base = { ...base, seed };
            if (!C.isCityBase(base)) throw new Error('regenerate.seed must be an integer from 0 to 2147483647');
          }
          const params = city ?? current.params;
          if (edits && edits.length > 256) throw new Error('At most 256 city edits per proposal');
          return { kind: 'map', mapId, ...(city && { city }), ...(site && { site }),
            ...(regenerate && { cityBase: base, cityRegenerate: true as const }), ...(edits?.length && {
              cityEdits: cityEdits(edits, cityWorld({ ...current, base, params, site: site ?? current.site }), params.era),
            }) };
        });
      },
    },
  );
  return tools;
}
