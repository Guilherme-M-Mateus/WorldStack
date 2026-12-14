import * as Y from 'yjs';
import { addType, createEntity } from '../src/index.js';
import type { WorldDate } from '../src/index.js';

export const d = (day: number): WorldDate => ({ day, precision: 'day', circa: false });

export function world() {
  const index = new Y.Doc();
  const event = addType(index, { name: 'Event', icon: '', color: '', fields: [] });
  const faction = addType(index, { name: 'Faction', icon: '', color: '', fields: [] });
  const place = addType(index, {
    name: 'Location', icon: '', color: '',
    fields: [{ label: 'Ruler', kind: 'link' }, { label: 'Population', kind: 'number' }, { label: 'Status', kind: 'text' }],
  });
  const [ruler, population, status] = place.fields.map((f) => f.id) as [string, string, string];
  const varn = createEntity(index, faction.id, 'House Varn').entry.id;
  const hale = createEntity(index, faction.id, 'House Hale').entry.id;
  const siege = createEntity(index, event.id, 'Siege of Highmoor');
  const highmoor = createEntity(index, place.id, 'Highmoor');
  return { index, event, place, ruler, population, status, varn, hale, siege, highmoor };
}
