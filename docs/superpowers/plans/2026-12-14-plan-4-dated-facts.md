# Plan 4 — Dated Facts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let any fact in a world be true only between two in-world dates — field values, entity existence, body paragraphs — with event anchors, "as of a date" resolution, the editing operations the UI needs (record a change, correct, end), and search that shows the world at the campaign date.

**Architecture:** A *bound* is a `WorldDate` or an event anchor `{ event, edge: 'start' | 'end' }`; a *range* is `{ from?, to? }` (from inclusive, to exclusive, missing side open). Any field value may be a timeline `{ timeline: [{ from?, to?, value }] }` instead of a plain (timeless) value. An entity's `exists` range lives in its doc and is mirrored in its index entry (like its name), so lists and anchors resolve from the index alone; an Event's own `exists` range is when it happens. `resolver(index)` turns bounds into day numbers through those entries (following anchor chains, cycle-safe). Top-level body blocks carry an optional `when` range attribute. Storage indexes search as of the campaign date, keeps an `anchors` table for "Changes caused", and reindexes when the campaign date, the calendar, or an event's dates move. Spec: `docs/superpowers/specs/2026-12-14-worldstack-features-design.md` §T.

**Tech Stack:** TypeScript 7, Yjs 13.6, `node:sqlite` (via the storage ports), Vitest 5. No new dependencies.

---

## Where this plan sits

Plan 3 (calendars and dates) is merged. This plan completes the model side of in-world time; the time slider, calendar editor and "Changed in-world" controls come with the UI (plan 6). Plans 5–9 are unchanged.

**Prerequisite:** start from `main` with plan 3 merged: `@worldstack/core` 224 passing, `@worldstack/storage` 68.

## Decisions made in this plan

- **One mechanism for change over time:** links and relationships change through their field's timeline (e.g. `Faction` = `[Varn]` until 338, then `[Varn, Free Coast]`), not separate per-link ranges. The spec table is updated to match.
- **Events are dated by existence:** the Event and Character templates drop their `Date` / `Born` fields; an event's `exists` range is when it happens (ongoing = no `to`), a character's is born → died.
- **Timelines are plain last-writer-wins field values,** like every field value in v1: two GMs recording a change to the *same field* at the same moment keep one. Different fields, entities and body text merge normally.
- **Unresolvable anchors count as open** (the fact stays visible) and are flagged "needs attention", never rejected.
- **Recording a change** splits the value covering that date; the new value inherits the old one's end (later history is kept). Recording again on the same day replaces it; ending on a value's first day removes it.
- **Search without a campaign date** includes every dated value; with one, only what is true then. Backlinks span all time. A world saved before this plan gets one full reindex on open (SQLite layout v2 adds the `anchors` table).
- **Not here:** "undated but ordered" facts (the timeline view, phase 3); player limits on viewing the future (server, plan 5); Markdown frontmatter for timelines (plan 7); map features (phase 2).

## Conventions for every task

- Work from the repo root on a feature branch. TDD: test, watch it fail, implement, watch it pass, commit.
- End every commit message with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Changes to existing files are given as unified diffs (apply with `git apply`); new files in full.

## File structure

```
packages/core/src/
  time.ts       Bound, Range, Timeline; isBound/isRange/isTimeline; resolver; inRange; valueAt; issues; anchorsOf
  blocks.ts     blockRange / setBlockRange / visibleBlocks for dated top-level body blocks
  changes.ts    recordChange / correctAt / endValueAt
  schema.ts     IndexEntry.exists                                       (modified)
  entity.ts     existence (setExistence, endExistence, existsAt, syncEntry mirrors it), timeline-aware setField,
                fieldValuesAt, timeline issues in attentionFields     (modified)
  validate.ts   timelines validate entry by entry                       (modified)
  convert.ts    timelines convert entry by entry                        (modified)
  links.ts      links from every timeline entry; extractAnchors         (modified)
  templates.ts  Event and Character use existence instead of date fields (modified)
packages/core/test/
  time-fixtures.ts  time.test.ts  dated-facts.test.ts  changes.test.ts
packages/storage/src/
  migrate.ts    layout v2: anchors table; migrate returns the previous version (modified)
  queue.ts      idle/flush also wait for tasks queued by running tasks  (modified)
  text.ts       searchable text as of the campaign date, dates in the default calendar (modified)
  indexer.ts    anchors rows, causedBy, scheduleAll, scheduleAnchoredTo (modified)
  world-store.ts causedBy; reindex when campaign date / calendar / event dates move (modified)
packages/storage/test/
  time.test.ts  queue.test.ts (modified)
```

---

### Task 1: Dated facts in the model

**Files:**
- Create: `packages/core/src/time.ts`, `packages/core/src/blocks.ts`, `packages/core/test/time-fixtures.ts`
- Modify: `packages/core/src/schema.ts`, `packages/core/src/entity.ts`, `packages/core/src/validate.ts`, `packages/core/src/convert.ts`, `packages/core/src/links.ts`, `packages/core/src/templates.ts`, `packages/core/src/index.ts`
- Test: `packages/core/test/time.test.ts`, `packages/core/test/dated-facts.test.ts`

- [ ] **Step 1: Write the failing tests**

`packages/core/test/time-fixtures.ts`:

```ts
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
```

`packages/core/test/time.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  addType, anchorsOf, createEntity, inRange, isBound, isRange, isTimeline, rangeIssues, resolver, setExistence,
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
```

`packages/core/test/dated-facts.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  ValidationError, attentionFields, blockRange, convertValue, endExistence, entityBody, entityMeta, existsAt, extractAnchors, getEntry, listEntries, resolver, setBlockRange, setExistence, setField, syncEntry, visibleBlocks, fieldValuesAt,
} from '../src/index.js';
import type { FieldDef } from '../src/index.js';
import { d, world } from './time-fixtures.js';

describe('existence', () => {
  it('is kept in the entity doc and mirrored in the index entry', () => {
    const { index, siege } = world();
    setExistence(index, siege.doc, { from: d(412) });
    expect(entityMeta(siege.doc).exists).toEqual({ from: d(412) });
    expect(getEntry(index, siege.entry.id)?.exists).toEqual({ from: d(412) });
    endExistence(index, siege.doc, d(415));
    expect(getEntry(index, siege.entry.id)?.exists).toEqual({ from: d(412), to: d(415) });
    setExistence(index, siege.doc, null);
    expect(getEntry(index, siege.entry.id)?.exists).toBeUndefined();
    expect(() => setExistence(index, siege.doc, { from: 'soon' } as never)).toThrow(ValidationError);
  });

  it('filters entries by day; timeless entries always exist', () => {
    const { index, siege, highmoor } = world();
    setExistence(index, siege.doc, { from: d(412), to: d(415) });
    const resolve = resolver(index);
    const at = (day: number) => listEntries(index).filter((e) => existsAt(e, day, resolve)).map((e) => e.name);
    expect(at(400)).not.toContain('Siege of Highmoor');
    expect(at(413)).toContain('Siege of Highmoor');
    expect(at(400)).toContain(entityMeta(highmoor.doc).name);
  });

  it('syncEntry repairs the mirrored range after a direct doc change (e.g. a remote update)', () => {
    const { index, siege } = world();
    siege.doc.getMap('meta').set('exists', { from: d(1) });
    expect(syncEntry(index, siege.doc)).toBe(true);
    expect(getEntry(index, siege.entry.id)?.exists).toEqual({ from: d(1) });
  });
});

describe('timeline values', () => {
  it('accepts timelines for any field kind and validates each entry', () => {
    const { index, highmoor, population, ruler, varn } = world();
    setField(index, highmoor.doc, population, { timeline: [{ to: d(10), value: 500 }, { from: d(10), value: 120 }] });
    expect(() => setField(index, highmoor.doc, population, { timeline: [{ value: 'many' }] })).toThrow(ValidationError);
    expect(() => setField(index, highmoor.doc, population, { timeline: [{ value: null }] })).toThrow('cannot be empty');
    setField(index, highmoor.doc, ruler, { timeline: [{ value: [varn] }] });
    expect(() => setField(index, highmoor.doc, ruler, { timeline: [{ value: ['nobody'] }] })).toThrow('unknown entity');
  });

  it('resolves every field at a day', () => {
    const { index, highmoor, population, status } = world();
    setField(index, highmoor.doc, population, { timeline: [{ to: d(10), value: 500 }, { from: d(10), value: 120 }] });
    setField(index, highmoor.doc, status, 'Walled town');
    expect(fieldValuesAt(index, highmoor.doc, 9)).toEqual({ [population]: 500, [status]: 'Walled town' });
    expect(fieldValuesAt(index, highmoor.doc, 10)).toEqual({ [population]: 120, [status]: 'Walled town' });
  });

  it('flags overlaps and dangling anchors without rejecting them', () => {
    const { index, highmoor, population } = world();
    setField(index, highmoor.doc, population, { timeline: [{ to: d(10), value: 1 }, { from: d(5), value: 2 }] });
    expect(attentionFields(index, highmoor.doc)[population]).toMatch(/same dates/);
    setField(index, highmoor.doc, population, { timeline: [{ from: { event: 'gone', edge: 'start' }, value: 1 }] });
    expect(attentionFields(index, highmoor.doc)[population]).toMatch(/without a date/);
  });

  it('converts timelines entry by entry, and refuses if any entry fails', () => {
    const f = (kind: FieldDef['kind']): FieldDef => ({ id: 'f', label: 'F', kind, options: {}, gmOnly: false });
    expect(convertValue({ timeline: [{ value: '5' }, { from: d(3), value: '7' }] }, 'text', f('number'))).toEqual({
      ok: true, value: { timeline: [{ value: 5 }, { from: d(3), value: 7 }] },
    });
    expect(convertValue({ timeline: [{ value: '5' }, { value: 'x' }] }, 'text', f('number'))).toEqual({ ok: false });
  });
});

describe('dated body blocks', () => {
  it('hides blocks outside their range and lists their anchors', () => {
    const { index, highmoor, siege } = world();
    const body = entityBody(highmoor.doc);
    const before = new Y.XmlElement('paragraph');
    const after = new Y.XmlElement('paragraph');
    const always = new Y.XmlElement('paragraph');
    body.insert(0, [always, before, after]);
    setExistence(index, siege.doc, { from: d(412) });
    setBlockRange(before, { to: { event: siege.entry.id, edge: 'start' } });
    setBlockRange(after, { from: { event: siege.entry.id, edge: 'start' } });
    const resolve = resolver(index);
    expect(visibleBlocks(highmoor.doc, 400, resolve)).toEqual([always, before]);
    expect(visibleBlocks(highmoor.doc, 412, resolve)).toEqual([always, after]);
    expect(blockRange(after)).toEqual({ from: { event: siege.entry.id, edge: 'start' } });
    expect(extractAnchors(index, highmoor.doc)).toEqual([{ event: siege.entry.id, where: 'block' }]); // two blocks, one anchor
    setBlockRange(before, null);
    expect(visibleBlocks(highmoor.doc, 412, resolve)).toEqual([always, before, after]);
  });

  it('only dates top-level blocks, with valid ranges, and survives sync', () => {
    const { highmoor } = world();
    const quote = new Y.XmlElement('blockquote');
    const inner = new Y.XmlElement('paragraph');
    quote.insert(0, [inner]);
    entityBody(highmoor.doc).insert(0, [quote]);
    expect(() => setBlockRange(inner, { from: d(1) })).toThrow('top-level');
    expect(() => setBlockRange(quote, { from: 1 } as never)).toThrow(ValidationError);
    setBlockRange(quote, { from: d(1) });
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(highmoor.doc));
    expect(blockRange(entityBody(copy).get(0) as Y.XmlElement)).toEqual({ from: d(1) });
  });
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm --filter @worldstack/core exec vitest run test/time.test.ts test/dated-facts.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`packages/core/src/time.ts`:

```ts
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

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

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
 * as recorded in its index entry. Anchor chains are followed; cycles resolve to undefined.
 */
export function resolver(index: Y.Doc): Resolve {
  const entries = index.getMap<YMap>('entities');
  const resolve = (bound: Bound, seen: Set<string>): number | undefined => {
    if (isWorldDate(bound)) return bound.day;
    const key = `${bound.event}:${bound.edge}`;
    if (seen.has(key)) return undefined;
    const exists = entries.get(bound.event)?.get('exists');
    if (!isRange(exists)) return undefined;
    const side = bound.edge === 'start' ? exists.from : exists.to;
    return side === undefined ? undefined : resolve(side, new Set(seen).add(key));
  };
  return (bound) => resolve(bound, new Set());
}

/** Whether `day` falls inside `range`. A side whose anchor can't be resolved counts as open. */
export function inRange(range: Range | undefined, day: number, resolve: Resolve): boolean {
  if (!range) return true;
  const from = range.from === undefined ? undefined : resolve(range.from);
  const to = range.to === undefined ? undefined : resolve(range.to);
  return (from === undefined || day >= from) && (to === undefined || day < to);
}

/** The value of a field at `day`: plain values are timeless; a timeline gives the entry covering the day, else null. */
export function valueAt(value: unknown, day: number, resolve: Resolve): unknown {
  if (!isTimeline(value)) return value;
  const hit = value.timeline.filter((e) => inRange(rangeOf(e), day, resolve)).at(-1);
  return hit ? hit.value : null;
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
```

`packages/core/src/blocks.ts`:

```ts
import * as Y from 'yjs';
import { entityBody } from './entity.js';
import { ValidationError } from './schema.js';
import { inRange, isRange } from './time.js';
import type { Range, Resolve } from './time.js';

/** Top-level body blocks may carry a `when` range; outside it they are hidden at that date (features spec §T). */
const WHEN = 'when';

export function blockRange(block: Y.XmlElement): Range | undefined {
  const r: unknown = block.getAttribute(WHEN);
  return isRange(r) ? structuredClone(r) : undefined;
}

/** Dates a top-level block of an entity body; null makes it timeless again. */
export function setBlockRange(block: Y.XmlElement, range: Range | null): void {
  // XmlElement extends XmlFragment, so compare with the body itself to accept only top-level blocks
  if (block.doc === null || block.parent !== entityBody(block.doc)) {
    throw new ValidationError('Only top-level blocks of an entity body can be dated');
  }
  if (range === null) block.removeAttribute(WHEN);
  else if (!isRange(range)) throw new ValidationError('Not a valid date range');
  // Yjs XML attributes are typed as strings but store any JSON value
  else block.setAttribute(WHEN, structuredClone(range) as unknown as string);
}

/** The top-level blocks of an entity's body that are visible at `day`. */
export function visibleBlocks(doc: Y.Doc, day: number, resolve: Resolve): Y.XmlElement[] {
  return entityBody(doc)
    .toArray()
    .filter((b): b is Y.XmlElement => b instanceof Y.XmlElement && inRange(blockRange(b), day, resolve));
}
```

Apply to the existing core files:

```diff
diff --git a/packages/core/src/convert.ts b/packages/core/src/convert.ts
index 87c5339..e7f3ac0 100644
--- a/packages/core/src/convert.ts
+++ b/packages/core/src/convert.ts
@@ -1,6 +1,7 @@
 import { isWorldDate } from './dates.js';
 import type { WorldDate } from './dates.js';
 import type { FieldDef } from './schema.js';
+import { isTimeline } from './time.js';
 import { validateFieldValue } from './validate.js';
 
 export type Conversion = { ok: true; value: unknown } | { ok: false };
@@ -24,6 +25,15 @@ const toText = (v: unknown, dates?: DateText): string | undefined => {
  * and the caller keeps the original value and flags it (foundation spec §2).
  */
 export function convertValue(value: unknown, fromKind: FieldDef['kind'], to: FieldDef, dates?: DateText): Conversion {
+  if (isTimeline(value)) {
+    const timeline = [];
+    for (const e of value.timeline) {
+      const r = convertValue(e.value, fromKind, to, dates);
+      if (!r.ok || r.value === null) return { ok: false };
+      timeline.push({ ...e, value: r.value });
+    }
+    return { ok: true, value: { timeline } };
+  }
   if (value === null || value === undefined) return { ok: true, value: null };
   // link and image hold ids/hashes that mean nothing as other kinds, and vice versa
   if ((fromKind === 'link' || fromKind === 'image' || to.kind === 'link' || to.kind === 'image') && fromKind !== to.kind) {
diff --git a/packages/core/src/entity.ts b/packages/core/src/entity.ts
index 8fa531f..618ad6a 100644
--- a/packages/core/src/entity.ts
+++ b/packages/core/src/entity.ts
@@ -1,6 +1,8 @@
 import * as Y from 'yjs';
 import { ValidationError, newId } from './schema.js';
 import type { IndexEntry } from './schema.js';
+import { inRange, isRange, isTimeline, resolver, timelineIssues, valueAt } from './time.js';
+import type { Bound, Range, Resolve } from './time.js';
 import { getType } from './types.js';
 import { validateFieldValue } from './validate.js';
 
@@ -15,6 +17,7 @@ function readEntry(id: string, e: YMap): IndexEntry {
     name: e.get('name') as string,
     updated: e.get('updated') as number,
     owners: [...((e.get('owners') ?? []) as string[])],
+    ...(isRange(e.get('exists')) ? { exists: structuredClone(e.get('exists') as Range) } : {}),
   };
 }
 
@@ -22,6 +25,7 @@ export interface EntityMeta {
   id: string;
   typeId: string;
   name: string;
+  exists?: Range;
 }
 
 export function entityMeta(doc: Y.Doc): EntityMeta {
@@ -115,25 +119,56 @@ export function renameEntity(index: Y.Doc, doc: Y.Doc, name: string): void {
  * disagreeing with it. Storage/sync must call this whenever an entity doc changes. Returns whether it wrote.
  */
 export function syncEntry(index: Y.Doc, doc: Y.Doc): boolean {
-  const { id, typeId, name } = entityMeta(doc);
+  const { id, typeId, name, exists } = entityMeta(doc);
   const e = entriesOf(index).get(id);
-  if (!e || (e.get('name') === name && e.get('typeId') === typeId)) return false;
+  const sameExists = JSON.stringify(e?.get('exists') ?? null) === JSON.stringify(exists ?? null);
+  if (!e || (e.get('name') === name && e.get('typeId') === typeId && sameExists)) return false;
   index.transact(() => {
     if (e.get('name') !== name) e.set('name', name);
     if (e.get('typeId') !== typeId) e.set('typeId', typeId);
+    if (!sameExists) {
+      if (exists) e.set('exists', structuredClone(exists));
+      else e.delete('exists');
+    }
   });
   return true;
 }
 
+/**
+ * Sets when the entity exists in-world (null: timeless). Like the name, it lives in the entity doc and is mirrored
+ * in the index entry, so lists and event anchors resolve without loading every entity.
+ */
+export function setExistence(index: Y.Doc, doc: Y.Doc, range: Range | null): void {
+  if (range !== null && !isRange(range)) throw new ValidationError('Not a valid date range');
+  const { id } = entityMeta(doc);
+  if (!entriesOf(index).get(id)) throw new ValidationError(`Entity not in index: ${id}`);
+  const meta = doc.getMap<unknown>('meta');
+  if (range) meta.set('exists', structuredClone(range));
+  else meta.delete('exists');
+  syncEntry(index, doc);
+  touch(index, id);
+}
+
+/** Ends an ongoing existence (an event concluding, a character dying) at `at`. */
+export function endExistence(index: Y.Doc, doc: Y.Doc, at: Bound): void {
+  setExistence(index, doc, { ...entityMeta(doc).exists, to: at });
+}
+
+/** Whether an index entry exists at `day`; timeless entries always do. */
+export function existsAt(entry: IndexEntry, day: number, resolve: Resolve): boolean {
+  return inRange(entry.exists, day, resolve);
+}
+
 export function setField(index: Y.Doc, doc: Y.Doc, fieldId: string, value: unknown): void {
   const { id, typeId } = entityMeta(doc);
   const field = getType(index, typeId)?.fields.find((f) => f.id === fieldId);
   if (!field) throw new ValidationError(`Unknown field: ${fieldId}`);
   const err = validateFieldValue(field, value);
   if (err) throw new ValidationError(`${field.label} ${err}`);
-  if (field.kind === 'link' && Array.isArray(value)) {
+  const targets = isTimeline(value) ? value.timeline.flatMap((e) => e.value as string[]) : value;
+  if (field.kind === 'link' && Array.isArray(targets)) {
     const allowed = field.options.allowedTypes ?? [];
-    for (const target of value as string[]) {
+    for (const target of targets as string[]) {
       const t = getEntry(index, target);
       if (!t) throw new ValidationError(`${field.label}: unknown entity ${target}`);
       if (allowed.length && !allowed.includes(t.typeId)) {
@@ -144,7 +179,7 @@ export function setField(index: Y.Doc, doc: Y.Doc, fieldId: string, value: unkno
   doc.transact(() => {
     const values = doc.getMap<unknown>('fields');
     if (value === null) values.delete(fieldId);
-    else values.set(fieldId, Array.isArray(value) ? [...(value as unknown[])] : value);
+    else values.set(fieldId, structuredClone(value));
     doc.getMap('attention').delete(fieldId);
   });
   touch(index, id);
@@ -154,6 +189,12 @@ export function getFieldValues(doc: Y.Doc): Record<string, unknown> {
   return structuredClone(doc.getMap('fields').toJSON()); // toJSON hands out the stored arrays themselves
 }
 
+/** Every field's value as it was at `day`: timelines resolve to the entry covering that day (null if none). */
+export function fieldValuesAt(index: Y.Doc, doc: Y.Doc, day: number): Record<string, unknown> {
+  const resolve = resolver(index);
+  return Object.fromEntries(Object.entries(getFieldValues(doc)).map(([k, v]) => [k, valueAt(v, day, resolve)]));
+}
+
 /** Values whose field definition was removed from the type. */
 export function orphanFields(index: Y.Doc, doc: Y.Doc): Record<string, unknown> {
   const known = new Set(getType(index, entityMeta(doc).typeId)?.fields.map((f) => f.id) ?? []);
@@ -166,9 +207,16 @@ export function orphanFields(index: Y.Doc, doc: Y.Doc): Record<string, unknown>
  */
 export function attentionFields(index: Y.Doc, doc: Y.Doc): Record<string, string> {
   const values = getFieldValues(doc);
+  const resolve = resolver(index);
   const out: Record<string, string> = {};
   for (const f of getType(index, entityMeta(doc).typeId)?.fields ?? []) {
-    if (f.id in values && validateFieldValue(f, values[f.id]) !== null) out[f.id] = `Value does not match field kind ${f.kind}`;
+    const v = values[f.id];
+    if (!(f.id in values)) continue;
+    if (validateFieldValue(f, v) !== null) out[f.id] = `Value does not match field kind ${f.kind}`;
+    else if (isTimeline(v)) {
+      const issues = timelineIssues(v, resolve);
+      if (issues.length) out[f.id] = `Timeline: ${issues.join('; ')}`;
+    }
   }
   return { ...out, ...(doc.getMap('attention').toJSON() as Record<string, string>) };
 }
diff --git a/packages/core/src/links.ts b/packages/core/src/links.ts
index bc2d8a4..b91734d 100644
--- a/packages/core/src/links.ts
+++ b/packages/core/src/links.ts
@@ -1,5 +1,7 @@
 import * as Y from 'yjs';
 import { entityBody, entityMeta } from './entity.js';
+import { blockRange } from './blocks.js';
+import { anchorsOf, isTimeline, rangeOf } from './time.js';
 import { getType } from './types.js';
 
 /** Every entity this one points at: `link` field values plus body mentions. Backlinks are derived from this by storage. */
@@ -10,7 +12,9 @@ export function extractLinks(index: Y.Doc, doc: Y.Doc): string[] {
   for (const f of getType(index, typeId)?.fields ?? []) {
     if (f.kind !== 'link') continue;
     const v = values.get(f.id);
-    if (Array.isArray(v)) for (const t of v) if (typeof t === 'string') out.add(t);
+    // backlinks span all time, so every entry of a timeline counts
+    const lists = isTimeline(v) ? v.timeline.map((e) => e.value) : [v];
+    for (const list of lists) if (Array.isArray(list)) for (const t of list) if (typeof t === 'string') out.add(t);
   }
   const walk = (node: Y.XmlFragment | Y.XmlElement): void => {
     for (const child of node.toArray()) {
@@ -26,3 +30,30 @@ export function extractLinks(index: Y.Doc, doc: Y.Doc): string[] {
   out.delete(id);
   return [...out];
 }
+
+/** Where an entity is anchored to an event: its existence, a field's timeline entry, or a dated body block. */
+export interface Anchor {
+  event: string;
+  where: 'exists' | 'block' | { field: string };
+}
+
+/** Every event this entity's facts are anchored to, so an Event page can list the changes it caused. */
+export function extractAnchors(index: Y.Doc, doc: Y.Doc): Anchor[] {
+  const { typeId, exists } = entityMeta(doc);
+  const out: Anchor[] = anchorsOf(exists).map((event) => ({ event, where: 'exists' as const }));
+  const values = doc.getMap<unknown>('fields');
+  for (const f of getType(index, typeId)?.fields ?? []) {
+    const v = values.get(f.id);
+    if (!isTimeline(v)) continue;
+    for (const e of v.timeline) for (const event of anchorsOf(rangeOf(e))) out.push({ event, where: { field: f.id } });
+  }
+  for (const b of entityBody(doc).toArray()) {
+    if (b instanceof Y.XmlElement) for (const event of anchorsOf(blockRange(b))) out.push({ event, where: 'block' });
+  }
+  // a change recorded at an event anchors both the old value's end and the new value's start: list it once
+  const seen = new Set<string>();
+  return out.filter((a) => {
+    const key = JSON.stringify(a);
+    return !seen.has(key) && !!seen.add(key);
+  });
+}
diff --git a/packages/core/src/schema.ts b/packages/core/src/schema.ts
index 6659e70..70b319e 100644
--- a/packages/core/src/schema.ts
+++ b/packages/core/src/schema.ts
@@ -1,4 +1,5 @@
 import { v7 } from 'uuid';
+import type { Range } from './time.js';
 
 /** Bump when the on-disk/Yjs layout changes; newer worlds open read-only in older apps. */
 export const SCHEMA_VERSION = 1;
@@ -42,6 +43,8 @@ export interface IndexEntry {
   name: string;
   updated: number;
   owners: string[];
+  /** When the entity exists in-world (born → died, founded → dissolved, an event's span). Absent: timeless. */
+  exists?: Range;
 }
 
 export type NewFieldDef = Omit<FieldDef, 'id' | 'options' | 'gmOnly'> & Partial<Pick<FieldDef, 'options' | 'gmOnly'>>;
diff --git a/packages/core/src/templates.ts b/packages/core/src/templates.ts
index f8de87e..49a9442 100644
--- a/packages/core/src/templates.ts
+++ b/packages/core/src/templates.ts
@@ -10,7 +10,6 @@ export const DEFAULT_TEMPLATES: readonly NewTypeDef[] = [
       { label: 'Title', kind: 'text' },
       { label: 'Faction', kind: 'link', options: { many: true } },
       { label: 'Home', kind: 'link' },
-      { label: 'Born', kind: 'date' },
       { label: 'Status', kind: 'select', options: { choices: ['Alive', 'Dead', 'Unknown'] } },
     ],
   },
@@ -44,7 +43,6 @@ export const DEFAULT_TEMPLATES: readonly NewTypeDef[] = [
   {
     name: 'Event', icon: 'calendar', color: '#7a4a8c',
     fields: [
-      { label: 'Date', kind: 'date' },
       { label: 'Location', kind: 'link' },
       { label: 'Participants', kind: 'link', options: { many: true } },
     ],
diff --git a/packages/core/src/validate.ts b/packages/core/src/validate.ts
index 4ff7497..d7c07e3 100644
--- a/packages/core/src/validate.ts
+++ b/packages/core/src/validate.ts
@@ -1,11 +1,26 @@
 import { isWorldDate } from './dates.js';
 import type { FieldDef } from './schema.js';
+import { isTimeline } from './time.js';
 
 const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
 
-/** Returns an error message, or null when `value` is valid for `field`. `null` always clears a field. */
+/**
+ * Returns an error message, or null when `value` is valid for `field`. `null` always clears a field.
+ * Any field may instead hold a timeline (features spec §T); every entry's value must then be valid and non-empty.
+ */
 export function validateFieldValue(field: FieldDef, value: unknown): string | null {
   if (value === null) return null;
+  if (isTimeline(value)) {
+    for (const e of value.timeline) {
+      const err = e.value === null ? 'timeline values cannot be empty' : validatePlain(field, e.value);
+      if (err) return err;
+    }
+    return null;
+  }
+  return validatePlain(field, value);
+}
+
+function validatePlain(field: FieldDef, value: unknown): string | null {
   switch (field.kind) {
     case 'text':
       return typeof value === 'string' ? null : 'must be text';
```

Set `packages/core/src/index.ts` to:

```ts
export * from './schema.js';
export * from './world.js';
export * from './validate.js';
export * from './convert.js';
export * from './types.js';
export * from './entity.js';
export * from './links.js';
export * from './templates.js';
export * from './dates.js';
export * from './calendar.js';
export * from './parse-date.js';
export * from './calendars.js';
export * from './time.js';
export * from './blocks.js';
```

- [ ] **Step 4: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` **239 passed** (224 + 15); `@worldstack/storage` **68 passed**.

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): dated facts: ranges, timelines, existence, event anchors, dated blocks"
```

---

### Task 2: Recording, correcting and ending changes

**Files:**
- Create: `packages/core/src/changes.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/changes.test.ts`

Includes the end-to-end "war" example from the spec discussion: an ongoing siege, a ruler change anchored to its start, the GM moving the siege, then ending it.

- [ ] **Step 1: Write the failing test**

`packages/core/test/changes.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import {
  ValidationError, correctAt, endExistence, endValueAt, existsAt, extractAnchors, extractLinks, fieldValuesAt, getEntry, getFieldValues, recordChange, resolver, setExistence, setField,
} from '../src/index.js';
import { d, world } from './time-fixtures.js';

describe('recording changes', () => {
  it('turns a timeless value into history at the change date', () => {
    const { index, highmoor, ruler, varn, hale } = world();
    setField(index, highmoor.doc, ruler, [varn]);
    recordChange(index, highmoor.doc, ruler, [hale], d(412));
    expect(getFieldValues(highmoor.doc)[ruler]).toEqual({ timeline: [{ to: d(412), value: [varn] }, { from: d(412), value: [hale] }] });
  });

  it('starts a value at the change date when the field was empty', () => {
    const { index, highmoor, status } = world();
    recordChange(index, highmoor.doc, status, 'Besieged', d(412));
    expect(fieldValuesAt(index, highmoor.doc, 411)[status]).toBeNull();
    expect(fieldValuesAt(index, highmoor.doc, 412)[status]).toBe('Besieged');
  });

  it('splits the covering value and keeps later history', () => {
    const { index, highmoor, population } = world();
    setField(index, highmoor.doc, population, { timeline: [{ to: d(100), value: 500 }, { from: d(100), value: 900 }] });
    recordChange(index, highmoor.doc, population, 300, d(50));
    expect(getFieldValues(highmoor.doc)[population]).toEqual({
      timeline: [{ to: d(50), value: 500 }, { from: d(50), to: d(100), value: 300 }, { from: d(100), value: 900 }],
    });
  });

  it('replaces a change made on the same day, and fills gaps up to the next value', () => {
    const { index, highmoor, population } = world();
    setField(index, highmoor.doc, population, { timeline: [{ to: d(10), value: 1 }, { from: d(20), value: 3 }] });
    recordChange(index, highmoor.doc, population, 2, d(15));
    expect(getFieldValues(highmoor.doc)[population]).toEqual({
      timeline: [{ to: d(10), value: 1 }, { from: d(15), to: d(20), value: 2 }, { from: d(20), value: 3 }],
    });
    recordChange(index, highmoor.doc, population, 4, d(15));
    expect(fieldValuesAt(index, highmoor.doc, 16)[population]).toBe(4);
  });

  it('refuses changes at an undated event and non-plain values', () => {
    const { index, highmoor, status, siege } = world();
    expect(() => recordChange(index, highmoor.doc, status, 'x', { event: siege.entry.id, edge: 'start' })).toThrow('no date');
    expect(() => recordChange(index, highmoor.doc, status, null, d(1))).toThrow(ValidationError);
  });
});

describe('the war example: anchored, ongoing, then ended', () => {
  it('moves anchored changes with their event and ends cleanly', () => {
    const { index, highmoor, ruler, varn, hale, siege } = world();
    setField(index, highmoor.doc, ruler, [varn]);
    setExistence(index, siege.doc, { from: d(412) }); // an Event created at the viewing date: ongoing
    const siegeStart = { event: siege.entry.id, edge: 'start' as const };
    recordChange(index, highmoor.doc, ruler, [hale], siegeStart); // "Caused by: Siege of Highmoor"
    expect(fieldValuesAt(index, highmoor.doc, 411)[ruler]).toEqual([varn]);
    expect(fieldValuesAt(index, highmoor.doc, 412)[ruler]).toEqual([hale]);
    expect(extractAnchors(index, highmoor.doc)).toEqual([{ event: siege.entry.id, where: { field: ruler } }]);

    setExistence(index, siege.doc, { from: d(420) }); // the GM moves the siege
    expect(fieldValuesAt(index, highmoor.doc, 415)[ruler]).toEqual([varn]);
    expect(fieldValuesAt(index, highmoor.doc, 420)[ruler]).toEqual([hale]);

    endExistence(index, siege.doc, d(425)); // "End"
    const resolve = resolver(index);
    expect(existsAt(getEntry(index, siege.entry.id)!, 424, resolve)).toBe(true);
    expect(existsAt(getEntry(index, siege.entry.id)!, 425, resolve)).toBe(false);
    expect(extractLinks(index, highmoor.doc).sort()).toEqual([hale, varn].sort()); // backlinks span all time
  });
});

describe('corrections and ending values', () => {
  it('corrects only the entry covering the viewed day', () => {
    const { index, highmoor, population } = world();
    setField(index, highmoor.doc, population, { timeline: [{ to: d(10), value: 500 }, { from: d(10), value: 120 }] });
    correctAt(index, highmoor.doc, population, 130, 15);
    expect(fieldValuesAt(index, highmoor.doc, 5)[population]).toBe(500);
    expect(fieldValuesAt(index, highmoor.doc, 15)[population]).toBe(130);
    correctAt(index, highmoor.doc, population, 50, 0); // day 0 falls in the first entry
    expect(fieldValuesAt(index, highmoor.doc, 5)[population]).toBe(50);
  });

  it('replaces timeless values for all time, and refuses days with no value', () => {
    const { index, highmoor, status, population } = world();
    correctAt(index, highmoor.doc, status, 'Ruined', 999);
    expect(getFieldValues(highmoor.doc)[status]).toBe('Ruined');
    setField(index, highmoor.doc, population, { timeline: [{ from: d(10), value: 1 }] });
    expect(() => correctAt(index, highmoor.doc, population, 2, 5)).toThrow('record a change');
  });

  it('ends the covering value, clearing the field when nothing is left', () => {
    const { index, highmoor, status } = world();
    setField(index, highmoor.doc, status, 'Besieged');
    endValueAt(index, highmoor.doc, status, d(420));
    expect(getFieldValues(highmoor.doc)[status]).toEqual({ timeline: [{ to: d(420), value: 'Besieged' }] });
    expect(fieldValuesAt(index, highmoor.doc, 421)[status]).toBeNull();
    recordChange(index, highmoor.doc, status, 'Rebuilt', d(430));
    endValueAt(index, highmoor.doc, status, d(430)); // ending on its first day removes it
    expect(getFieldValues(highmoor.doc)[status]).toEqual({ timeline: [{ to: d(420), value: 'Besieged' }] });
    expect(() => endValueAt(index, highmoor.doc, status, d(425))).toThrow('No value');
  });
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm --filter @worldstack/core exec vitest run test/changes.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`packages/core/src/changes.ts`:

```ts
import type * as Y from 'yjs';
import { getFieldValues, setField } from './entity.js';
import { ValidationError } from './schema.js';
import { inRange, isTimeline, rangeOf, resolver } from './time.js';
import type { Bound, Resolve, TimelineEntry } from './time.js';

function dayOf(resolve: Resolve, at: Bound): number {
  const day = resolve(at);
  if (day === undefined) throw new ValidationError('That event has no date yet');
  return day;
}

const start = (e: TimelineEntry, resolve: Resolve) => (e.from === undefined ? -Infinity : resolve(e.from) ?? -Infinity);

/**
 * "Changed in-world": the field takes `value` from `at` on. The value covering `at` ends there; the new value
 * runs until that value's old end (or the next value's start), so later history is kept (features spec §T).
 */
export function recordChange(index: Y.Doc, doc: Y.Doc, fieldId: string, value: unknown, at: Bound): void {
  if (value === null || isTimeline(value)) throw new ValidationError('Record a single new value');
  const resolve = resolver(index);
  const day = dayOf(resolve, at);
  const current = getFieldValues(doc)[fieldId];
  let timeline: TimelineEntry[];
  if (current === undefined) {
    timeline = [{ from: at, value }];
  } else if (!isTimeline(current)) {
    timeline = [{ to: at, value: current }, { from: at, value }];
  } else {
    timeline = [...current.timeline];
    const i = timeline.findIndex((e) => inRange(rangeOf(e), day, resolve));
    if (i >= 0) {
      const covering = timeline[i]!;
      if (start(covering, resolve) === day) {
        timeline[i] = { ...covering, value }; // changing again on the same day replaces that change
      } else {
        const after: TimelineEntry = { from: at, value };
        if (covering.to !== undefined) after.to = covering.to;
        timeline.splice(i, 1, { ...rangeOf(covering), to: at, value: covering.value }, after);
      }
    } else {
      const next = timeline.filter((e) => start(e, resolve) > day).sort((a, b) => start(a, resolve) - start(b, resolve))[0];
      const added: TimelineEntry = { from: at, value };
      if (next?.from !== undefined) added.to = next.from;
      timeline.push(added);
    }
    timeline.sort((a, b) => start(a, resolve) - start(b, resolve));
  }
  setField(index, doc, fieldId, { timeline });
}

/**
 * A plain edit while viewing `day`: a timeless value is replaced for all time; in a timeline only the entry
 * covering `day` changes. Throws if the field has no value at that day (record a change instead).
 */
export function correctAt(index: Y.Doc, doc: Y.Doc, fieldId: string, value: unknown, day: number): void {
  const current = getFieldValues(doc)[fieldId];
  if (!isTimeline(current)) return setField(index, doc, fieldId, value);
  if (value === null || isTimeline(value)) throw new ValidationError('Correct one value at a time');
  const resolve = resolver(index);
  const i = current.timeline.findLastIndex((e) => inRange(rangeOf(e), day, resolve));
  if (i < 0) throw new ValidationError('No value at this date; record a change instead');
  const timeline = current.timeline.map((e, j) => (j === i ? { ...e, value } : e));
  setField(index, doc, fieldId, { timeline });
}

/** "End": the value covering `at` stops there and nothing replaces it. */
export function endValueAt(index: Y.Doc, doc: Y.Doc, fieldId: string, at: Bound): void {
  const resolve = resolver(index);
  const day = dayOf(resolve, at);
  const current = getFieldValues(doc)[fieldId];
  if (current === undefined) throw new ValidationError('Nothing to end');
  const timeline = isTimeline(current) ? [...current.timeline] : [{ value: current }];
  const i = timeline.findLastIndex((e) => inRange(rangeOf(e), day, resolve));
  if (i < 0) throw new ValidationError('No value at this date');
  if (start(timeline[i]!, resolve) === day) timeline.splice(i, 1);
  else timeline[i] = { ...timeline[i]!, to: at };
  setField(index, doc, fieldId, timeline.length ? { timeline } : null);
}
```

Set `packages/core/src/index.ts` to:

```ts
export * from './schema.js';
export * from './world.js';
export * from './validate.js';
export * from './convert.js';
export * from './types.js';
export * from './entity.js';
export * from './links.js';
export * from './templates.js';
export * from './dates.js';
export * from './calendar.js';
export * from './parse-date.js';
export * from './calendars.js';
export * from './time.js';
export * from './changes.js';
export * from './blocks.js';
```

- [ ] **Step 4: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` **248 passed**.

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): record, correct and end changes over in-world time"
```

---

### Task 3: Storage — search at the campaign date and changes caused

**Files:**
- Modify: `packages/storage/src/migrate.ts`, `packages/storage/src/queue.ts`, `packages/storage/src/text.ts`, `packages/storage/src/indexer.ts`, `packages/storage/src/world-store.ts`
- Modify: `packages/storage/test/queue.test.ts`
- Test: `packages/storage/test/time.test.ts`

`Queue.idle()`/`flush()` now also wait for tasks queued *by* running tasks: moving an event queues a lookup of its anchored entities, which queues their reindexes; without this, a search right after the move could run before those reindexes.

- [ ] **Step 1: Write the failing tests**

Apply to `packages/storage/test/queue.test.ts`:

```diff
diff --git a/packages/storage/test/queue.test.ts b/packages/storage/test/queue.test.ts
index 1d16c13..e41ab50 100644
--- a/packages/storage/test/queue.test.ts
+++ b/packages/storage/test/queue.test.ts
@@ -44,4 +44,18 @@ describe('Queue', () => {
     expect(done).toBe(true);
     await expect(q.flush()).rejects.toThrow('boom');
   });
+
+  it('idle and flush also wait for tasks queued by running tasks', async () => {
+    const q = new Queue();
+    const seen: string[] = [];
+    q.push(async () => {
+      seen.push('outer');
+      q.push(async () => {
+        await new Promise((r) => setTimeout(r, 5));
+        seen.push('inner');
+      });
+    });
+    await q.idle();
+    expect(seen).toEqual(['outer', 'inner']);
+  });
 });
```

`packages/storage/test/time.test.ts`:

```ts
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  CALENDAR_TEMPLATES, addCalendar, addType, entityBody, entityMeta, recordChange, setBlockRange, setCampaignDate,
  setExistence, setField,
} from '@worldstack/core';
import type { WorldDate } from '@worldstack/core';
import { WorldStore } from '../src/index.js';
import { nodePlatform } from '../src/node.js';
import { tempDir } from './helpers.js';

const d = (day: number): WorldDate => ({ day, precision: 'day', circa: false });

async function warWorld(dir?: string) {
  const world = await WorldStore.create(dir ?? (await tempDir()), { name: 'Ashfall' }, nodePlatform);
  const event = addType(world.index, { name: 'Event', icon: '', color: '', fields: [] });
  const place = addType(world.index, { name: 'Location', icon: '', color: '', fields: [{ label: 'Status', kind: 'text' }] });
  const status = place.fields[0]!.id;
  const siege = await world.createEntity(event.id, 'Siege of Highmoor');
  const siegeId = entityMeta(siege).id;
  setExistence(world.index, siege, { from: d(412) });
  const highmoor = await world.createEntity(place.id, 'Highmoor');
  setField(world.index, highmoor, status, 'Peaceful market town');
  recordChange(world.index, highmoor, status, 'Besieged fortress', { event: siegeId, edge: 'start' });
  return { world, siege, siegeId, highmoor, highmoorId: entityMeta(highmoor).id, status };
}

const names = async (world: WorldStore, q: string) => (await world.search(q)).map((h) => h.name);

describe('search as of the campaign date', () => {
  it('without a campaign date finds every dated value', async () => {
    const { world } = await warWorld();
    expect(await names(world, 'peaceful')).toEqual(['Highmoor']);
    expect(await names(world, 'besieged')).toEqual(['Highmoor']);
    await world.close();
  });

  it('finds only what is true at the campaign date, and follows it when it moves', async () => {
    const { world } = await warWorld();
    setCampaignDate(world.index, d(400));
    expect(await names(world, 'peaceful')).toEqual(['Highmoor']);
    expect(await names(world, 'besieged')).toEqual([]);
    setCampaignDate(world.index, d(413));
    expect(await names(world, 'peaceful')).toEqual([]);
    expect(await names(world, 'besieged')).toEqual(['Highmoor']);
    await world.close();
  });

  it('follows an event when the GM moves it', async () => {
    const { world, siege } = await warWorld();
    setCampaignDate(world.index, d(413));
    expect(await names(world, 'besieged')).toEqual(['Highmoor']);
    setExistence(world.index, siege, { from: d(420) });
    expect(await names(world, 'besieged')).toEqual([]);
    expect(await names(world, 'peaceful')).toEqual(['Highmoor']);
    await world.close();
  });

  it('indexes only body blocks visible at the campaign date', async () => {
    const { world, highmoor, siegeId } = await warWorld();
    const before = new Y.XmlElement('paragraph');
    before.insert(0, [new Y.XmlText('Orchards line the river')]);
    const after = new Y.XmlElement('paragraph');
    after.insert(0, [new Y.XmlText('Smoke rises over the walls')]);
    entityBody(highmoor).insert(0, [before, after]);
    setBlockRange(before, { to: { event: siegeId, edge: 'start' } });
    setBlockRange(after, { from: { event: siegeId, edge: 'start' } });
    setCampaignDate(world.index, d(413));
    expect(await names(world, 'orchards')).toEqual([]);
    expect(await names(world, 'smoke')).toEqual(['Highmoor']);
    await world.close();
  });

  it('finds dates written in the default calendar', async () => {
    const { world } = await warWorld();
    addCalendar(world.index, CALENDAR_TEMPLATES[2]!); // 360-day years, epoch 0: day 412 is in year 2
    const t = addType(world.index, { name: 'Ruin', icon: '', color: '', fields: [{ label: 'Fell', kind: 'date' }] });
    const ruin = await world.createEntity(t.id, 'Old Keep');
    setField(world.index, ruin, t.fields[0]!.id, { day: 360 * 99, precision: 'year', circa: false });
    expect(await names(world, '100')).toEqual(['Old Keep']);
    expect(await names(world, '23rd month 2')).toEqual(['Siege of Highmoor']); // its start: day 412 = 23rd of Month 2, year 2
    await world.close();
  });
});

describe('changes caused by an event', () => {
  it('lists anchored facts, and forgets them when they are no longer anchored', async () => {
    const { world, siegeId, highmoor, highmoorId, status } = await warWorld();
    expect(await world.causedBy(siegeId)).toEqual([{ id: highmoorId, where: { field: status } }]);
    setField(world.index, highmoor, status, 'Rebuilt');
    expect(await world.causedBy(siegeId)).toEqual([]);
    setExistence(world.index, highmoor, { from: { event: siegeId, edge: 'end' } });
    expect(await world.causedBy(siegeId)).toEqual([{ id: highmoorId, where: 'exists' }]);
    await world.close();
  });

  it('is rebuilt for worlds saved before the anchors table existed', async () => {
    const dir = await tempDir();
    const { world, siegeId, highmoorId, status } = await warWorld(dir);
    await world.close();
    const db = await nodePlatform.openDb(join(dir, '.worldstack', 'world.sqlite'));
    await db.exec('DROP TABLE anchors');
    await db.exec('PRAGMA user_version = 1');
    await db.close();
    const again = await WorldStore.open(dir, nodePlatform, { snapshotOnOpen: false });
    expect(await again.causedBy(siegeId)).toEqual([{ id: highmoorId, where: { field: status } }]);
    await again.close();
  });
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm --filter @worldstack/storage exec vitest run test/time.test.ts test/queue.test.ts`

Expected: FAIL — `causedBy` doesn't exist, search ignores the campaign date, and the nested-task queue test fails.

- [ ] **Step 3: Implement**

Apply:

```diff
diff --git a/packages/storage/src/indexer.ts b/packages/storage/src/indexer.ts
index dafc3c7..e033e98 100644
--- a/packages/storage/src/indexer.ts
+++ b/packages/storage/src/indexer.ts
@@ -1,16 +1,27 @@
 import type * as Y from 'yjs';
-import { entityMeta, extractLinks, getEntry } from '@worldstack/core';
+import { entityMeta, extractAnchors, extractLinks, getEntry, listEntries } from '@worldstack/core';
+import type { Anchor } from '@worldstack/core';
 import type { Db } from './ports.js';
 import type { Queue } from './queue.js';
 import { ftsQuery, searchableText } from './text.js';
 
+/** An entity fact anchored to an event. */
+export interface CausedChange {
+  id: string;
+  where: Anchor['where'];
+}
+
+const placeOf = (where: Anchor['where']) => (typeof where === 'string' ? where : `field:${where.field}`);
+const whereOf = (place: string): Anchor['where'] =>
+  place.startsWith('field:') ? { field: place.slice(6) } : (place as 'exists' | 'block');
+
 export interface SearchHit {
   id: string;
   name: string;
   snippet: string;
 }
 
-/** Keeps the search and links tables in step with entity docs, and queries them. */
+/** Keeps the search, links and anchors tables in step with entity docs, and queries them. */
 export class Indexer {
   readonly #pending = new Set<string>();
   /** Entities whose search/link rows failed to update; reindexed again on `retry()`. */
@@ -55,6 +66,10 @@ export class Indexer {
             await this.db.exec('BEGIN');
             await this.db.run('DELETE FROM links WHERE src = ?', [id]);
             for (const dst of extractLinks(this.index, doc)) await this.db.run('INSERT INTO links (src, dst) VALUES (?, ?)', [id, dst]);
+            await this.db.run('DELETE FROM anchors WHERE src = ?', [id]);
+            for (const a of extractAnchors(this.index, doc)) {
+              await this.db.run('INSERT INTO anchors (event, src, place) VALUES (?, ?, ?)', [a.event, id, placeOf(a.where)]);
+            }
             await this.db.run('DELETE FROM search WHERE id = ?', [id]);
             await this.db.run('INSERT INTO search (id, name, body) VALUES (?, ?, ?)', [id, name, searchableText(this.index, doc)]);
             await this.db.exec('COMMIT');
@@ -69,6 +84,26 @@ export class Indexer {
     });
   }
 
+  /** Reindexes every entity in the index (the campaign date moved, or derived tables were added). */
+  scheduleAll(): void {
+    for (const e of listEntries(this.index)) this.schedule(e.id);
+  }
+
+  /** Reindexes every entity with facts anchored to `event` (its dates moved, so their values at a date did too). */
+  scheduleAnchoredTo(event: string): void {
+    this.queue.push(async () => {
+      const rows = await this.db.all<{ src: string }>('SELECT DISTINCT src FROM anchors WHERE event = ?', [event]);
+      for (const r of rows) this.schedule(r.src);
+    });
+  }
+
+  /** Facts anchored to `event`, for its "Changes caused" list. */
+  async causedBy(event: string): Promise<CausedChange[]> {
+    await this.queue.idle();
+    const rows = await this.db.all<{ src: string; place: string }>('SELECT src, place FROM anchors WHERE event = ? ORDER BY src, place', [event]);
+    return rows.map((r) => ({ id: r.src, where: whereOf(r.place) }));
+  }
+
   /** Full-text search over names, text fields and bodies. Every word must match as a prefix. */
   async search(input: string, limit: number): Promise<SearchHit[]> {
     const q = ftsQuery(input);
diff --git a/packages/storage/src/migrate.ts b/packages/storage/src/migrate.ts
index ef333ae..ec509e4 100644
--- a/packages/storage/src/migrate.ts
+++ b/packages/storage/src/migrate.ts
@@ -2,7 +2,7 @@ import { StorageError } from './ports.js';
 import type { Db } from './ports.js';
 
 /** Bump with a new step below whenever the SQLite layout changes. */
-export const DB_VERSION = 1;
+export const DB_VERSION = 2;
 
 const V1 = `
 CREATE TABLE updates (id INTEGER PRIMARY KEY AUTOINCREMENT, doc TEXT NOT NULL, data BLOB NOT NULL);
@@ -14,6 +14,15 @@ CREATE TABLE trash (id TEXT PRIMARY KEY, type_id TEXT NOT NULL, name TEXT NOT NU
 CREATE TABLE assets (hash TEXT PRIMARY KEY, ext TEXT NOT NULL, size INTEGER NOT NULL);
 `;
 
+/** Which entity facts are anchored to which event (features spec §T: an Event lists the changes it caused). */
+const V2 = `
+CREATE TABLE anchors (event TEXT NOT NULL, src TEXT NOT NULL, place TEXT NOT NULL, PRIMARY KEY (event, src, place));
+CREATE INDEX anchors_src ON anchors (src);
+`;
+
+/** STEPS[v] upgrades layout v to v + 1. */
+const STEPS = [V1, V2];
+
 /** Holding the file lock is what makes the second open fail; engines report it as "database is locked" (SQLITE_BUSY). */
 const isLocked = (e: unknown) => /database is locked|SQLITE_BUSY/i.test(e instanceof Error ? e.message : String(e));
 
@@ -31,8 +40,9 @@ async function unlessLocked<T>(step: () => Promise<T>): Promise<T> {
  * Prepares a freshly opened connection and brings the layout up to DB_VERSION.
  * A layout from a newer DB_VERSION refuses to open at all; the read-only rule for newer worlds
  * applies to the Yjs schemaVersion (core's worldAccess), not to this SQLite layout.
+ * Returns the version the file had before (0 for a new file), so callers can rebuild derived tables.
  */
-export async function migrate(db: Db): Promise<void> {
+export async function migrate(db: Db): Promise<number> {
   const version = await unlessLocked(async () => {
     // One writer per world: the first read takes the file lock and keeps it until close, so another
     // app instance can't open the same world and diverge.
@@ -44,15 +54,16 @@ export async function migrate(db: Db): Promise<void> {
   // Switching to WAL needs the write lock, which another connection that read the file first may hold.
   await unlessLocked(() => db.exec('PRAGMA journal_mode = WAL'));
   await db.exec('PRAGMA synchronous = FULL'); // per connection: a commit is on disk before it returns
-  if (version < 1) {
+  for (let v = version; v < DB_VERSION; v++) {
     await db.exec('BEGIN');
     try {
-      await db.exec(V1);
-      await db.exec('PRAGMA user_version = 1');
+      await db.exec(STEPS[v]!);
+      await db.exec(`PRAGMA user_version = ${v + 1}`);
       await db.exec('COMMIT');
     } catch (e) {
-      await db.exec('ROLLBACK');
+      await db.exec('ROLLBACK').catch(() => {});
       throw e;
     }
   }
+  return version;
 }
diff --git a/packages/storage/src/queue.ts b/packages/storage/src/queue.ts
index 4937920..dc0dbb8 100644
--- a/packages/storage/src/queue.ts
+++ b/packages/storage/src/queue.ts
@@ -27,12 +27,17 @@ export class Queue {
    * Never await this inside a queued task: it waits for that task to finish, so it deadlocks.
    */
   async idle(): Promise<void> {
-    await this.#tail;
+    // a task may queue more tasks (e.g. reindex the entities anchored to a moved event): wait for those too
+    let tail: Promise<void>;
+    do {
+      tail = this.#tail;
+      await tail;
+    } while (tail !== this.#tail);
   }
 
   /** Resolves when every queued task has run; rejects with the first error since the last flush. */
   async flush(): Promise<void> {
-    await this.#tail;
+    await this.idle();
     const [first] = this.#errors.splice(0);
     if (first !== undefined) throw first;
   }
diff --git a/packages/storage/src/text.ts b/packages/storage/src/text.ts
index 6e909c5..878f43c 100644
--- a/packages/storage/src/text.ts
+++ b/packages/storage/src/text.ts
@@ -1,5 +1,8 @@
 import * as Y from 'yjs';
-import { entityBody, entityMeta, getFieldValues, getType } from '@worldstack/core';
+import {
+  campaignDate, defaultCalendar, entityBody, entityMeta, formatDate, getFieldValues, getType, isTimeline, isWorldDate,
+  resolver, valueAt, visibleBlocks,
+} from '@worldstack/core';
 
 /** Plain text of an XML fragment, blocks separated by newlines (for full-text search). */
 export function plainText(node: Y.XmlFragment | Y.XmlElement): string {
@@ -15,17 +18,32 @@ export function plainText(node: Y.XmlFragment | Y.XmlElement): string {
   return parts.join('\n');
 }
 
-/** Everything searchable in an entity besides its name: text-like field values and the body. */
+/**
+ * Everything searchable in an entity besides its name: text-like field values, dates (in the default calendar)
+ * and the body — as they are at the campaign date. Without a campaign date, every dated value is included.
+ */
 export function searchableText(index: Y.Doc, doc: Y.Doc): string {
   const values = getFieldValues(doc);
   const fields = getType(index, entityMeta(doc).typeId)?.fields ?? [];
+  const day = campaignDate(index)?.day;
+  const resolve = resolver(index);
+  const cal = defaultCalendar(index);
   const parts: string[] = [];
+  const add = (kind: string, v: unknown) => {
+    if ((kind === 'text' || kind === 'select') && typeof v === 'string') parts.push(v);
+    if (kind === 'list' && Array.isArray(v)) parts.push(v.join(', '));
+    if (kind === 'date' && isWorldDate(v) && cal) parts.push(formatDate(cal, v));
+  };
   for (const f of fields) {
     const v = values[f.id];
-    if ((f.kind === 'text' || f.kind === 'date' || f.kind === 'select') && typeof v === 'string') parts.push(v);
-    if (f.kind === 'list' && Array.isArray(v)) parts.push(v.join(', '));
+    if (day !== undefined) add(f.kind, valueAt(v, day, resolve));
+    else if (isTimeline(v)) for (const e of v.timeline) add(f.kind, e.value);
+    else add(f.kind, v);
   }
-  parts.push(plainText(entityBody(doc)));
+  const from = entityMeta(doc).exists?.from;
+  if (cal && isWorldDate(from)) parts.push(formatDate(cal, from));
+  if (day === undefined) parts.push(plainText(entityBody(doc)));
+  else for (const b of visibleBlocks(doc, day, resolve)) parts.push(plainText(b));
   return parts.join('\n');
 }
 
diff --git a/packages/storage/src/world-store.ts b/packages/storage/src/world-store.ts
index 99d0fc5..e00e691 100644
--- a/packages/storage/src/world-store.ts
+++ b/packages/storage/src/world-store.ts
@@ -6,14 +6,14 @@ import {
 import { Assets, copyAssets } from './assets.js';
 import { DocStore, FROM_STORAGE } from './docstore.js';
 import { Indexer } from './indexer.js';
-import type { SearchHit } from './indexer.js';
+import type { CausedChange, SearchHit } from './indexer.js';
 import { migrate } from './migrate.js';
 import { EntityLoadError, StorageError, join } from './ports.js';
 import type { Db, Platform } from './ports.js';
 import { Queue } from './queue.js';
 import { snapshotName, snapshotTime, snapshotsToKeep } from './snapshots.js';
 
-export type { SearchHit } from './indexer.js';
+export type { CausedChange, SearchHit } from './indexer.js';
 
 export interface TrashItem {
   id: string;
@@ -48,6 +48,8 @@ export class WorldStore {
   readonly #indexer: Indexer;
   readonly #assets: Assets;
   #closed = false;
+  /** Stops watching the index for changes that move facts in time. */
+  #unwatch: () => void = () => {};
 
   private constructor(
     readonly dir: string,
@@ -122,7 +124,7 @@ export class WorldStore {
     await platform.fs.mkdir(join(internal(dir), 'snapshots'));
     const db = await platform.openDb(join(internal(dir), 'world.sqlite'));
     try {
-      await migrate(db);
+      const previous = await migrate(db);
       let world: WorldStore | undefined;
       const queue = new Queue((e) => {
         if (world) world.#lastError = e;
@@ -141,6 +143,7 @@ export class WorldStore {
       const readonly = index.getMap('meta').has('id') && worldAccess(index) === 'readonly';
       const detach = readonly ? () => {} : store.attach(INDEX, index);
       world = new WorldStore(dir, index, platform, db, queue, store, detach);
+      if (!readonly) world.#watchTime(previous);
       return world;
     } catch (e) {
       await db.close().catch(() => {});
@@ -286,6 +289,41 @@ export class WorldStore {
     return this.#indexer.search(input, limit);
   }
 
+  /** Facts anchored to the event `id` ("Changes caused" on its page). */
+  async causedBy(id: string): Promise<CausedChange[]> {
+    this.#assertOpen();
+    return this.#indexer.causedBy(id);
+  }
+
+  /**
+   * Search shows the world at the campaign date, so moving that date, the calendar, or an event's dates changes
+   * what entities say there; keep the index in step. Worlds from before the anchors table get one full reindex.
+   */
+  #watchTime(previousDbVersion: number): void {
+    if (previousDbVersion > 0 && previousDbVersion < 2) this.#indexer.scheduleAll();
+    const meta = this.index.getMap('meta');
+    const onMeta = (e: Y.YMapEvent<unknown>) => {
+      if (e.keysChanged.has('campaignDate') || e.keysChanged.has('defaultCalendar')) this.#indexer.scheduleAll();
+    };
+    const calendars = this.index.getMap('calendars');
+    const onCalendars = () => this.#indexer.scheduleAll();
+    const entities = this.index.getMap('entities');
+    const onEntities = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
+      for (const e of events) {
+        const id = e.path[0];
+        if (typeof id === 'string' && e instanceof Y.YMapEvent && e.keysChanged.has('exists')) this.#indexer.scheduleAnchoredTo(id);
+      }
+    };
+    meta.observe(onMeta);
+    calendars.observe(onCalendars);
+    entities.observeDeep(onEntities);
+    this.#unwatch = () => {
+      meta.unobserve(onMeta);
+      calendars.unobserve(onCalendars);
+      entities.unobserveDeep(onEntities);
+    };
+  }
+
   /** Ids of entities that link to or mention `id`. */
   async backlinks(id: string): Promise<string[]> {
     this.#assertOpen();
@@ -417,6 +455,7 @@ export class WorldStore {
     try {
       for (const id of [...this.#docs.keys()]) this.releaseEntity(id);
       this.detachIndex();
+      this.#unwatch();
       this.#retry();
       await this.queue.flush();
     } finally {
```

- [ ] **Step 4: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` **248 passed**; `@worldstack/storage` **76 passed** (68 + 1 queue + 7 time).

- [ ] **Step 5: Commit**

```bash
git add packages/storage
git commit -m "feat(storage): search as of the campaign date, anchors table and changes caused"
```

---

## Done when

> Post-review fixes (see `git log` on `feat/plan-4-dated-facts`) changed this plan's code: trash removes anchors rows; `restoreEntry` keeps `exists`; a persistent `reindex_pending` marker (SQLite `meta` table, created in layout v2) makes the one-time full reindex durable, and unloadable entities don't block clearing it; chained anchors are followed with one recursive query and event trash/restore reindexes dependants; the visible entry at a day is the latest-starting one (`visibleEntryIndex`), shared by `valueAt`, `recordChange`, `correctAt`, `endValueAt`; full reindexes only when the campaign date or default calendar really changed (watching moved to `time-watch.ts`); `setField` clones then validates (uncopyable values are a ValidationError); empty timelines become null; same-value changes are no-ops; caps of 1000 timeline entries and 64 anchor hops; `existenceIssues` and `sameValue` are new exports. Final counts: core 265, storage 89.

- `pnpm typecheck && pnpm test` is clean: `@worldstack/core` 248 passed, `@worldstack/storage` 76 passed (265 / 89 after review fixes).
- CI is green on the PR.
