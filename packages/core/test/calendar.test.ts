import { describe, expect, it } from 'vitest';
import {
  CALENDAR_TEMPLATES, MAX_LEAP_CYCLE, ValidationError, formatDate, fromParts, moonPhase, toParts, validateCalendar, weekday,
  yearLength, yearStart,
} from '../src/index.js';
import type { CalendarDef } from '../src/index.js';
import { ashfall, date, earth, longNight } from './calendar-fixtures.js';

/** Absolute day for a proleptic Gregorian date via JS Date (day 0 = 1 January of year 1). */
function jsDay(year: number, month: number, day: number): number {
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(0, 0, 0, 0);
  const base = new Date(0);
  base.setUTCFullYear(1, 0, 1);
  base.setUTCHours(0, 0, 0, 0);
  return Math.round((d.getTime() - base.getTime()) / 86_400_000);
}

describe('validateCalendar', () => {
  it('accepts the templates and the test calendars', () => {
    for (const t of CALENDAR_TEMPLATES) expect(() => validateCalendar({ ...t, id: 'x' })).not.toThrow();
    expect(() => validateCalendar(ashfall)).not.toThrow();
    expect(() => validateCalendar(longNight)).not.toThrow();
  });

  it.each([
    ['a month with no days', { segments: [{ name: 'A', days: 0 }] }],
    ['duplicate month names', { segments: [{ name: 'A', days: 3 }, { name: 'a', days: 3 }] }],
    ['only intercalary days', { segments: [{ name: 'A', days: 3, intercalary: true }] }],
    ['a leap rule that empties a month', { segments: [{ name: 'A', days: 1, leap: [{ every: 2, days: -1 }] }] }],
    ['a huge leap cycle', { segments: [{ name: 'A', days: 9, leap: [{ every: 9973, days: 1 }, { every: 9967, days: 1 }] }] }],
    ['a count-down era with nothing after it', { eras: [{ name: 'Old', abbr: 'O', startYear: 1, countDown: true }] }],
    ['eras out of order', { eras: [{ name: 'B', abbr: 'B', startYear: 5 }, { name: 'A', abbr: 'A', startYear: 1 }] }],
    ['a moon without a cycle', { moons: [{ name: 'M', cycle: 0, offset: 0 }] }],
    ['a fractional epoch', { epoch: 0.5 }],
    ['a null month', { segments: [null] }],
    ['a null era', { eras: [null] }],
    ['a null moon', { moons: [null] }],
    ['leap rules that are not a list', { segments: [{ name: 'A', days: 3, leap: {} }] }],
    ['leap rules given as text', { segments: [{ name: 'A', days: 3, leap: 'ab' }] }],
    ['a null leap rule', { segments: [{ name: 'A', days: 3, leap: [null] }] }],
    ['a month named with a number type', { segments: [{ name: 5, days: 3 }] }],
    ['a weekday that is not text', { weekdays: [5] }],
    ['an era abbreviation that is not text', { eras: [{ name: 'E', abbr: 5, startYear: 1 }] }],
    ['an era name that is not text', { eras: [{ name: 5, abbr: 'E', startYear: 1 }] }],
    ['a moon name that is not text', { moons: [{ name: 5, cycle: 3, offset: 0 }] }],
    ['a day label that is not text', { segments: [], dayLabel: 5 }],
    ['an empty day label', { segments: [], dayLabel: '' }],
    ['a day label with stray spaces', { segments: [], dayLabel: 'Day ' }],
    ['a moon with an infinite cycle', { moons: [{ name: 'M', cycle: Infinity, offset: 0 }] }],
    ['a month name with a leading space', { segments: [{ name: ' A', days: 3 }] }],
    ['a month name with a trailing space', { segments: [{ name: 'A ', days: 3 }] }],
    ['a month name with a double space', { segments: [{ name: 'A  B', days: 3 }] }],
    ['a month name with a tab', { segments: [{ name: 'A\tB', days: 3 }] }],
    ['a weekday with a double space', { weekdays: ['Moon  day'] }],
    ['an era name with a leading space', { eras: [{ name: ' E', abbr: 'E', startYear: 1 }] }],
    ['a numeric month name', { segments: [{ name: '12', days: 3 }] }],
    ['a negative numeric month name', { segments: [{ name: '-3', days: 3 }] }],
    ['an era abbreviation equal to a month name', { eras: [{ name: 'E', abbr: 'frostmonth', startYear: 1 }] }],
    ...['year', 'Early', 'mid', 'LATE', 'c', 'ca', 'Circa', 'today', 'yesterday', 'tomorrow', 'day'].flatMap((w) => [
      [`a month named "${w}"`, { segments: [{ name: w, days: 3 }] }],
      [`an era abbreviated "${w}"`, { eras: [{ name: 'E', abbr: w, startYear: 1 }] }],
    ] as [string, object][]),
  ] as [string, object][])('rejects %s', (_, change) => {
    expect(() => validateCalendar({ ...ashfall, ...change } as CalendarDef)).toThrow(ValidationError);
  });

  it('accepts multi-word names and names containing reserved words', () => {
    const cal = {
      ...ashfall,
      segments: [{ name: 'Early Frost', days: 3 }, { name: 'Day of Ash', days: 3 }, { name: 'Cold', days: 3 }],
      eras: [{ name: 'The Long Year', abbr: 'TLY', startYear: 1 }],
    };
    expect(() => validateCalendar(cal)).not.toThrow();
    expect(() => validateCalendar({ ...longNight, dayLabel: 'Cycle of Night' })).not.toThrow();
  });

  it('caps leap cycles', () => {
    expect(MAX_LEAP_CYCLE).toBe(10_000);
  });
});

describe('Earth-like calendar matches the proleptic Gregorian calendar', () => {
  it('agrees with JS Date on known dates and leap years', () => {
    expect(fromParts(earth, { year: 1, segment: 0, day: 1 })).toBe(0);
    expect(fromParts(earth, { year: 2024, segment: 2, day: 1 })).toBe(jsDay(2024, 3, 1));
    expect(yearLength(earth, 2000)).toBe(366);
    expect(yearLength(earth, 1900)).toBe(365);
    expect(yearLength(earth, 2024)).toBe(366);
    expect(weekday(earth, jsDay(2026, 12, 14))).toBe('Monday');
  });

  it('round-trips and matches JS Date for 3000 random days across negative and far years', () => {
    let seed = 42;
    const rand = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
    for (let i = 0; i < 3000; i++) {
      const day = Math.floor(rand() * 2_000_000) - 800_000;
      const p = toParts(earth, day);
      expect(fromParts(earth, p)).toBe(day);
      expect(jsDay(p.year, p.segment + 1, p.day)).toBe(day);
    }
  });
});

describe('custom calendars', () => {
  it('round-trips every day across many years, including negative ones', () => {
    for (let day = yearStart(ashfall, -12); day < yearStart(ashfall, 9); day++) {
      expect(fromParts(ashfall, toParts(ashfall, day))).toBe(day);
    }
  });

  it('applies leap days and counts intercalary days in the year', () => {
    expect(yearLength(ashfall, 4)).toBe(128);
    expect(yearLength(ashfall, 5)).toBe(127);
    expect(toParts(ashfall, fromParts(ashfall, { year: 4, segment: 3, day: 31 }))).toEqual({ year: 4, segment: 3, day: 31 });
    expect(() => fromParts(ashfall, { year: 5, segment: 3, day: 31 })).toThrow('days 1–30');
  });

  it('formats every precision, intercalary days, eras and circa', () => {
    const d = fromParts(ashfall, { year: 412, segment: 1, day: 3 });
    expect(formatDate(ashfall, date(d))).toBe('3rd of Ashmonth 412 AS');
    expect(formatDate(ashfall, date(d, 'month'))).toBe('Ashmonth 412 AS');
    expect(formatDate(ashfall, date(yearStart(ashfall, 412), 'year', true))).toBe('c. 412 AS');
    expect(formatDate(ashfall, date(fromParts(ashfall, { year: 412, segment: 2, day: 2 })))).toBe('2nd of Nameless Days 412 AS');
    expect(formatDate(ashfall, date(fromParts(ashfall, { year: 412, segment: 4, day: 1 })))).toBe('Midsummer 412 AS');
    expect(formatDate(ashfall, date(yearStart(ashfall, 0), 'year'))).toBe('1 BS');
    expect(formatDate(ashfall, date(yearStart(ashfall, -11), 'year'))).toBe('12 BS');
    expect(formatDate(ashfall, date(fromParts(ashfall, { year: 1, segment: 0, day: 11 })))).toBe('11th of Frostmonth 1 AS');
  });

  it('formats day-count calendars', () => {
    expect(formatDate(longNight, date(100 + 4311))).toBe('Day 4312');
    expect(() => toParts(longNight, 5)).toThrow(ValidationError);
  });

  it('gives weekdays and moon phases', () => {
    expect(weekday(ashfall, 0)).toBe('Moonday');
    expect(weekday(ashfall, -1)).toBe('Starday');
    expect(weekday(longNight, 3)).toBeUndefined();
    expect(moonPhase(ashfall.moons[0]!, 10)).toBe('New');
    expect(moonPhase(ashfall.moons[0]!, 25)).toBe('Full');
    expect(moonPhase(ashfall.moons[0]!, -5)).toBe('Full');
  });
});

describe('cached tables', () => {
  it('follow changes to a calendar object after first use', () => {
    const cal: CalendarDef = { id: 'm', name: 'M', segments: [{ name: 'A', days: 10 }], weekdays: [], eras: [], moons: [], epoch: 0 };
    expect(yearStart(cal, 3)).toBe(20);
    cal.segments[0]!.days = 20;
    expect(yearStart(cal, 3)).toBe(40);
    expect(toParts(cal, 25)).toEqual({ year: 2, segment: 0, day: 6 });
    cal.segments.push({ name: 'B', days: 5 });
    expect(toParts(cal, 30)).toEqual({ year: 2, segment: 0, day: 6 });
    cal.segments[0]!.days = 5;
    expect(toParts(cal, 8)).toEqual({ year: 1, segment: 1, day: 4 });
    cal.segments[0]!.leap = [{ every: 2, days: 1 }];
    expect(yearStart(cal, 3)).toBe(21);
    expect(fromParts(cal, toParts(cal, 60))).toBe(60);
  });
});

describe('unsafe numbers', () => {
  it.each([
    ['toParts with a fractional day', () => toParts(earth, 1.5)],
    ['toParts with a day beyond safe integers', () => toParts(earth, 2 ** 53)],
    ['fromParts with a fractional year', () => fromParts(earth, { year: 1.5, segment: 0, day: 1 })],
    ['fromParts with a fractional month', () => fromParts(earth, { year: 1, segment: 0.5, day: 1 })],
    ['fromParts with an unsafe year', () => fromParts(earth, { year: 2 ** 60, segment: 0, day: 1 })],
    ['yearStart with NaN', () => yearStart(earth, NaN)],
    ['yearStart far beyond safe days', () => yearStart(earth, 2 ** 51)],
    ['yearLength with a fractional year', () => yearLength(earth, 1.5)],
    ['formatDate with a fractional day', () => formatDate(earth, date(1.5))],
    ['formatDate in a day count with NaN', () => formatDate(longNight, date(NaN))],
    ['weekday with Infinity', () => weekday(earth, Infinity)],
  ])('refuses %s', (_, call) => {
    expect(call).toThrow(ValidationError);
  });

  it('finds the year in a long leap cycle', () => {
    const long: CalendarDef = { ...ashfall, segments: [{ name: 'A', days: 9, leap: [{ every: 9973, days: 1 }] }, { name: 'B', days: 3 }] };
    for (const year of [-9973, -1, 1, 2, 4986, 9972, 9973, 9974, 20_000]) {
      for (const d of [yearStart(long, year), yearStart(long, year + 1) - 1]) expect(toParts(long, d).year).toBe(year);
    }
  });
});
