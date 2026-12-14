import * as Y from 'yjs';
import { sameValue } from '@worldstack/core';
import type { Indexer } from './indexer.js';

/** World settings whose change moves every dated fact searched at the campaign date. */
const TIME_SETTINGS = ['campaignDate', 'defaultCalendar'] as const;

const same = (a: unknown, b: unknown) => sameValue(a ?? null, b ?? null);

/**
 * Search shows the world at the campaign date, so moving that date, the default calendar, or an event's dates
 * changes what entities say there; this keeps the index in step. `scheduleAll` reindexes every entity.
 * Returns a function that stops watching.
 */
export function watchTime(index: Y.Doc, indexer: Indexer, scheduleAll: () => void): () => void {
  const meta = index.getMap<unknown>('meta');
  const onMeta = (e: Y.YMapEvent<unknown>) => {
    // Yjs reports a key as changed even when set to an equal value
    if (TIME_SETTINGS.some((k) => e.keysChanged.has(k) && !same(e.changes.keys.get(k)?.oldValue, meta.get(k)))) scheduleAll();
  };
  const calendars = index.getMap<unknown>('calendars');
  const onCalendars = (e: Y.YMapEvent<unknown>) => {
    // dates are searchable in the default calendar only, so other calendars' edits change nothing indexed
    const id = meta.get('defaultCalendar');
    if (typeof id === 'string' && e.keysChanged.has(id) && !same(e.changes.keys.get(id)?.oldValue, calendars.get(id))) scheduleAll();
  };
  const entities = index.getMap<Y.Map<unknown>>('entities');
  const onEntities = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    for (const e of events) {
      if (!(e instanceof Y.YMapEvent)) continue;
      // an entity removed (trashed): anchors to it stop resolving. A new id has nothing anchored to it yet, and
      // WorldStore.restoreEntity reindexes what is anchored to a restored one.
      if (e.target === entities) for (const [id, c] of e.changes.keys) if (c.action !== 'add') indexer.scheduleAnchoredTo(id);
      const id = e.path[0];
      if (typeof id === 'string' && e.keysChanged.has('exists')) indexer.scheduleAnchoredTo(id);
    }
  };
  meta.observe(onMeta);
  calendars.observe(onCalendars);
  entities.observeDeep(onEntities);
  return () => {
    meta.unobserve(onMeta);
    calendars.unobserve(onCalendars);
    entities.unobserveDeep(onEntities);
  };
}
