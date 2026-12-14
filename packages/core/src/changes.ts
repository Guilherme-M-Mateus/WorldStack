import type * as Y from 'yjs';
import { getFieldValues, setField } from './entity.js';
import { ValidationError } from './schema.js';
import { isTimeline, rangeOf, resolver, startOf, valueAt, visibleEntryIndex } from './time.js';
import type { Bound, Resolve, TimelineEntry } from './time.js';

function dayOf(resolve: Resolve, at: Bound): number {
  const day = resolve(at);
  if (day === undefined) throw new ValidationError('That event has no date yet');
  return day;
}

/** Deep equality of JSON-like values. */
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};

/**
 * "Changed in-world": the field takes `value` from `at` on. The value visible at `at` ends there; the new value
 * runs until that value's old end (or the next value's start), so later history is kept (features spec §T).
 * Changing to the value already shown at that day does nothing.
 */
export function recordChange(index: Y.Doc, doc: Y.Doc, fieldId: string, value: unknown, at: Bound): void {
  if (value === null || isTimeline(value)) throw new ValidationError('Record a single new value');
  const resolve = resolver(index);
  const day = dayOf(resolve, at);
  const current = getFieldValues(doc)[fieldId];
  if (same(valueAt(current, day, resolve), value)) return;
  let timeline: TimelineEntry[];
  if (current === undefined) {
    timeline = [{ from: at, value }];
  } else if (!isTimeline(current)) {
    timeline = [{ to: at, value: current }, { from: at, value }];
  } else {
    timeline = [...current.timeline];
    const i = visibleEntryIndex(timeline, day, resolve);
    if (i >= 0) {
      const covering = timeline[i]!;
      if (startOf(covering, resolve) === day) {
        timeline[i] = { ...covering, value }; // changing again on the same day replaces that change
      } else {
        const after: TimelineEntry = { from: at, value };
        if (covering.to !== undefined) after.to = covering.to;
        timeline.splice(i, 1, { ...rangeOf(covering), to: at, value: covering.value }, after);
      }
    } else {
      const next = timeline.filter((e) => startOf(e, resolve) > day).sort((a, b) => startOf(a, resolve) - startOf(b, resolve))[0];
      const added: TimelineEntry = { from: at, value };
      if (next?.from !== undefined) added.to = next.from;
      timeline.push(added);
    }
    timeline.sort((a, b) => startOf(a, resolve) - startOf(b, resolve));
  }
  setField(index, doc, fieldId, { timeline });
}

/**
 * A plain edit while viewing `day`: a timeless value is replaced for all time; in a timeline only the entry
 * visible at `day` changes. Throws if the field has no value at that day (record a change instead).
 */
export function correctAt(index: Y.Doc, doc: Y.Doc, fieldId: string, value: unknown, day: number): void {
  const current = getFieldValues(doc)[fieldId];
  if (!isTimeline(current)) return setField(index, doc, fieldId, value);
  if (value === null || isTimeline(value)) throw new ValidationError('Correct one value at a time');
  const resolve = resolver(index);
  const i = visibleEntryIndex(current.timeline, day, resolve);
  if (i < 0) throw new ValidationError('No value at this date; record a change instead');
  const timeline = current.timeline.map((e, j) => (j === i ? { ...e, value } : e));
  setField(index, doc, fieldId, { timeline });
}

/** "End": the value visible at `at` stops there and nothing replaces it. */
export function endValueAt(index: Y.Doc, doc: Y.Doc, fieldId: string, at: Bound): void {
  const resolve = resolver(index);
  const day = dayOf(resolve, at);
  const current = getFieldValues(doc)[fieldId];
  if (current === undefined) throw new ValidationError('Nothing to end');
  const timeline = isTimeline(current) ? [...current.timeline] : [{ value: current }];
  const i = visibleEntryIndex(timeline, day, resolve);
  if (i < 0) throw new ValidationError('No value at this date');
  if (startOf(timeline[i]!, resolve) === day) timeline.splice(i, 1);
  else timeline[i] = { ...timeline[i]!, to: at };
  setField(index, doc, fieldId, timeline.length ? { timeline } : null);
}
