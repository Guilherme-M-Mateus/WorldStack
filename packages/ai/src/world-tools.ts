// packages/ai/src/world-tools.ts
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';
import { arg, num, schema, str } from './args.js';
import { isProposal, previewProposal, type Proposal } from './proposals.js';
import type { Tool } from './types.js';

export interface WorldAccess {
  world: WorldStore;
  /** Same filter as the navigator: hides entries outside the viewing date for restricted users. */
  visible(entry: C.IndexEntry): boolean;
  /** Present only when the user can edit the world. */
  propose?: { author: string; save(p: Proposal): Promise<void> };
}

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
  async function propose(p: Proposal): Promise<string> {
    if (!isProposal(p)) throw new Error('Not proposed: the note (2000 characters) or another part is too long.');
    const { problems } = await previewProposal(world, p);
    if (problems.length) throw new Error('Not proposed. Fix these and try again: ' + problems.join('; '));
    await a.propose!.save(p);
    return `Proposed. The GM will review it in the Proposals tab (id ${p.id}).`;
  }
  const meta = (input: unknown) => ({
    id: C.newId(), created: Date.now(), author: a.propose!.author, note: arg<string>(input, 'note', 'string', true) ?? '',
  });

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
          fields: t.fields.filter((f) => !f.gmOnly).map((f) => ({ label: f.label, kind: f.kind, ...(Object.keys(f.options).length && { options: f.options }) })),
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
      schema: schema({ id: str('Entity id') }, ['id']),
      async run(input) {
        const id = arg<string>(input, 'id', 'string');
        visibleEntry(id);
        return markdown(id);
      },
    },
    {
      name: 'timeline',
      description: 'Dated facts. With entityId: that entity\'s lifespan and every dated field value. Without: every entity whose lifespan overlaps the from/to window (events, reigns, lives). Dates use the world calendar, as in entity files.',
      schema: schema({ entityId: str('Entity id'), from: str('Start date, inclusive'), to: str('End date, exclusive') }),
      async run(input) {
        const ctx = C.mirrorContext(index);
        const resolve = C.resolver(index);
        const id = arg<string>(input, 'entityId', 'string', true);
        const from = arg<string>(input, 'from', 'string', true);
        const to = arg<string>(input, 'to', 'string', true);
        const window = from || to ? ctx.parseBound({ ...(from && { from }), ...(to && { to }) }) : {};
        if (!window) throw new Error('Cannot read those dates. Write them the way entity files do.');
        const lo = C.startOf(window, resolve);
        const hi = window.to === undefined ? Infinity : resolve(window.to) ?? Infinity;
        const overlaps = (r: C.Range) => C.startOf(r, resolve) < hi && (r.to === undefined ? Infinity : resolve(r.to) ?? Infinity) > lo;
        const out: Record<string, unknown>[] = [];
        const entries = id ? [visibleEntry(id)] : C.listEntries(index).filter(a.visible);
        for (const e of entries)
          if (e.exists && overlaps(e.exists)) out.push({ entity: e.name, id: e.id, type: typeName(e.typeId), what: 'exists', ...ctx.bound(e.exists) });
        if (id) {
          const type = C.getType(index, entries[0]!.typeId);
          await world.withEntity(id, (doc) => {
            const values = C.getFieldValues(doc);
            for (const f of type?.fields ?? []) {
              const v = values[f.id];
              if (f.gmOnly || !C.isTimeline(v)) continue;
              for (const t of v.timeline)
                if (overlaps(t)) out.push({ field: f.label, value: C.formatValue(ctx, f, t.value), ...ctx.bound(C.rangeOf(t)) });
            }
          });
        }
        return json(out.slice(0, 300));
      },
    },
  ];
  if (!a.propose) return tools;
  tools.push(
    {
      name: 'propose_edit',
      description: 'Propose a change to one entity. Send the COMPLETE revised file in the read_entity format (read it first). Only your differences are proposed; the GM accepts or rejects. You cannot change the world directly.',
      schema: schema({ entityId: str('Entity id'), markdown: str('The complete revised file'), note: str('One line for the GM: what and why') }, ['entityId', 'markdown']),
      async run(input) {
        const entityId = arg<string>(input, 'entityId', 'string');
        visibleEntry(entityId);
        return propose({ ...meta(input), kind: 'edit', entityId, base: await markdown(entityId), proposed: arg<string>(input, 'markdown', 'string') });
      },
    },
    {
      name: 'propose_entity',
      description: 'Propose a new entity: a Markdown file with a name: line, field labels as keys, and page text after the frontmatter. Call list_types first for the field labels.',
      schema: schema({ type: str('Type id or name'), markdown: str('The new file'), note: str('One line for the GM') }, ['type', 'markdown']),
      async run(input) {
        return propose({ ...meta(input), kind: 'entity', typeId: findType(arg<string>(input, 'type', 'string')).id, proposed: arg<string>(input, 'markdown', 'string') });
      },
    },
    {
      name: 'propose_type',
      description: 'Propose a new entity type. Field kinds: text, number, date, boolean, select (options.choices), link, image, list.',
      schema: schema({
        name: str('Type name'), icon: str('Icon name, default book'), color: str('Hex colour like #6b7a3a'),
        fields: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, kind: { type: 'string' }, options: { type: 'object' } }, required: ['label', 'kind'] } },
        note: str('One line for the GM'),
      }, ['name', 'fields']),
      async run(input) {
        const def: C.NewTypeDef = {
          name: arg<string>(input, 'name', 'string'),
          icon: arg<string>(input, 'icon', 'string', true) ?? 'book',
          color: arg<string>(input, 'color', 'string', true) ?? '#6b6b6b',
          fields: arg<C.NewFieldDef[]>(input, 'fields', 'array'),
        };
        return propose({ ...meta(input), kind: 'type', def });
      },
    },
  );
  return tools;
}
