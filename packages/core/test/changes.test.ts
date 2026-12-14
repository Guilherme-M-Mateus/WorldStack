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

describe('overlapping entries', () => {
  const overlap = { timeline: [{ from: d(50), to: d(150), value: 'B' }, { from: d(0), to: d(100), value: 'A' }] };

  it('splits the entry visible at the change date, not the first one covering it', () => {
    const { index, highmoor, status } = world();
    setField(index, highmoor.doc, status, { timeline: [...overlap.timeline].reverse() }); // stored by start
    recordChange(index, highmoor.doc, status, 'C', d(60));
    const at = (day: number) => fieldValuesAt(index, highmoor.doc, day)[status];
    expect([at(10), at(55), at(60), at(120), at(150)]).toEqual(['A', 'B', 'C', 'C', null]);
  });

  it('corrects and ends the visible entry', () => {
    const { index, highmoor, status } = world();
    setField(index, highmoor.doc, status, overlap);
    correctAt(index, highmoor.doc, status, 'B2', 60);
    expect(fieldValuesAt(index, highmoor.doc, 60)[status]).toBe('B2');
    expect(fieldValuesAt(index, highmoor.doc, 10)[status]).toBe('A');
    endValueAt(index, highmoor.doc, status, d(70));
    expect(fieldValuesAt(index, highmoor.doc, 75)[status]).toBe('A'); // the overlapped value shows again
    expect(fieldValuesAt(index, highmoor.doc, 120)[status]).toBeNull();
  });

  it('show the most recent change after an event moves past a later one', () => {
    const { index, highmoor, status, siege } = world();
    setExistence(index, siege.doc, { from: d(10) });
    const siegeStart = { event: siege.entry.id, edge: 'start' as const };
    setField(index, highmoor.doc, status, { timeline: [{ from: siegeStart, value: 'Besieged' }, { from: d(20), value: 'Ruined' }] });
    expect(fieldValuesAt(index, highmoor.doc, 25)[status]).toBe('Ruined');
    setExistence(index, siege.doc, { from: d(30) });
    expect(fieldValuesAt(index, highmoor.doc, 25)[status]).toBe('Ruined');
    expect(fieldValuesAt(index, highmoor.doc, 35)[status]).toBe('Besieged');
    recordChange(index, highmoor.doc, status, 'Rebuilt', d(40)); // splits the visible Besieged, not Ruined
    expect(fieldValuesAt(index, highmoor.doc, 35)[status]).toBe('Besieged');
    expect(fieldValuesAt(index, highmoor.doc, 45)[status]).toBe('Rebuilt');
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
