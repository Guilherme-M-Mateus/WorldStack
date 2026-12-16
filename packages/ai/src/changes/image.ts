import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';

/** Use the campaign date when available, otherwise the latest dated entry. */
export function imageEntry(index: WorldStore['index'], entries: C.TimelineEntry[]) {
  const day = C.campaignDate(index)?.day;
  const resolve = C.resolver(index);
  if (day !== undefined) return C.visibleEntryIndex(entries, day, resolve);
  return entries.reduce((best, entry, i) =>
    best < 0 || C.startOf(entry, resolve) >= C.startOf(entries[best]!, resolve) ? i : best, -1);
}
