import { describe, expect, it } from 'vitest';
import { fromParts, formatDate, parseDate, yearStart } from '../src/index.js';
import type { CalendarDef } from '../src/index.js';
import { ashfall, date, longNight } from './calendar-fixtures.js';

describe('parseDate', () => {
  const at = (year: number, segment: number, day: number) => fromParts(ashfall, { year, segment, day });
  const now = date(at(412, 1, 30));

  it.each([
    ['3 Ashmonth 412', date(at(412, 1, 3))],
    ['3rd of Ashmonth 412 AS', date(at(412, 1, 3))],
    ['3rd of ashmonth, 412', date(at(412, 1, 3))],
    ['Ashmonth 412', date(at(412, 1, 1), 'month')],
    ['412', date(yearStart(ashfall, 412), 'year')],
    ['12 BS', date(yearStart(ashfall, -11), 'year')],
    ['Year 300, 1st of Frostmonth', date(at(300, 0, 1))],
    ['2 nameless days 412', date(at(412, 2, 2))],
    ['Midsummer 412', date(at(412, 4, 1))],
    ['c. 400', date(yearStart(ashfall, 400), 'year', true)],
    ['early 412', date(at(412, 0, 1), 'month', true)],
    ['late 412', date(at(412, 5, 1), 'month', true)],
  ])('reads %j', (input, expected) => {
    expect(parseDate(ashfall, input)).toEqual(expected);
  });

  it.each(['32 Ashmonth 412', 'Blahmonth 412', '3 412', 'yesterday-ish', '', '31 Bloomtide 5'])('refuses %j', (input) => {
    expect(parseDate(ashfall, input)).toBeUndefined();
  });

  it('reads input relative to now, and refuses it without a now', () => {
    expect(parseDate(ashfall, '+3 days', now)).toEqual(date(now.day + 3));
    expect(parseDate(ashfall, '-1 week', now)).toEqual(date(now.day - 5)); // 5-day weeks
    expect(parseDate(ashfall, 'yesterday', now)).toEqual(date(now.day - 1));
    expect(parseDate(ashfall, 'today', now)).toEqual(now);
    // 30 Ashmonth + 1 month skips the Nameless Days and lands in Bloomtide
    expect(parseDate(ashfall, '+1 month', now)).toEqual(date(at(412, 3, 30)));
    // + 3 months wraps the year; Frostmonth has 30 days
    expect(parseDate(ashfall, '+3 months', now)).toEqual(date(at(413, 0, 30)));
    expect(parseDate(ashfall, '+1 year', now)).toEqual(date(at(413, 1, 30)));
    expect(parseDate(ashfall, '+3 days')).toBeUndefined();
  });

  it('round-trips formatted dates', () => {
    for (let day = yearStart(ashfall, -3); day < yearStart(ashfall, 3); day += 7) {
      for (const precision of ['day', 'month', 'year'] as const) {
        const text = formatDate(ashfall, date(day, precision));
        const back = parseDate(ashfall, text)!;
        expect(formatDate(ashfall, back)).toBe(text);
      }
    }
  });

  it('reads day-count calendars', () => {
    expect(parseDate(longNight, 'Day 4312')).toEqual(date(100 + 4311));
    expect(parseDate(longNight, '4312')).toEqual(date(100 + 4311));
    expect(parseDate(longNight, 'Ashmonth 4')).toBeUndefined();
  });
});

describe('circa prefix', () => {
  const cold: CalendarDef = {
    ...ashfall,
    segments: [{ name: 'Candlemonth', days: 30 }, { name: 'Cold', days: 30 }, { name: 'Ash', days: 30 }],
  };
  const at = (year: number, segment: number, day: number) => fromParts(cold, { year, segment, day });

  it.each([
    ['Candlemonth 412', date(at(412, 0, 1), 'month')],
    ['3 Candlemonth 412', date(at(412, 0, 3))],
    ['Cold 412', date(at(412, 1, 1), 'month')],
    ['c. Cold 412', date(at(412, 1, 1), 'month', true)],
    ['c.400', date(yearStart(cold, 400), 'year', true)],
    ['ca. 400', date(yearStart(cold, 400), 'year', true)],
    ['ca.400', date(yearStart(cold, 400), 'year', true)],
    ['circa 400', date(yearStart(cold, 400), 'year', true)],
  ])('reads %j', (input, expected) => {
    expect(parseDate(cold, input)).toEqual(expected);
  });

  it('round-trips a month starting with "C"', () => {
    const d = date(at(412, 1, 1), 'month');
    expect(parseDate(cold, formatDate(cold, d))).toEqual(d);
  });

  it('reads day-count labels starting with "C"', () => {
    const cycle: CalendarDef = { ...longNight, dayLabel: 'Cycle' };
    expect(parseDate(cycle, 'Cycle 5')).toEqual(date(104));
    expect(parseDate(cycle, formatDate(cycle, date(104)))).toEqual(date(104));
    expect(parseDate(cycle, 'c. Cycle 5')).toEqual(date(104, 'day', true));
  });
});
