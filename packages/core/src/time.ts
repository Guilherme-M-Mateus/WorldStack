import type * as Y from 'yjs';
import { isWorldDate } from './dates.js';
import type { WorldDate } from './dates.js';

/** One end of a range: a date, or the start/end of an Event entity's own existence range (features spec §T). */
export type Bound = WorldDate | { event: string; edge: 'start' | 'end' };

/** From inclusive, to exclusive; a missing side is open. A missing range means timeless. */
export interface Range {
  from?: Bound;
  to?: Bound;
}

export interface TimelineEntry<T = unknown> extends Range {
  value: T;
}

/** A field value that changes over in-world time. Plain values are timeless. */
export interface Timeline<T = unknown> {
  timeline: TimelineEntry<T>[];
}

/** Turns a bound into an absolute day; undefined when an event anchor can't be resolved. */
export type Resolve = (bound: Bound) => number | undefined;

/** Deep equality of JSON-like values; object key order does not matter. */
export const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};

/** Most dated values one field may hold; longer timelines fail validation. */
export const MAX_TIMELINE_ENTRIES = 1000;
/** Longest chain of event anchors followed when resolving a bound; longer chains resolve to undefined. */
export const MAX_ANCHOR_HOPS = 64;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Any entity id is accepted as an anchor, not only Events: the anchor resolves through that entity's existence
 * range whatever its type. Offering only Events is the UI's choice.
 */
export function isBound(v: unknown): v is Bound {
  if (isWorldDate(v)) return true;
  return isObj(v) && Object.keys(v).length === 2 && typeof v.event === 'string' && v.event !== '' && (v.edge === 'start' || v.edge === 'end');
}

export function isRange(v: unknown): v is Range {
  if (!isObj(v)) return false;
  return Object.keys(v).every((k) => k === 'from' || k === 'to') && Object.values(v).every((b) => b === undefined || isBound(b));
}

/** Structure only: entry values are checked against their field by validateFieldValue. */
export function isTimeline(v: unknown): v is Timeline {
  return (
    isObj(v) &&
    Object.keys(v).length === 1 &&
    Array.isArray(v.timeline) &&
    v.timeline.every(
      (e) =>
        isObj(e) &&
        'value' in e &&
        Object.keys(e).every((k) => k === 'from' || k === 'to' || k === 'value') &&
        isRange(rangeOf(e as Range)),
    )
  );
}

/** The range part of a timeline entry. */
export function rangeOf(e: Range): Range {
  const r: Range = {};
  if (e.from !== undefined) r.from = e.from;
  if (e.to !== undefined) r.to = e.to;
  return r;
}

type YMap = Y.Map<unknown>;

/**
 * Resolves bounds against the world index: dates are their day, event anchors use the event's `exists` range
 * as recorded in its index entry. Anchor chains are followed up to MAX_ANCHOR_HOPS events; cycles and longer
 * chains resolve to undefined.
 */
export function resolver(index: Y.Doc): Resolve {
  const entries = index.getMap<YMap>('entities');
  return (bound) => {
    const seen = new Set<string>(); // a chain never branches, so one set serves the whole walk
    let b = bound;
    for (let hops = 0; ; hops++) {
      if (isWorldDate(b)) return b.day;
      const key = `${b.event}:${b.edge}`;
      if (hops === MAX_ANCHOR_HOPS || seen.has(key)) return undefined;
      seen.add(key);
      const exists = entries.get(b.event)?.get('exists');
      if (!isRange(exists)) return undefined;
      const side = b.edge === 'start' ? exists.from : exists.to;
      if (side === undefined) return undefined;
      b = side;
    }
  };
}

/**
 * Whether `day` falls inside `range`. A side whose anchor can't be resolved counts as open. Dates compare by
 * `.day` only: precision and circa describe how sure the GM is, they don't widen or narrow the range.
 */
export function inRange(range: Range | undefined, day: number, resolve: Resolve): boolean {
  if (!range) return true;
  const from = range.from === undefined ? undefined : resolve(range.from);
  const to = range.to === undefined ? undefined : resolve(range.to);
  return (from === undefined || day >= from) && (to === undefined || day < to);
}

/** The day a range starts; an open or unresolvable start counts as the beginning of time. */
export function startOf(range: Range, resolve: Resolve): number {
  return range.from === undefined ? -Infinity : resolve(range.from) ?? -Infinity;
}

/**
 * Index of the timeline entry visible at `day`, or -1. Of the entries covering the day, the latest-starting one
 * wins (ties: the later stored), so overlaps left behind by a moved event still show the most recent change.
 * Every read and edit at a day goes through this, so they all agree on which entry is "the" value there.
 */
export function visibleEntryIndex(timeline: readonly TimelineEntry[], day: number, resolve: Resolve): number {
  let best = -1;
  let bestStart = -Infinity;
  timeline.forEach((e, i) => {
    if (!inRange(rangeOf(e), day, resolve)) return;
    const start = startOf(e, resolve);
    if (best < 0 || start >= bestStart) {
      best = i;
      bestStart = start;
    }
  });
  return best;
}

/** The value of a field at `day`: plain values are timeless; a timeline gives its visible entry there, else null. */
export function valueAt(value: unknown, day: number, resolve: Resolve): unknown {
  if (!isTimeline(value)) return value;
  const i = visibleEntryIndex(value.timeline, day, resolve);
  return i < 0 ? null : value.timeline[i]!.value;
}

/** Problems in a range: unresolvable anchors and ends before starts. */
export function rangeIssues(range: Range, resolve: Resolve): string[] {
  const out: string[] = [];
  const from = range.from === undefined ? undefined : resolve(range.from);
  const to = range.to === undefined ? undefined : resolve(range.to);
  if (range.from !== undefined && from === undefined) out.push('start refers to an event without a date');
  if (range.to !== undefined && to === undefined) out.push('end refers to an event without a date');
  if (from !== undefined && to !== undefined && to <= from) out.push('ends before it starts');
  return out;
}

/** Problems in a timeline: range issues of each entry and overlapping entries. Kept and flagged, never rejected. */
export function timelineIssues(t: Timeline, resolve: Resolve): string[] {
  const out = t.timeline.flatMap((e) => rangeIssues(rangeOf(e), resolve));
  const spans = t.timeline
    .map((e) => ({ from: e.from === undefined ? -Infinity : resolve(e.from) ?? -Infinity, to: e.to === undefined ? Infinity : resolve(e.to) ?? Infinity }))
    .sort((a, b) => a.from - b.from);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i]!.from < spans[i - 1]!.to) {
      out.push('two values cover the same dates');
      break;
    }
  }
  return out;
}

/** Ids of events a range is anchored to. */
export function anchorsOf(range: Range | undefined): string[] {
  if (!range) return [];
  return [range.from, range.to].flatMap((b) => (b !== undefined && !isWorldDate(b) ? [b.event] : []));
}
