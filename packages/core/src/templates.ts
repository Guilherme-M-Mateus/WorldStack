import { MAP_TYPE } from './maps.js';
import type * as Y from 'yjs';
import type { NewTypeDef, TypeDef } from './schema.js';
import { ValidationError } from './schema.js';
import { addField, addType, getType, insertType, listTypes, setFieldOptions } from './types.js';

export const DEFAULT_TEMPLATES: readonly NewTypeDef[] = [
  {
    name: 'Character', icon: 'user', color: '#9a2f1f',
    fields: [
      { label: 'Portrait', kind: 'image' },
      { label: 'Title', kind: 'text' },
      { label: 'Faction', kind: 'link', options: { many: true } },
      { label: 'Home', kind: 'link' },
      { label: 'Status', kind: 'select', options: { choices: ['Alive', 'Injured', 'Unconscious', 'Dying', 'Dead', 'Missing', 'Unknown'] } },
      { label: 'Class', kind: 'select', options: { many: true, choices: [
        'Artificer', 'Barbarian', 'Bard', 'Cleric', 'Druid', 'Fighter', 'Monk',
        'Paladin', 'Ranger', 'Rogue', 'Sorcerer', 'Warlock', 'Wizard',
      ] } },
      ...['Strength', 'Dexterity', 'Constitution', 'Intelligence', 'Wisdom', 'Charisma',
        'Health (HP)', 'Max HP', 'Temporary HP'].map(label => ({ label, kind: 'number' as const })),
      { label: 'Inventory', kind: 'link', options: { many: true } },
      { label: 'Relationships', kind: 'link', options: { many: true } },
      { label: 'Gallery', kind: 'image', options: { many: true } },
    ],
  },
  {
    name: 'Location', icon: 'map-pin', color: '#6b7a3a',
    fields: [
      { label: 'Image', kind: 'image' },
      { label: 'Region', kind: 'link' },
      { label: 'Ruler', kind: 'link' },
      { label: 'Population', kind: 'number' },
      { label: 'Maps', kind: 'link', options: { many: true } },
    ],
  },
  {
    name: 'Faction', icon: 'shield', color: '#2c4a8c',
    fields: [
      { label: 'Emblem', kind: 'image' },
      { label: 'Leader', kind: 'link' },
      { label: 'Headquarters', kind: 'link' },
      { label: 'Goals', kind: 'list' },
    ],
  },
  {
    name: 'Item', icon: 'gem', color: '#b8964f',
    fields: [
      { label: 'Image', kind: 'image' },
      { label: 'Owner', kind: 'link' },
      { label: 'Location', kind: 'link' },
      { label: 'Rarity', kind: 'select', options: { choices: ['Common', 'Uncommon', 'Rare', 'Legendary'] } },
    ],
  },
  {
    name: 'Event', icon: 'calendar', color: '#7a4a8c',
    fields: [
      { label: 'Location', kind: 'link' },
      { label: 'Participants', kind: 'link', options: { many: true } },
    ],
  },
  { name: 'Note', icon: 'sticky-note', color: '#7a6548', fields: [] },
  {
    name: 'Chapter', icon: 'book-open', color: '#4a3d30',
    fields: [
      { label: 'Number', kind: 'number' },
      { label: 'Status', kind: 'select', options: { choices: ['Draft', 'Revised', 'Final'] } },
    ],
  },
];

/** Default link targets by field label, resolved against the world's own type IDs. */
function defaultLinks(types: TypeDef[], type: TypeDef): Record<string, string[]> {
  function target(name: string) {
    const matches = types.filter(t => t.name === name);
    if (matches.length !== 1) throw new ValidationError(`Expected exactly one ${name} type`);
    return matches[0]!.id;
  }
  const links: Record<string, string[]> = {};
  if (type.name === 'Character') {
    links.Faction = [target('Faction')];
    links.Home = [target('Location')];
    links.Inventory = [target('Item')];
    links.Relationships = [type.id];
  }
  if (type.name === 'Location') {
    links.Region = [type.id];
    links.Ruler = [target('Character'), target('Faction')];
    links.Maps = [MAP_TYPE];
  }
  if (type.name === 'Faction') {
    links.Leader = [target('Character')];
    links.Headquarters = [target('Location')];
  }
  if (type.name === 'Item' || type.name === 'Event') {
    links.Location = [target('Location')];
    links[type.name === 'Item' ? 'Owner' : 'Participants'] = [target('Character'), target('Faction')];
  }
  return links;
}

/** Resolve links after the world has assigned its own type IDs. Existing worlds opt in per type. */
export function applyDefaultFields(index: Y.Doc, typeId: string): void {
  const types = listTypes(index);
  const type = types.find(t => t.id === typeId);
  const template = DEFAULT_TEMPLATES.find(t => t.name === type?.name);
  if (!type || !template) throw new ValidationError('No matching template');
  const links = defaultLinks(types, type);
  index.transact(() => {
    for (const def of template.fields) {
      const field = type.fields.find(f => f.label === def.label);
      const allowedTypes = links[def.label];
      if (allowedTypes) {
        const options = { ...def.options, allowedTypes };
        if (!field) addField(index, typeId, { ...def, options });
        else if (field.kind === 'link') setFieldOptions(index, typeId, field.id, options);
      } else if (!field) addField(index, typeId, def);
      else if (field.kind === 'select' && def.options?.choices) {
        const choices = [...new Set([...field.options.choices ?? [], ...def.options.choices])];
        setFieldOptions(index, typeId, field.id, { ...field.options, choices });
      }
    }
  });
}

/** No-op once the world has types. Two offline devices installing for the first time can still both run it. */
export function installDefaultTemplates(index: Y.Doc): TypeDef[] {
  if (listTypes(index).length > 0) return [];
  index.transact(() => {
    const types = DEFAULT_TEMPLATES.map(t => addType(index, { ...t, fields: [] }));
    for (const t of types) applyDefaultFields(index, t.id);
  });
  return listTypes(index);
}

/** Worlds made before link restrictions existed: restrict default link fields that allow any type. Never overrides a choice. */
export function restoreLinkRestrictions(index: Y.Doc): void {
  const types = listTypes(index);
  index.transact(() => {
    for (const type of types) {
      if (!DEFAULT_TEMPLATES.some(t => t.name === type.name)) continue;
      let links: Record<string, string[]>;
      try { links = defaultLinks(types, type); } catch { continue; } // duplicate or missing types: leave it to the manual button
      for (const f of type.fields) {
        const allowedTypes = links[f.label];
        if (f.kind === 'link' && !f.options.allowedTypes?.length && allowedTypes)
          setFieldOptions(index, type.id, f.id, { ...f.options, allowedTypes });
      }
    }
  });
}

export const SESSION_TYPE = '019b1234-57ab-7000-8000-000000000002';
export const SESSION_TEMPLATE: NewTypeDef = {
  name: 'Session', icon: 'book-open', color: '#704835',
  fields: [
    { label: 'Number', kind: 'number' }, { label: 'Real date', kind: 'text' },
    { label: 'In-world date', kind: 'date' }, { label: 'Attendees', kind: 'link', options: { many: true } },
  ],
};
export function ensureSessionType(index: Y.Doc): TypeDef {
  return getType(index, SESSION_TYPE) ?? insertType(index, SESSION_TEMPLATE, SESSION_TYPE,
    [3, 4, 5, 6].map((n) => SESSION_TYPE.slice(0, -1) + n));
}
