import type * as Y from 'yjs';
import type { NewTypeDef, TypeDef } from './schema.js';
import { addType, listTypes } from './types.js';

export const DEFAULT_TEMPLATES: readonly NewTypeDef[] = [
  {
    name: 'Character', icon: 'user', color: '#9a2f1f',
    fields: [
      { label: 'Portrait', kind: 'image' },
      { label: 'Title', kind: 'text' },
      { label: 'Faction', kind: 'link', options: { many: true } },
      { label: 'Home', kind: 'link' },
      { label: 'Born', kind: 'date' },
      { label: 'Status', kind: 'select', options: { choices: ['Alive', 'Dead', 'Unknown'] } },
    ],
  },
  {
    name: 'Location', icon: 'map-pin', color: '#6b7a3a',
    fields: [
      { label: 'Image', kind: 'image' },
      { label: 'Region', kind: 'link' },
      { label: 'Ruler', kind: 'link' },
      { label: 'Population', kind: 'number' },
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
      { label: 'Date', kind: 'date' },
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

/** No-op once the world has types. Two offline devices installing for the first time can still both run it. */
export function installDefaultTemplates(index: Y.Doc): TypeDef[] {
  if (listTypes(index).length > 0) return [];
  return DEFAULT_TEMPLATES.map((t) => addType(index, t));
}
