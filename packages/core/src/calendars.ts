import type * as Y from 'yjs';
import { validateCalendar } from './calendar.js';
import type { CalendarDef } from './calendar.js';
import { isWorldDate } from './dates.js';
import type { WorldDate } from './dates.js';
import { ValidationError, newId } from './schema.js';

type YMap = Y.Map<unknown>;
const calendarsOf = (index: Y.Doc) => index.getMap<CalendarDef>('calendars');
const metaOf = (index: Y.Doc): YMap => index.getMap<unknown>('meta');

// Calendars are edited rarely and as a whole, so they are plain last-writer-wins values, copied in and out.
export function addCalendar(index: Y.Doc, def: Omit<CalendarDef, 'id'>): CalendarDef {
  const cal = validateCalendar(structuredClone({ ...def, id: newId() }));
  index.transact(() => {
    calendarsOf(index).set(cal.id, cal);
    if (!metaOf(index).has('defaultCalendar')) metaOf(index).set('defaultCalendar', cal.id);
  });
  return structuredClone(cal);
}

export function updateCalendar(index: Y.Doc, def: CalendarDef): void {
  if (!calendarsOf(index).has(def.id)) throw new ValidationError(`Unknown calendar: ${def.id}`);
  calendarsOf(index).set(def.id, validateCalendar(structuredClone(def)));
}

export function getCalendar(index: Y.Doc, id: string): CalendarDef | undefined {
  const c = calendarsOf(index).get(id);
  return c ? structuredClone(c) : undefined;
}

export function listCalendars(index: Y.Doc): CalendarDef[] {
  return [...calendarsOf(index).values()].map((c) => structuredClone(c));
}

/** The calendar dates are shown and typed in unless the user picks another. */
export function defaultCalendar(index: Y.Doc): CalendarDef | undefined {
  const id = metaOf(index).get('defaultCalendar');
  return typeof id === 'string' ? getCalendar(index, id) : undefined;
}

export function setDefaultCalendar(index: Y.Doc, id: string): void {
  if (!calendarsOf(index).has(id)) throw new ValidationError(`Unknown calendar: ${id}`);
  metaOf(index).set('defaultCalendar', id);
}

/** The default calendar can't be removed; pick another default first. Dates are day numbers, so none break. */
export function removeCalendar(index: Y.Doc, id: string): void {
  if (!calendarsOf(index).has(id)) throw new ValidationError(`Unknown calendar: ${id}`);
  if (metaOf(index).get('defaultCalendar') === id) throw new ValidationError('Choose another default calendar first');
  calendarsOf(index).delete(id);
}

/** The current in-world date of the campaign, if the GM has set one. */
export function campaignDate(index: Y.Doc): WorldDate | undefined {
  const d = metaOf(index).get('campaignDate');
  return isWorldDate(d) ? { ...d } : undefined;
}

export function setCampaignDate(index: Y.Doc, date: WorldDate): void {
  if (!isWorldDate(date)) throw new ValidationError('Not a valid date');
  metaOf(index).set('campaignDate', { ...date });
}
