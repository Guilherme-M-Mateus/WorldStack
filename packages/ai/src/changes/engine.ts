import * as Y from 'yjs';
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';
import { imageEntry } from './image.js';
import { biomeTable, generateHeights, packHeights } from '@worldstack/core/geo';
import { lineDiff } from '../diff.js';
import type { Op, OpPreview } from './ops.js';

function clone(doc: Y.Doc) {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
type Store = Pick<WorldStore, 'index' | 'createTableEntity' | 'named' | 'entity' | 'trashEntity' | 'restoreEntity' | 'listTrash'>
  & Partial<Pick<WorldStore, 'readAsset' | 'putAsset'>>;

function resolve(id: string, refs: Map<string, string>) {
  if (!id.startsWith('ref:')) return id;
  const target = refs.get(id.slice(4));
  if (!target) throw new Error(`Unknown reference ${id}`);
  return target;
}

async function lookupIndex(store:Store) {
  const index = clone(store.index);
  for (const e of C.listEntries(await store.named('gm-index'))) if (!C.getEntry(index,e.id)) C.putEntry(index,e);
  return index;
}

function changeType(index: Y.Doc, op: Extract<Op, { kind: 'type_change' }>) {
  for (const id of op.remove ?? []) C.removeField(index, op.typeId, id);
  for (const { fieldId, choices } of op.choices ?? []) {
    const field = C.getType(index, op.typeId)?.fields.find(f => f.id === fieldId);
    if (!field) throw new Error(`Unknown field: ${fieldId}`);
    C.setFieldOptions(index, op.typeId, fieldId, { ...field.options, choices });
  }
  for (const field of op.add ?? []) C.addField(index, op.typeId, field);
}

function imageField(index: Y.Doc, typeId: string, fieldId: string) {
  const field = C.getType(index, typeId)?.fields.find(f => f.id === fieldId);
  if (!field || field.gmOnly || field.kind !== 'image') throw new Error('No such public image field');
  return field;
}

type PinRows = Partial<Record<'add' | 'move' | 'remove', number[]>>;

async function changePins(store: Store, op: Extract<Op, { kind: 'pins' }>, refs: Map<string, string>,
  rows?: PinRows): Promise<OpPreview> {
  const index = await lookupIndex(store);
  const { mapId } = op;
  const entry = C.getEntry(index, mapId);
  if (entry?.typeId !== C.MAP_TYPE) throw new Error('Unknown map');
  const doc = await store.entity(mapId);
  const map = doc.getMap('map');
  const base = map.get('base');
  const existing = new Map(C.mapPins(doc).map(([key, p]) => [key.slice(4), p]));
  const changes = new Map<string, C.MapPin | null>();
  const problems: string[] = [];
  function check<T>(label: keyof PinRows, items: T[] = [], validate: (item: T) => void) {
    for (const [i, item] of items.entries()) {
      try { validate(item); }
      catch (e) { problems.push(`${label} ${rows?.[label]?.[i] ?? i + 1}: ${message(e)}`); }
    }
  }
  function current(pin: string) {
    const p = existing.get(pin);
    if (!p) throw new Error(`Unknown pin ${pin}`);
    if (changes.has(pin)) throw new Error(`Repeated pin ${pin}`);
    return p;
  }
  check('remove', op.remove, pin => {
    current(pin);
    changes.set(pin, null);
  });
  // An entity may have several pins only when their ranges don't overlap; a timeless pin overlaps everything.
  const pinned = new Set<string>();
  const timeless = new Set<string>();
  for (const [pin, p] of existing) {
    if (changes.has(pin)) continue;
    const open = p.from === undefined && p.to === undefined;
    if (timeless.has(p.entityId) || (open && pinned.has(p.entityId))) problems.push('Entity pinned twice on this map');
    pinned.add(p.entityId);
    if (open) timeless.add(p.entityId);
  }
  function place(pin: string, entityId: string, x: number, y: number, range: C.Range = {}) {
    if (!C.getEntry(index, entityId)) throw new Error('Unknown entity');
    const p: C.MapPin = { type: 'Point', coordinates: [x, y], entityId, ...range };
    if (!C.isMapPin(p)) throw new Error('Invalid pin coordinates');
    changes.set(pin, p);
  }
  check('move', op.move, ({ pin, x, y }) => { const p = current(pin); place(pin, p.entityId, x, y, C.rangeOf(p)); });
  check('add', op.add, ({ pin, entity, x, y }) => {
    if (!/^[a-f0-9-]{36}$/.test(pin) || map.has('pin:' + pin) || changes.has(pin)) throw new Error('Invalid or duplicate pin id');
    const id = resolve(entity, refs);
    if (pinned.has(id)) throw new Error('Entity already pinned on this map');
    place(pin, id, x, y);
    pinned.add(id);
  });
  const title = `Pins on ${entry.name}`;
  if (problems.length) return { title, stale: true, problems, diff: [] };

  doc.transact(() => {
    for (const [pin, value] of changes) {
      if (value) map.set('pin:' + pin, value);
      else map.delete('pin:' + pin);
    }
  });
  const pins: NonNullable<OpPreview['map']>['pins'] = [];
  const diff: OpPreview['diff'] = [];
  for (const pin of new Set([...existing.keys(), ...changes.keys()])) {
    const old = existing.get(pin);
    const change = changes.get(pin);
    const { entityId, coordinates: [x, y] } = change ?? old!;
    const name = C.getEntry(index, entityId)?.name ?? entityId;
    const state = change === null ? 'remove' : !change ? 'keep' : old ? 'move' : 'add';
    pins.push({ pin, name, x, y, state, ...(state === 'move' && { from: old!.coordinates }) });
    if (state === 'add') diff.push({ op: '+', text: `pin ${name} at ${x}, ${y}` });
    if (state === 'move') diff.push({ op: ' ', text: `~ move ${name} to ${x}, ${y}` });
    if (state === 'remove') diff.push({ op: '-', text: `pin ${name}` });
  }
  return { title, stale: false, problems, diff, map: { mapId, hash: C.isMapBase(base) && base.kind === 'image' ? base.hash : null, pins } };
}

const describeFeature = (index: Y.Doc, f: C.MapShape | C.MapClaim) => {
  const name = 'entityId' in f && f.entityId ? C.getEntry(index, f.entityId)?.name ?? f.entityId : '';
  if (f.type === 'Claim') return `claim of ${name} (${f.cells.length} cells)`;
  if (f.type === 'Label') return `label "${f.text}" at ${f.coordinates.join(', ')}`;
  if (f.type === 'Fog') return `fog (${f.coordinates.length} points)`;
  return `${f.type === 'Polygon' ? (f.territory ? 'territory' : 'region') : 'path'}${name ? ' ' + name : ''} (${f.coordinates.length} points)`;
};

/** Shapes, claims, scale, climate and terrain of one map. Secret features live in the map's GM document. */
async function changeMap(store: Store, op: Extract<Op, { kind: 'map' }>, refs: Map<string, string>): Promise<OpPreview> {
  const index = await lookupIndex(store);
  const mapId = resolve(op.mapId, refs);
  const entry = C.getEntry(index, mapId);
  if (entry?.typeId !== C.MAP_TYPE) throw new Error('Unknown map');
  const title = `Change map ${entry.name}`;
  const doc = await store.entity(mapId);
  const gm = await store.named('entity/' + mapId + '/gm');
  const data = doc.getMap('map'), secret = gm.getMap('map'), log = doc.getArray<C.Edit | C.CityEdit>('strokes');
  const home = (key: string) => (secret.has(key) ? secret : data.has(key) ? data : undefined);
  const base = data.get('base');
  const terrain = C.isTerrain(base) || op.generate !== undefined;
  const problems: string[] = [];
  const diff: OpPreview['diff'] = [];
  const set: [Y.Map<unknown>, string, C.MapShape | C.MapClaim][] = [];
  for (const [i, { key, value, secret: hidden }] of (op.set ?? []).entries()) {
    try {
      if (!C.isMapFeature(key, value) || C.isMapPin(value)) throw new Error('invalid feature');
      if (value.type === 'Claim' && !terrain) throw new Error('claims need a terrain map');
      if (value.type === 'Fog' && hidden) throw new Error('fog is always public: it hides the map from players');
      const id = 'entityId' in value && value.entityId ? resolve(value.entityId, refs) : undefined;
      if (id && !C.getEntry(index, id)) throw new Error('unknown entity');
      const target = home(key) ?? (hidden ? secret : data);
      set.push([target, key, id ? { ...value, entityId: id } as typeof value : value]);
      diff.push({ op: home(key) ? ' ' : '+', text: `${home(key) ? '~ ' : ''}${hidden ? 'secret ' : ''}${describeFeature(index, value)}` });
    } catch (e) { problems.push(`set ${i + 1}: ${message(e)}`); }
  }
  for (const [i, key] of (op.remove ?? []).entries()) {
    const value = home(key)?.get(key);
    if (!value || !C.isMapFeature(key, value)) problems.push(`remove ${i + 1}: unknown feature ${key}`);
    else diff.push({ op: '-', text: C.isMapPin(value) ? 'pin' : describeFeature(index, value) });
  }
  if (op.cityBase || op.city || op.site || op.cityEdits?.length) {
    const creating = op.cityBase && !op.cityRegenerate;
    const oldCity = data.get('city'), oldSite = data.get('site');
    const city = op.city ?? oldCity, site = op.site ?? oldSite;
    if (creating && (base !== undefined || log.length || op.generate))
      problems.push('City creation needs a map with no base or strokes');
    else if (!creating && !C.isCityBase(base))
      problems.push('City changes need a generated city map');
    else if (!C.isCityParams(city) || !C.isSite(site))
      problems.push('A city needs valid parameters and site');
    else {
      const changed = (text: string) => diff.push({ op: ' ', text: '~ city ' + text });
      function changes(label: string, before: Record<string, unknown>, after: Record<string, unknown>) {
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
          const old = before[key], next = after[key];
          if (JSON.stringify(old) === JSON.stringify(next)) continue;
          const show = (v: unknown) => typeof v === 'string' ? v : JSON.stringify(v) ?? 'default';
          changed(`${label}${key} ${old === undefined ? show(next) : `${show(old)} → ${show(next)}`}`);
        }
      }
      if (creating) {
        const { tier, wall } = C.planCity(city, site);
        diff.push({ op: '+', text: `city ${entry.name} (${tier}, ${city.population.toLocaleString('en-US')} people, ${wall.kind === 'none' ? 'no wall' : `${wall.kind} wall, ${wall.gates} gates`})` });
      } else {
        if (op.cityBase && C.isCityBase(base)) changed(`seed ${base.seed} → ${op.cityBase.seed}`);
        if (op.city && C.isCityParams(oldCity)) {
          const { overrides: prior, economy: priorEconomy, ...basicBefore } = oldCity;
          const { overrides: next, economy, ...basic } = city;
          changes('', basicBefore, basic);
          changes('economy.', priorEconomy, economy);
          const { counts: priorCounts, ...priorPlan } = prior;
          const { counts, ...plan } = next;
          changes('override ', priorPlan, plan);
          changes('override counts.', priorCounts ?? {}, counts ?? {});
        }
        if (op.site) changes('site.', C.isSite(oldSite) ? oldSite : {}, site);
      }
      if (log.length + (op.cityEdits?.length ?? 0) > C.cityEditLimit) problems.push('City edit limit reached');
      for (const edit of op.cityEdits ?? []) changed(`edit ${edit.op}${'kind' in edit && edit.kind ? ' → ' + edit.kind : ''}`);
    }
  }
  if (op.generate) {
    if (base !== undefined && !C.isLegacyTerrain(base)) problems.push('generate: this map already has a base; only empty maps can be generated');
    else diff.push({ op: '+', text: `terrain: ${op.generate.template}, seed ${op.generate.seed}, sea ${op.generate.sea}%, ${op.generate.cells} cells` });
  }
  if (op.edits?.length) {
    if (!terrain) problems.push('edits: this map has no terrain');
    else if (log.length + op.edits.length > C.editLimit) problems.push('edits: terrain edit limit reached');
    else {
      const stored = data.get('plane'), table = biomeTable(op.plane ?? (C.isPlane(stored) ? stored : C.defaultPlane));
      for (const e of op.edits) diff.push({ op: ' ', text: `~ terrain ${e.tool}${e.tool === 'Biome' ? ' ' + (table[e.biome!]?.name ?? C.biomes[e.biome!]?.name ?? `custom biome ${e.biome}`) : ''}${e.value !== undefined ? ' ' + e.value : ''}${e.landmark ? ' ' + e.landmark.name : ''} on ${e.cells.length} cells` });
    }
  }
  if (op.plane) diff.push({ op: ' ', text: `~ plane ${op.plane.name} (${op.plane.custom.length} custom biomes)` });
  if (op.settings) diff.push({ op: ' ', text: `~ scale ${op.settings.pixels} px per ${op.settings.unit}, grid ${op.settings.grid}` });
  if (op.climate) diff.push({ op: ' ', text: `~ climate temperature ${op.climate.temperature}, humidity ${op.climate.humidity}` });
  if (problems.length) return { title, stale: true, problems, diff: [] };
  // Heights are computed only when applying; drafts have no asset store.
  const heights = op.generate && store.putAsset ? await store.putAsset(await packHeights(generateHeights(op.generate)), 'gz') : undefined;
  doc.transact(() => {
    for (const [target, key, value] of set) target.set(key, value);
    for (const key of op.remove ?? []) home(key)?.delete(key);
    if (op.settings) data.set('settings', op.settings);
    if (op.climate) data.set('climate', op.climate);
    if (op.plane) data.set('plane', op.plane);
    if (heights) {
      for (const key of ['checkpoint', 'climate']) if (!op.climate || key !== 'climate') data.delete(key);
      if (log.length) log.delete(0, log.length);
      data.set('base', { ...op.generate, kind: 'terrain', hash: heights });
    }
    if (op.edits?.length) log.push(op.edits);
    if (op.cityBase) data.set('base', op.cityBase);
    if (op.city) data.set('city', op.city);
    if (op.site) data.set('site', op.site);
    if (op.cityEdits?.length) log.push(op.cityEdits);
  });
  return { title, stale: false, problems, diff };
}

export async function execute(store: Store, op: Op, refs: Map<string, string>): Promise<string[]> {
  const { index: publicIndex } = store;
  if (op.kind === 'type') {
    C.addType(publicIndex, op.def);
    return [];
  }
  if (op.kind === 'type_change') {
    changeType(clone(publicIndex), op); // Validate the entire change before removing any definitions.
    changeType(publicIndex, op);
    return [];
  }
  if (op.kind === 'entity') {
    const file = C.parseEntityFile(op.proposed);
    const name = file.front.name;
    if (typeof name !== 'string' || !name.trim()) throw new Error('the file needs a name: line');
    const doc = await store.createTableEntity(op.typeId, name.trim());
    const id = C.entityMeta(doc).id;
    // Sessions are created public; everything else starts in gm-index
    const owner = C.getEntry(publicIndex, id) ? publicIndex : await store.named('gm-index');
    const problems = C.applyEntityFile(C.mirrorContext(await lookupIndex(store)), doc, undefined, file,
      {gm:await store.named('entity/'+id+'/gm'),owner});
    if (!problems.length) refs.set(op.ref, C.entityMeta(doc).id);
    return problems;
  }
  if (op.kind === 'pins') return (await changePins(store, op, refs)).problems;
  if (op.kind === 'map') return (await changeMap(store, op, refs)).problems;
  const id = resolve(op.entityId, refs);
  if (op.kind === 'restore') {
    if (!(await store.listTrash()).some(t => t.id === id)) throw new Error('the entity is not in the trash');
    await store.restoreEntity(id);
    return [];
  }
  const index = await lookupIndex(store);
  const owner = C.getEntry(publicIndex,id) ? publicIndex : await store.named('gm-index');
  const entry = C.getEntry(index, id);
  if (!entry) throw new Error('the entity no longer exists or is in the trash');
  if (op.kind === 'trash') {
    await store.trashEntity(id);
    return [];
  }
  // withEntity can return a throwaway doc. Accepted changes need a tracked doc.
  const doc = await store.entity(id);
  const ctx = C.mirrorContext(index);
  if (op.kind === 'edit') {
    const base = C.parseEntityFile(op.base);
    const theirs = C.parseEntityFile(op.proposed);
    if ('name' in theirs.front && (typeof theirs.front.name !== 'string' || !theirs.front.name.trim()))
      return ['the file needs a valid name: line'];
    const problems = C.applyEntityFile(ctx, doc, base, theirs,{owner,gm:await store.named('entity/'+id+'/gm')});
    const name = theirs.front.name;
    if (typeof name === 'string' && name.trim() && name !== base.front.name) C.renameEntity(owner, doc, name.trim());
    return problems;
  }
  if (op.kind === 'image') {
    if (!/^[a-f0-9]{64}$/.test(op.hash)) throw new Error('Invalid image hash');
    await store.readAsset?.(op.hash); // Drafts have no asset store.
    const field = imageField(index, entry.typeId, op.field);
    const current = C.getFieldValues(doc)[field.id];
    const append = (value: unknown) => field.options.many
      ? [...new Set([...(Array.isArray(value) ? value : []), op.hash])] : op.hash;
    if (C.isTimeline(current)) {
      const i = imageEntry(index, current.timeline);
      if (i < 0) throw new Error('No value at this date');
      const timeline = current.timeline.map((e, j) => i === j ? { ...e, value: append(e.value) } : e);
      C.setField(index, doc, field.id, { timeline });
    } else C.setField(index, doc, field.id, append(current));
    return [];
  }
  if (op.kind === 'fields') {
    const keys = C.fieldKeys(C.getType(index, entry.typeId)).pub;
    const problems: string[] = [];
    for (const [label, raw] of Object.entries(op.set)) {
      try {
        if (label === 'exists') {
          const range = raw === null ? null : typeof raw === 'object' && !Array.isArray(raw) ? ctx.parseBound(raw) : undefined;
          if (range === undefined) throw new Error('cannot read these dates');
          C.setExistence(owner, doc, range);
        } else {
          const field = keys.get(label);
          if (!field) throw new Error('no such field');
          const parsed = C.parseValue(field.kind === 'link' ? { ...ctx, lookup: ref => ctx.lookup(resolve(ref, refs)) } : ctx, field, raw);
          if (!parsed.ok) throw new Error(parsed.error);
          C.setField(index, doc, field.id, parsed.value);
        }
      } catch (e) {
        problems.push(`${label}: ${message(e)}`);
      }
    }
    return problems;
  }
  if (op.kind === 'rename') C.renameEntity(owner, doc, op.name);
  else {
    const body = C.entityBody(doc);
    if (/^:::(secret|known)\s*$/m.test(op.markdown)) throw Error('Use propose_edit for private sections');
    const nodes = C.markdownToBody(op.markdown, ctx);
    doc.transact(() => {
      if (op.mode === 'replace') body.delete(0, body.length);
      body.insert(body.length, nodes);
    });
  }
  return [];
}

const fieldList = (type: C.NewTypeDef) => type.fields.map(f =>
  `field: ${f.label} (${f.kind})${f.options?.choices ? ' ' + f.options.choices.join(', ') : ''}`).join('\n');

/** Replay in order against one copied index and lazy copies of touched documents. */
export async function draft(world: WorldStore, priorRefs?: Map<string, string>) {
  const index = clone(world.index);
  const docs = new Map<string, Y.Doc>();
  const refs = new Map(priorRefs);
  const trash = new Map((await world.listTrash()).map(t => [t.id, t]));
  const side = new Map<string, Y.Doc>();
  async function named(key: string) {
    if (!side.has(key)) side.set(key, clone(await world.named(key)));
    return side.get(key)!;
  }
  const hidden = await named('gm-index');
  for (const e of C.listEntries(hidden)) if (!C.getEntry(index, e.id)) C.putEntry(index, e);
  async function createTableEntity(type: string, name: string) {
    const { entry, doc } = C.createTableEntity(index, hidden, type, name);
    docs.set(entry.id, doc);
    C.putEntry(index, entry);
    return doc;
  }
  const store: Store = {
    named, createTableEntity,
    index,
    async entity(id) {
      if (!docs.has(id)) docs.set(id, await world.withEntity(id, clone));
      return docs.get(id)!;
    },
    async listTrash() { return [...trash.values()]; },
    async trashEntity(id) {
      const { typeId, name } = C.getEntry(index, id)!;
      trash.set(id, { id, typeId, name, deletedAt: Date.now() });
      C.removeEntity(index, id);
      C.removeEntity(hidden,id);
    },
    async restoreEntity(id) {
      const doc = await store.entity(id);
      C.restoreEntry(index, doc);
      trash.delete(id);
      return doc;
    },
  };
  const lookup = (id: string) => resolve(id, refs);
  async function markdown(id: string) {
    const doc = await store.entity(lookup(id));
    const file = C.entityToMarkdown(C.mirrorContext(index), doc, true,{gm:await named('entity/'+lookup(id)+'/gm')});
    return id.startsWith('ref:') ? file.replace(`id: ${lookup(id)}`, `id: ${id}`) : file;
  }
  async function preview(op: Op, rows?: PinRows): Promise<OpPreview> {
    let title: string = op.kind;
    try {
      if (op.kind === 'pins') return await changePins(store, op, refs, rows);
      if (op.kind === 'map') return await changeMap(store, op, refs);
      let before = '';
      let after = '';
      let file = '';
      if (op.kind === 'type') {
        title = `New type: ${op.def.name}`;
      } else if (op.kind === 'type_change' || op.kind === 'entity') {
        const type = C.getType(index, op.typeId);
        if (!type) throw new Error('the type no longer exists');
        if (op.kind === 'type_change') {
          title = `Change ${type.name}`;
          before = fieldList(type);
        } else {
          title = `New ${type.name}: ${C.parseEntityFile(op.proposed).front.name}`;
          file = 'ref:' + op.ref;
        }
      } else {
        const id = lookup(op.entityId);
        const entry = C.getEntry(index, id);
        if (op.kind === 'restore') title = `Restore ${trash.get(id)?.name ?? id}`;
        else {
          if (!entry) throw new Error('the entity no longer exists or is in the trash');
          if (op.kind === 'trash') title = `Trash ${entry.name}`;
          else if (op.kind === 'image') {
            const field = imageField(index, entry.typeId, op.field);
            title = `Set ${field.label} of ${entry.name}`;
          } else if (op.kind === 'rename') title = `Rename ${entry.name} to ${op.name}`;
          else {
            title = `Edit ${entry.name}${op.kind === 'edit' ? '' : ' ' + op.kind}`;
            file = op.entityId;
            before = await markdown(file);
          }
        }
      }
      const problems = await execute(store, op, refs);
      if (op.kind === 'type') after = [`type: ${op.def.name}`, fieldList(op.def)].filter(Boolean).join('\n');
      else if (op.kind === 'type_change') after = fieldList(C.getType(index, op.typeId)!);
      else if (op.kind === 'image') after = 'image ' + op.hash.slice(0, 12);
      else if (file) after = problems.length && op.kind === 'entity' ? '' : await markdown(file);
      else after = title;
      return { title, stale: (op.kind === 'edit' && before !== op.base) || problems.some(p => p.includes('no such field')), problems, diff: lineDiff(before, after) };
    } catch (e) {
      return { title, stale: true, problems: [message(e)], diff: [] };
    }
  }
  function publicId(id: string) {
    for (const [ref, target] of refs) if (target === id) return 'ref:' + ref;
    return id;
  }
  return { index, lookup, publicId, markdown, preview, entity: store.entity };
}
