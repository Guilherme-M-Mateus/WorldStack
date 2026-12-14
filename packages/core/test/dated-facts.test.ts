import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  MAX_ANCHOR_HOPS, MAX_TIMELINE_ENTRIES, ValidationError, addType, attentionFields, blockRange, convertValue, createEntity,
  endExistence, entityBody, entityMeta, existenceIssues, existsAt, extractAnchors, fieldValuesAt, getEntry, getFieldValues,
  inRange, listEntries, recordChange, removeEntity, resolver, restoreEntry, setBlockRange, setExistence, setField, syncEntry,
  visibleBlocks,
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

  it('survives trash and restore of the entity', () => {
    const { index, siege } = world();
    setExistence(index, siege.doc, { from: d(412), to: d(415) });
    removeEntity(index, siege.entry.id);
    expect(restoreEntry(index, siege.doc).exists).toEqual({ from: d(412), to: d(415) });
    expect(resolver(index)({ event: siege.entry.id, edge: 'end' })).toBe(415);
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

describe('hardening', () => {
  it('keeps top-level text nodes of the body visible at every date (a)', () => {
    const { index, highmoor } = world();
    const loose = new Y.XmlText('Loose words');
    const dated = new Y.XmlElement('paragraph');
    entityBody(highmoor.doc).insert(0, [loose, dated]);
    setBlockRange(dated, { from: d(10) });
    expect(visibleBlocks(highmoor.doc, 5, resolver(index))).toEqual([loose]);
    expect(visibleBlocks(highmoor.doc, 15, resolver(index))).toEqual([loose, dated]);
  });

  it('mirrors only valid existence ranges into the index (b)', () => {
    const { index, siege } = world();
    const raw = () => index.getMap<Y.Map<unknown>>('entities').get(siege.entry.id)!.get('exists');
    setExistence(index, siege.doc, { from: d(7) });
    siege.doc.getMap('meta').set('exists', { from: 'garbage', evil: 1 }); // e.g. from a remote peer
    syncEntry(index, siege.doc);
    expect(raw()).toBeUndefined();
    expect(syncEntry(index, siege.doc)).toBe(false);
  });

  it('stores exactly the value it validated (c)', () => {
    const { index, highmoor, status } = world();
    let reads = 0;
    // a value that changes between reads: whatever is stored must be what was checked
    const entry = { get value() { return reads++ < 3 ? 'Fine' : 42; } };
    setField(index, highmoor.doc, status, { timeline: [entry] });
    expect(getFieldValues(highmoor.doc)[status]).toEqual({ timeline: [{ value: 'Fine' }] });
  });

  it('clears a field set to an empty timeline (d)', () => {
    const { index, highmoor, status } = world();
    setField(index, highmoor.doc, status, 'Ruined');
    setField(index, highmoor.doc, status, { timeline: [] });
    expect(getFieldValues(highmoor.doc)).not.toHaveProperty(status);
  });

  it('records no change to the value already shown at that day (e)', () => {
    const { index, highmoor, status, ruler, varn } = world();
    setField(index, highmoor.doc, status, 'Calm');
    recordChange(index, highmoor.doc, status, 'Calm', d(3));
    expect(getFieldValues(highmoor.doc)[status]).toBe('Calm');
    setField(index, highmoor.doc, ruler, { timeline: [{ to: d(10), value: [varn] }] });
    recordChange(index, highmoor.doc, ruler, [varn], d(5));
    expect(getFieldValues(highmoor.doc)[ruler]).toEqual({ timeline: [{ to: d(10), value: [varn] }] });
  });

  it('caps timelines and anchor chains (f)', () => {
    const { index, highmoor, population, event } = world();
    const entries = (n: number) => ({ timeline: Array.from({ length: n }, (_, i) => ({ from: d(i), to: d(i + 1), value: i })) });
    setField(index, highmoor.doc, population, entries(MAX_TIMELINE_ENTRIES));
    expect(() => setField(index, highmoor.doc, population, entries(MAX_TIMELINE_ENTRIES + 1))).toThrow(ValidationError);
    // a chain of events each starting when the next one does, the last on day 7
    const chain = (n: number) => {
      const docs = Array.from({ length: n }, (_, i) => createEntity(index, event.id, `E${i}`));
      docs.forEach((e, i) => setExistence(index, e.doc, { from: i + 1 < n ? { event: docs[i + 1]!.entry.id, edge: 'start' } : d(7) }));
      return { event: docs[0]!.entry.id, edge: 'start' as const };
    };
    expect(resolver(index)(chain(MAX_ANCHOR_HOPS))).toBe(7);
    expect(resolver(index)(chain(MAX_ANCHOR_HOPS + 1))).toBeUndefined();
  });

  it('flags problems with an entity\'s dates and its dated blocks (g)', () => {
    const { index, highmoor, siege } = world();
    expect(existenceIssues(index, highmoor.doc)).toEqual([]);
    expect(attentionFields(index, highmoor.doc)).not.toHaveProperty('exists');
    setExistence(index, highmoor.doc, { from: d(10), to: d(5) });
    const block = new Y.XmlElement('paragraph');
    entityBody(highmoor.doc).insert(0, [block]);
    setBlockRange(block, { from: { event: siege.entry.id, edge: 'start' } }); // the siege has no date
    expect(existenceIssues(index, highmoor.doc)).toEqual(['ends before it starts', 'a block: start refers to an event without a date']);
    expect(attentionFields(index, highmoor.doc).exists).toBe('Dates: ends before it starts; a block: start refers to an event without a date');
  });
});

describe('design decisions', () => {
  it('compares dates by day only: precision and circa do not widen or narrow a range', () => {
    const { index } = world();
    const year = { day: 360, precision: 'year' as const, circa: true }; // "circa year 2" still means day 360
    expect(inRange({ from: year }, 360, resolver(index))).toBe(true);
    expect(inRange({ from: year }, 359, resolver(index))).toBe(false);
  });

  it('accepts any entity as an anchor, not only Events (the UI offers Events)', () => {
    const { index, highmoor, varn } = world();
    setExistence(index, highmoor.doc, { from: d(30) }); // a Location
    const house = createEntity(index, getEntry(index, varn)!.typeId, 'House Orr');
    setExistence(index, house.doc, { from: { event: highmoor.entry.id, edge: 'start' } });
    expect(resolver(index)({ event: house.entry.id, edge: 'start' })).toBe(30);
  });

  it('lists anchors in GM-only fields too: the server must filter causedBy for players', () => {
    const { index, siege } = world();
    const t = addType(index, { name: 'Plot', icon: '', color: '', fields: [{ label: 'Secret', kind: 'text', gmOnly: true }] });
    const plot = createEntity(index, t.id, 'The Betrayal');
    setExistence(index, siege.doc, { from: d(412) });
    recordChange(index, plot.doc, t.fields[0]!.id, 'Varn opens the gate', { event: siege.entry.id, edge: 'start' });
    expect(extractAnchors(index, plot.doc)).toEqual([{ event: siege.entry.id, where: { field: t.fields[0]!.id } }]);
  });
});
