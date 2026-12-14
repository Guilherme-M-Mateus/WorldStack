import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  addType, anchorsOf, createEntity, inRange, isBound, isRange, isTimeline, rangeIssues, resolver, sameValue, setExistence,
  timelineIssues, valueAt,
} from '../src/index.js';
import type { Resolve, WorldDate } from '../src/index.js';

const d = (day: number): WorldDate => ({ day, precision: 'day', circa: false });
const plain: Resolve = (b) => ('day' in b ? b.day : undefined);

function worldWithEvents() {
  const index = new Y.Doc();
  const t = addType(index, { name: 'Event', icon: '', color: '', fields: [] });
  const flood = createEntity(index, t.id, 'The Flood');
  const siege = createEntity(index, t.id, 'Siege');
  return { index, flood, siege };
}

describe('sameValue', () => {
  it('compares JSON-like values structurally, ignoring key order', () => {
    expect(sameValue({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(sameValue({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameValue([1], { 0: 1 })).toBe(false);
    expect(sameValue(null, undefined)).toBe(false);
  });
});

describe('shapes', () => {
  it('recognises bounds, ranges and timelines', () => {
    expect(isBound(d(3))).toBe(true);
    expect(isBound({ event: 'e1', edge: 'start' })).toBe(true);
    expect(isBound({ event: '', edge: 'start' })).toBe(false);
    expect(isBound({ event: 'e1', edge: 'middle' })).toBe(false);
    expect(isRange({})).toBe(true);
    expect(isRange({ from: d(1), to: { event: 'e', edge: 'end' } })).toBe(true);
    expect(isRange({ from: d(1), extra: 1 })).toBe(false);
    expect(isRange({ from: 5 })).toBe(false);
    expect(isTimeline({ timeline: [{ value: 'a' }, { from: d(3), value: 'b' }] })).toBe(true);
    expect(isTimeline({ timeline: [{ from: d(3) }] })).toBe(false);
    expect(isTimeline({ timeline: [{ value: 'a', note: 1 }] })).toBe(false);
    expect(isTimeline({ timeline: [], other: 1 })).toBe(false);
    expect(isTimeline(['a'])).toBe(false);
  });
});

describe('ranges and values at a day', () => {
  it('treats from as inclusive, to as exclusive and missing sides as open', () => {
    expect(inRange(undefined, 5, plain)).toBe(true);
    expect(inRange({ from: d(5) }, 5, plain)).toBe(true);
    expect(inRange({ from: d(5) }, 4, plain)).toBe(false);
    expect(inRange({ to: d(5) }, 4, plain)).toBe(true);
    expect(inRange({ to: d(5) }, 5, plain)).toBe(false);
    expect(inRange({ from: d(1), to: d(9) }, 9, plain)).toBe(false);
  });

  it('gives plain values at every day and timeline values only inside their range', () => {
    const tl = { timeline: [{ to: d(10), value: 'Varn' }, { from: d(10), to: d(20), value: 'Hale' }] };
    expect(valueAt('Varn', -1e9, plain)).toBe('Varn');
    expect(valueAt(tl, 9, plain)).toBe('Varn');
    expect(valueAt(tl, 10, plain)).toBe('Hale');
    expect(valueAt(tl, 20, plain)).toBeNull();
  });

  it('shows the latest-starting of overlapping entries, whatever their stored order (ties: the later stored)', () => {
    const tl = { timeline: [{ from: d(50), to: d(150), value: 'B' }, { from: d(0), to: d(100), value: 'A' }] };
    expect(valueAt(tl, 10, plain)).toBe('A');
    expect(valueAt(tl, 60, plain)).toBe('B');
    expect(valueAt(tl, 120, plain)).toBe('B');
    expect(valueAt({ timeline: [{ from: d(5), value: 'first' }, { from: d(5), value: 'second' }] }, 6, plain)).toBe('second');
  });

  it('reports unresolvable anchors, reversed ranges and overlaps', () => {
    expect(rangeIssues({ from: d(5), to: d(5) }, plain)).toEqual(['ends before it starts']);
    expect(rangeIssues({ from: { event: 'x', edge: 'start' } }, plain)).toEqual(['start refers to an event without a date']);
    expect(timelineIssues({ timeline: [{ to: d(10), value: 1 }, { from: d(5), value: 2 }] }, plain)).toEqual(['two values cover the same dates']);
    expect(timelineIssues({ timeline: [{ to: d(10), value: 1 }, { from: d(10), value: 2 }] }, plain)).toEqual([]);
  });
});

describe('event anchors', () => {
  it('resolve through the event entry, follow chains and move when the event moves', () => {
    const { index, flood, siege } = worldWithEvents();
    const resolve = resolver(index);
    const atFlood = { event: flood.entry.id, edge: 'start' as const };
    expect(resolve(atFlood)).toBeUndefined();
    setExistence(index, flood.doc, { from: d(340), to: d(341) });
    expect(resolve(atFlood)).toBe(340);
    expect(resolve({ event: flood.entry.id, edge: 'end' })).toBe(341);
    // the siege starts when the flood ends
    setExistence(index, siege.doc, { from: { event: flood.entry.id, edge: 'end' } });
    expect(resolve({ event: siege.entry.id, edge: 'start' })).toBe(341);
    expect(resolve({ event: siege.entry.id, edge: 'end' })).toBeUndefined(); // ongoing
    setExistence(index, flood.doc, { from: d(350), to: d(352) });
    expect(resolve({ event: siege.entry.id, edge: 'start' })).toBe(352);
    expect(anchorsOf({ from: atFlood, to: d(3) })).toEqual([flood.entry.id]);
  });

  it('resolve cycles to undefined instead of looping', () => {
    const { index, flood, siege } = worldWithEvents();
    setExistence(index, flood.doc, { from: { event: siege.entry.id, edge: 'start' } });
    setExistence(index, siege.doc, { from: { event: flood.entry.id, edge: 'start' } });
    expect(resolver(index)({ event: flood.entry.id, edge: 'start' })).toBeUndefined();
  });
});
