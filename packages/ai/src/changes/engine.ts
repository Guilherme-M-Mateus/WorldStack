import * as Y from 'yjs';
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';
import { imageEntry } from './image.js';
import { lineDiff } from '../diff.js';
import type { Op, OpPreview } from './ops.js';

function clone(doc: Y.Doc) {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
type Store = Pick<WorldStore, 'index' | 'createTableEntity' | 'named' | 'entity' | 'trashEntity' | 'restoreEntity' | 'listTrash'>
  & Partial<Pick<WorldStore, 'readAsset'>>;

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
          const parsed = C.parseValue(ctx, field, raw);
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
export async function draft(world: WorldStore) {
  const index = clone(world.index);
  const docs = new Map<string, Y.Doc>();
  const refs = new Map<string, string>();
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
