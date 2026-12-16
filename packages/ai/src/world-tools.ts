// packages/ai/src/world-tools.ts
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';
import { arg, num, schema, str } from './args.js';
import { draft } from './changes/engine.js';
import { isOp } from './changes/ops.js';
import type { ChangeSet, changeSetWriter } from './changes/sets.js';
import type { Tool } from './types.js';

export interface WorldAccess {
  world: WorldStore;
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
  const { world } = a;
  const index = world.index;
  const typeName = (id: string) => C.getType(index, id)?.name ?? id;
  const visibleEntry = (id: string) => {
    const e = C.getEntry(index, id);
    if (!e || !a.visible(e)) throw new Error(`There is no entity with id ${id}. Use search or list_entities.`);
    return e;
  };
  const markdown = (id: string) => world.withEntity(id, (doc) => C.entityToMarkdown(C.mirrorContext(index), doc, true));
  const findType = (wanted: string) => {
    const t = C.listTypes(index).find((t) => t.id === wanted || t.name.toLowerCase() === wanted.trim().toLowerCase());
    if (!t) throw new Error(`No type "${wanted}". Types: ${C.listTypes(index).map((t) => t.name).join(', ')}`);
    return t;
  };
  let current: ChangeSet | undefined;
  async function pending() {
    const copy = await draft(world);
    for (const op of current?.ops ?? []) await copy.preview(op);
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
    let n = current?.ops.filter(op => op.kind === 'entity').length ?? 0;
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
    current = set;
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

  const tools: Tool[] = [
    {
      name: 'search',
      description: 'Full-text search over entity names, field values and page text. Returns ids, names, types and snippets.',
      schema: schema({ query: str('Words to find'), limit: num('Maximum results, default 20, at most 50') }, ['query']),
      async run(input) {
        const limit = Math.min(arg<number>(input, 'limit', 'number', true) ?? 20, 50);
        const hits = await world.search(arg<string>(input, 'query', 'string'), limit * 2);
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
          fields: [...C.fieldKeys(t).pub].map(([label, f]) => ({ label, kind: f.kind, ...(Object.keys(f.options).length && { options: f.options }) })),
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
          const values = copy ? C.getFieldValues(await copy.entity(copy.lookup(id))) : await world.withEntity(id, C.getFieldValues);
          for (const f of type?.fields ?? []) {
            const v = values[f.id];
            if (f.gmOnly || !C.isTimeline(v)) continue;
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
          const links = copy ? C.extractLinks(source, await copy.entity(e.id)) : await world.withEntity(e.id, doc => C.extractLinks(index, doc));
          if (links.includes(wanted)) out.push({ id: copy?.publicId(e.id) ?? e.id, name: e.name });
          if (out.length === 100) break;
        }
        return json(out);
      },
    },
  ];
  if (!a.propose) return tools;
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
  );
  return tools;
}
