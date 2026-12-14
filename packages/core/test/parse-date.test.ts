import { describe, expect, it } from 'vitest';
import { CALENDAR_TEMPLATES, formatDate, formatYear, fromParts, parseDate, toParts, yearStart } from '../src/index.js';
import type { CalendarDef, WorldDate } from '../src/index.js';
import { ashfall, date, earth, longNight } from './calendar-fixtures.js';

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

describe('years and eras', () => {
  const eraCal: CalendarDef = {
    ...ashfall,
    eras: [
      { name: 'Before', abbr: 'BS', startYear: -1000, countDown: true },
      { name: 'Middle', abbr: 'MA', startYear: 100 },
      { name: 'After', abbr: 'AS', startYear: 200 },
    ],
  };
  const yearOf = (cal: CalendarDef, text: string) => {
    const d = parseDate(cal, text);
    return d && toParts(cal, d.day).year;
  };

  it('formats years before the first era relative to it and reads them back', () => {
    expect(formatYear(eraCal, -1001)).toBe('0 BS');
    expect(formatYear(eraCal, -2000)).toBe('-999 BS');
    expect(formatYear(ashfall, -100_005)).toBe('-4 BS');
    const plain: CalendarDef = { ...ashfall, eras: [{ name: 'After', abbr: 'AS', startYear: 100 }] };
    expect(formatYear(plain, 94)).toBe('-5 AS');
    for (const [cal, year] of [[eraCal, -1001], [eraCal, -2000], [ashfall, -100_005], [plain, 94], [plain, 99]] as const) {
      expect(yearOf(cal, formatYear(cal, year))).toBe(year);
    }
  });

  it('reads years inside their era', () => {
    expect(yearOf(eraCal, '1 BS')).toBe(99);
    expect(yearOf(eraCal, '1100 BS')).toBe(-1000);
    expect(yearOf(eraCal, '100 MA')).toBe(199);
    expect(yearOf(eraCal, '1 AS')).toBe(200);
    expect(yearOf(eraCal, '5')).toBe(204);
  });

  it.each(['0 MA', '101 MA', '1101 BS', '0 AS', '-3 AS', '0', '-1'])('refuses %j, which is outside its era', (text) => {
    expect(parseDate(eraCal, text)).toBeUndefined();
  });
});

describe('relative months from intercalary days', () => {
  const t13: CalendarDef = { ...CALENDAR_TEMPLATES[1]!, id: 't13' };
  const on = (cal: CalendarDef, year: number, segment: number, day: number) => date(fromParts(cal, { year, segment, day }));
  const shifted = (cal: CalendarDef, text: string, from: WorldDate) => toParts(cal, parseDate(cal, text, from)!.day);

  it('steps from Year Day (after the last month) into the next or last month', () => {
    const yearDay = on(t13, 3, 13, 1);
    expect(shifted(t13, '+1 month', yearDay)).toEqual({ year: 4, segment: 0, day: 1 });
    expect(shifted(t13, '+13 months', yearDay)).toEqual({ year: 4, segment: 12, day: 1 });
    expect(shifted(t13, '-1 month', yearDay)).toEqual({ year: 3, segment: 12, day: 1 });
    expect(shifted(t13, '-13 months', yearDay)).toEqual({ year: 3, segment: 0, day: 1 });
  });

  it('steps from mid-year intercalary days into the neighbouring months', () => {
    const nameless = on(ashfall, 5, 2, 3);
    expect(shifted(ashfall, '+1 month', nameless)).toEqual({ year: 5, segment: 3, day: 3 });
    expect(shifted(ashfall, '+2 months', nameless)).toEqual({ year: 5, segment: 5, day: 3 });
    expect(shifted(ashfall, '-1 month', nameless)).toEqual({ year: 5, segment: 1, day: 3 });
    expect(shifted(ashfall, '-2 months', nameless)).toEqual({ year: 5, segment: 0, day: 3 });
  });
});

describe('1-day segments with leap days', () => {
  const t13: CalendarDef = { ...CALENDAR_TEMPLATES[1]!, id: 't13' };
  const yearDay = (year: number, day: number) => fromParts(t13, { year, segment: 13, day });

  it('formats both days of a leap Year Day differently and reads them back', () => {
    expect(formatDate(t13, date(yearDay(4, 1)))).toBe('1st of Year Day 4');
    expect(formatDate(t13, date(yearDay(4, 2)))).toBe('2nd of Year Day 4');
    expect(parseDate(t13, '2nd of Year Day 4')).toEqual(date(yearDay(4, 2)));
    expect(formatDate(t13, date(yearDay(3, 1)))).toBe('Year Day 3');
    expect(parseDate(t13, 'Year Day 3')).toEqual(date(yearDay(3, 1)));
  });

  it('keeps month precision for a Year Day that has two days that year', () => {
    const d = date(yearDay(4, 1), 'month');
    expect(formatDate(t13, d)).toBe('Year Day 4');
    expect(parseDate(t13, 'Year Day 4')).toEqual(d);
  });
});

describe('input that is refused', () => {
  const now = date(fromParts(ashfall, { year: 412, segment: 1, day: 30 }));

  it.each(['+99999999999999999999 days', '-99999999999999999999 days', '+9999999999999999 weeks', '+999999999999999 years', '+99999999999999999 months'])(
    'refuses %j, which leaves the safe day range',
    (input) => {
      expect(parseDate(ashfall, input, now)).toBeUndefined();
    },
  );

  it('refuses absolute input beyond the safe day range', () => {
    expect(parseDate(ashfall, '99999999999999999999')).toBeUndefined();
    expect(parseDate(longNight, 'Day 99999999999999999999')).toBeUndefined();
  });

  it.each(['March 3, 412', 'c. c. 400'])('refuses %j (not a supported form)', (input) => {
    expect(parseDate(earth, input)).toBeUndefined();
  });
});
