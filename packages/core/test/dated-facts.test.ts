import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  ValidationError, attentionFields, blockRange, convertValue, endExistence, entityBody, entityMeta, existsAt, extractAnchors, getEntry, listEntries, removeEntity, resolver, restoreEntry, setBlockRange, setExistence, setField, syncEntry, visibleBlocks, fieldValuesAt,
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
