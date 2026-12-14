import { describe, expect, it } from 'vitest';
import {
  CALENDAR_TEMPLATES, MAX_LEAP_CYCLE, ValidationError, formatDate, fromParts, moonPhase, parseDate, toParts,
  validateCalendar, weekday, yearLength, yearStart,
} from '../src/index.js';
import type { CalendarDef, WorldDate } from '../src/index.js';

const earth: CalendarDef = { ...CALENDAR_TEMPLATES[0]!, id: 'earth' };

/** A made-up calendar with an intercalary week, a 1-day festival, a leap month and two eras. */
const ashfall: CalendarDef = {
  id: 'ash',
  name: 'Ashfall Reckoning',
  segments: [
    { name: 'Frostmonth', days: 30 },
    { name: 'Ashmonth', days: 31 },
    { name: 'Nameless Days', days: 5, intercalary: true },
    { name: 'Bloomtide', days: 30, leap: [{ every: 4, days: 1 }] },
    { name: 'Midsummer', days: 1, intercalary: true },
    { name: 'Harvest', days: 30 },
  ],
  weekdays: ['Moonday', 'Ashday', 'Tideday', 'Restday', 'Starday'],
  eras: [
    { name: 'Before the Sundering', abbr: 'BS', startYear: -100_000, countDown: true },
    { name: 'After the Sundering', abbr: 'AS', startYear: 1 },
  ],
  moons: [{ name: 'Pale', cycle: 30, offset: 10 }],
  epoch: 0,
};

const longNight: CalendarDef = {
  id: 'night', name: 'Long Night', segments: [], weekdays: [], eras: [], moons: [], epoch: 100, dayLabel: 'Day',
};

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

const date = (day: number, precision: WorldDate['precision'] = 'day', circa = false): WorldDate => ({ day, precision, circa });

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
  ])('rejects %s', (_, change) => {
    expect(() => validateCalendar({ ...ashfall, ...change } as CalendarDef)).toThrow(ValidationError);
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
