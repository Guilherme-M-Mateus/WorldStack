// packages/ai/src/world-tools.ts
import * as C from '@worldstack/core';
import { tableView, type TableView, type WorldStore } from '@worldstack/storage';
import { arg, num, schema, str } from './args.js';
import { imageSize } from './image-size.js';
import { draft } from './changes/engine.js';
import { isOp } from './changes/ops.js';
import type { ChangeSet, changeSetWriter } from './changes/sets.js';
import { imageEntry } from './changes/image.js';
import type { ImagePort, Tool } from './types.js';

export interface WorldAccess {
  world: WorldStore;
  audience?: C.Audience;
  day?: number;
  images?: ImagePort;
  attachments?: () => { hash: string; name: string }[];
  /** Same filter as the navigator: hides entries outside the viewing date for restricted users. */
  visible(entry: C.IndexEntry): boolean;
  /** Present only when the user can edit the world. */
  propose?: { author: string; writer: ReturnType<typeof changeSetWriter> };
}

type Input = Parameters<ReturnType<typeof changeSetWriter>['add']>[0][number];
const entity = str('Entity id or ref:eN from propose_entity');
const note = str('One line for the GM');
const fieldDefs = { type: 'array', items: schema({ label: str('Field label'), kind: str('Field kind'), options: { type: 'object' } }, ['label', 'kind']) };
const json = (v: unknown) => JSON.stringify(v);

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
      description: 'Read image dimensions in pixels and visible pins with fractional coordinates from the top left.',
      schema: schema({ map }, ['map']),
      async run(input) {
        const { id, name } = visibleMap(input);
        const { hash, pins, terrain } = await mapData(id);
        let size = terrain;
        if (hash) {
          try { size = imageSize(await world.readAsset(hash)); }
          catch { /* The image may not have synced yet. */ }
        }
        return json({ id, name, width: size?.width ?? null, height: size?.height ?? null, pins });
      },
    },
  ];
  const field = str('Public image field label');
  if (images) tools.push(
    {
      name: 'view_map',
      description: 'View a map with a labelled grid and pins. Zoom with fractional bounds from the top left.',
      schema: schema({ map, region: schema({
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
        const { hash, pins } = await view!.doc(id,true).then(doc => {
          const base = doc.getMap('map').get('base');
          if (!C.isMapBase(base) || base.kind !== 'image') throw new Error('This map has no image. Use read_map for its pins.');
          const pins = C.mapPins(doc).flatMap(([, { entityId, coordinates: [x, y] }]) => {
            const e = view!.entries.find(e=>e.id===entityId);
            return e ? [{ x, y, ...(a.visible(e) && { name: e.name }) }] : [];
          });
          return { hash: base.hash, pins };
        });
        const { image, width, height } = await images.render({ kind: 'map', hash, pins, ...(region && { region }) }, signal);
        const text = `${name}, ${width}×${height} px sent; grid lines every 0.1 (labelled) and 0.05 of the full map; red dots are pins`;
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
      description: 'Propose setting an image field or appending to a gallery using a user attachment.',
      schema: schema({ entity, field, attachment: num('Image number in this conversation, oldest first, starting at 1'), note },
        ['entity', 'field', 'attachment']),
      async run(input) {
        const attachments = a.attachments?.() ?? [];
        if (!attachments.length) throw new Error('No images attached in this conversation.');
        const n = arg<number>(input, 'attachment', 'number');
        const attachment = attachments[n - 1];
        if (!attachment) throw new Error(`Choose an attachment from 1 to ${attachments.length}.`);
        return propose(input, [input], (_, copy) => {
          const id = entityId(input);
          const { typeId } = target(copy, id);
          const label = arg<string>(input, 'field', 'string');
          const f = C.fieldKeys(C.getType(copy.index, typeId)).pub.get(label);
          if (f?.kind !== 'image') throw new Error('No such public image field');
          if (!C.getType(index, typeId)?.fields.some(existing => existing.id === f.id))
            throw new Error('Apply the proposed field before adding an image.');
          return { kind: 'image', entityId: id, field: f.id, hash: attachment.hash };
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
  );
  return tools;
}
