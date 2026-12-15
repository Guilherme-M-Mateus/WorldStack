# Plan 3 — Calendars and Dates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give `@worldstack/core` fully custom fictional calendars, real in-world dates, natural date input, a campaign date, and `date` fields that hold real dates instead of text.

**Architecture:** A date is `{ day, precision, circa }` where `day` is an absolute day number shared by every calendar (`dates.ts`). Calendars are pure data plus pure functions (`calendar.ts`): validation, day ↔ year/month/day conversion using precomputed leap-cycle tables, formatting, parsing, weekdays and moon phases. Calendars and the campaign date live in the world index doc (`calendars.ts`). The `date` field kind now validates `WorldDate`; converting between text and dates goes through the world's default calendar. Spec: `docs/superpowers/specs/2026-12-14-worldstack-features-design.md` §T "Calendars and dates".

**Tech Stack:** TypeScript 7, Yjs 13.6, Vitest 5. No new dependencies.

---

## Where this plan sits

In-world time (§T) is split into two plans, and the later plans move down by one:

| Plan | Delivers |
|---|---|
| 1. Scaffold + `core` | done |
| 2. `storage` | done (PR #2) |
| **3. Calendars and dates** (this plan) | custom calendars, `WorldDate`, natural input, campaign date, real `date` fields |
| 4. Dated facts | value timelines, existence ranges, event anchors, dated body blocks, values and search "as of" a date |
| 5. Server + `sync-client` | (was plan 3) |
| 6. `ui` + desktop shell | (was plan 4) — built with the time slider |
| 6.5a. Interactive maps | Features §C |
| 6.5b. Procedural terrain | Features §D, built on the map editor |
| 7. Markdown mirror · 8. `ai` · 9. Table features | Resume after terrain generation. See the [current roadmap](../../HANDOFF.md). |

**Prerequisite:** start from `main` after PR #2 (storage) is merged; `@worldstack/core` then has 80 passing tests.

## Decisions made in this plan

- **Year numbering is astronomical:** years run …, -1, 0, 1, 2, …; eras decide how they are shown ("1 BS" for year 0 with a count-down era before year 1). Day 0 of the Earth-like template is 1 January of year 1, so it matches the proleptic Gregorian calendar (tested against JS `Date`).
- **Month numbering includes intercalary segments** in `DateParts.segment`; "+1 month" skips intercalary segments.
- **Leap rules** are per month, can add or remove days, and may be stacked (Gregorian = +1 every 4, −1 every 100, +1 every 400). Their combined cycle must repeat within 10 000 years so conversions stay fast.
- **"early / mid / late 412"** read as the first / middle / last month of that year, flagged circa.
- **Calendars are last-writer-wins plain values** in the index (edited rarely and as a whole), copied in and out like field options.
- **Search of dates** (finding an event by "412") belongs to plan 4, which reworks search "as of" a date.

## Conventions for every task

- Work from the repo root on a feature branch. TDD: test, watch it fail, implement, watch it pass, commit.
- End every commit message with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## File structure

```
packages/core/src/
  dates.ts        WorldDate, Precision, isWorldDate, compareDates, mod
  calendar.ts     CalendarDef + parts; validateCalendar; yearLength/yearStart/toParts/fromParts;
                  formatYear/formatDate; parseDate; weekday; moonPhase; CALENDAR_TEMPLATES
  calendars.ts    calendars + default calendar + campaign date in the world index doc
  validate.ts     `date` kind validates WorldDate          (modified)
  convert.ts      DateText; dates ↔ text conversion        (modified)
  types.ts        changeFieldKind converts through the default calendar (modified)
packages/core/test/
  calendar.test.ts  calendars.test.ts  date-fields.test.ts  values.test.ts (modified)
```

---

### Task 1: Dates and calendar math

**Files:**
- Create: `packages/core/src/dates.ts`, `packages/core/src/calendar.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/calendar.test.ts`

The test checks the Earth-like template against JavaScript's `Date` (proleptic Gregorian) over 3 000 random days from about 2190 BC to AD 3280, and round-trips every day of a custom calendar with an intercalary week, a one-day festival, a leap month and a count-down era.

- [ ] **Step 1: Write the failing test**

`packages/core/test/calendar.test.ts`:

```ts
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
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm --filter @worldstack/core exec vitest run test/calendar.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`packages/core/src/dates.ts`:

```ts
/** How exact a date is. A "year" date is the first day of that year for comparisons. */
export type Precision = 'year' | 'month' | 'day';

/**
 * An in-world date. `day` is an absolute day number shared by every calendar in the world;
 * calendars only turn it into text and back (features spec §T).
 */
export interface WorldDate {
  day: number;
  precision: Precision;
  circa: boolean;
}

const PRECISIONS: readonly Precision[] = ['year', 'month', 'day'];

export function isWorldDate(v: unknown): v is WorldDate {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const d = v as Record<string, unknown>;
  return (
    Object.keys(d).length === 3 &&
    Number.isSafeInteger(d.day) &&
    PRECISIONS.includes(d.precision as Precision) &&
    typeof d.circa === 'boolean'
  );
}

/** Negative when `a` is earlier, positive when later, 0 on the same first day. */
export const compareDates = (a: WorldDate, b: WorldDate): number => a.day - b.day;

/** Floor modulo that is never negative (for negative years and days). */
export const mod = (n: number, m: number): number => ((n % m) + m) % m;
```

`packages/core/src/calendar.ts`:

```ts
import { mod } from './dates.js';
import type { Precision, WorldDate } from './dates.js';
import { ValidationError } from './schema.js';

/** In years where (year - offset) is a multiple of `every`, the segment gains `days` (may be negative). */
export interface LeapRule {
  every: number;
  offset?: number;
  days: number;
}

/** A month, or (intercalary) a run of days between months that isn't counted as a month. */
export interface Segment {
  name: string;
  days: number;
  intercalary?: boolean;
  leap?: LeapRule[];
}

/** Years from `startYear` on are named in this era; a count-down era counts towards the next era's start. */
export interface Era {
  name: string;
  abbr: string;
  startYear: number;
  countDown?: boolean;
}

export interface Moon {
  name: string;
  /** Days per full cycle (may be fractional). */
  cycle: number;
  /** Absolute day of a new moon. */
  offset: number;
}

export interface CalendarDef {
  id: string;
  name: string;
  /** Months and intercalary days in year order. Empty: a plain day count ("Day 4312"). */
  segments: Segment[];
  weekdays: string[];
  /** Sorted by startYear; years before the first era use plain numbers. */
  eras: Era[];
  moons: Moon[];
  /** Absolute day number of the first day of year 1 (or of "Day 1" without segments). */
  epoch: number;
  /** Label for day-count calendars, default "Day". */
  dayLabel?: string;
}

export interface DateParts {
  year: number;
  /** Index into `segments`. */
  segment: number;
  /** 1-based day within the segment. */
  day: number;
}

/** Leap cycles longer than this are refused (they would make conversions slow). */
export const MAX_LEAP_CYCLE = 10_000;

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
const lcm = (a: number, b: number): number => (a / gcd(a, b)) * b;

const segmentDays = (s: Segment, year: number): number =>
  s.days + (s.leap ?? []).reduce((sum, r) => sum + (mod(year - (r.offset ?? 0), r.every) === 0 ? r.days : 0), 0);

const cycleYears = (cal: CalendarDef): number =>
  cal.segments.flatMap((s) => s.leap ?? []).reduce((acc, r) => lcm(acc, r.every), 1);

export function yearLength(cal: CalendarDef, year: number): number {
  return cal.segments.reduce((sum, s) => sum + segmentDays(s, year), 0);
}

/** Throws ValidationError describing the first problem, or returns the calendar unchanged. */
export function validateCalendar(cal: CalendarDef): CalendarDef {
  const fail = (msg: string): never => {
    throw new ValidationError(`Calendar ${JSON.stringify(cal?.name)}: ${msg}`);
  };
  const isName = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  if (typeof cal !== 'object' || cal === null) fail('must be an object');
  if (!isName(cal.id) || !isName(cal.name)) fail('id and name are required');
  if (!Number.isSafeInteger(cal.epoch)) fail('epoch must be an integer day');
  if (!Array.isArray(cal.segments) || !Array.isArray(cal.weekdays) || !Array.isArray(cal.eras) || !Array.isArray(cal.moons)) {
    fail('segments, weekdays, eras and moons must be lists');
  }
  const unique = (names: string[], what: string) => {
    if (!names.every(isName)) fail(`${what} need names`);
    if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) fail(`${what} names must be unique`);
  };
  unique(cal.segments.map((s) => s.name), 'months');
  unique(cal.weekdays, 'weekdays');
  unique(cal.eras.map((e) => e.abbr), 'eras');
  for (const s of cal.segments) {
    if (!Number.isSafeInteger(s.days) || s.days < 1) fail(`${s.name} must have at least 1 day`);
    for (const r of s.leap ?? []) {
      if (!Number.isSafeInteger(r.every) || r.every < 1) fail(`${s.name}: leap "every" must be a positive integer`);
      if (!Number.isSafeInteger(r.days) || (r.offset !== undefined && !Number.isSafeInteger(r.offset))) {
        fail(`${s.name}: leap days and offset must be integers`);
      }
    }
  }
  if (cal.segments.length > 0 && cal.segments.every((s) => s.intercalary)) fail('needs at least one month');
  const cycle = cycleYears(cal);
  if (cycle > MAX_LEAP_CYCLE) fail(`leap rules repeat only every ${cycle} years (max ${MAX_LEAP_CYCLE})`);
  for (let y = 1; y <= cycle; y++) {
    for (const s of cal.segments) if (segmentDays(s, y) < 1) fail(`${s.name} has no days in some years`);
  }
  for (let i = 0; i < cal.eras.length; i++) {
    const e = cal.eras[i]!;
    if (!isName(e.name) || !Number.isSafeInteger(e.startYear)) fail('eras need a name and an integer start year');
    if (i > 0 && e.startYear <= cal.eras[i - 1]!.startYear) fail('eras must be in order of start year');
    if (e.countDown && i === cal.eras.length - 1) fail(`${e.name} counts down, so it needs a later era to count towards`);
  }
  for (const m of cal.moons) {
    if (!isName(m.name) || !(typeof m.cycle === 'number' && m.cycle > 0) || !Number.isFinite(m.offset)) {
      fail('moons need a name, a positive cycle and an offset');
    }
  }
  return cal;
}

/** Per-calendar lookup tables, built once per definition object. */
interface Tables {
  cycle: number;
  /** prefix[i] = days in the first i years of a cycle (starting at year 1). */
  prefix: number[];
}
const tables = new WeakMap<CalendarDef, Tables>();

function tablesFor(cal: CalendarDef): Tables {
  let t = tables.get(cal);
  if (!t) {
    const cycle = cycleYears(cal);
    const prefix = [0];
    for (let y = 1; y <= cycle; y++) prefix.push(prefix[y - 1]! + yearLength(cal, y));
    t = { cycle, prefix };
    tables.set(cal, t);
  }
  return t;
}

/** Absolute day number of the first day of `year`. */
export function yearStart(cal: CalendarDef, year: number): number {
  const { cycle, prefix } = tablesFor(cal);
  const q = Math.floor((year - 1) / cycle);
  const r = year - 1 - q * cycle;
  return cal.epoch + q * prefix[cycle]! + prefix[r]!;
}

export function toParts(cal: CalendarDef, day: number): DateParts {
  if (cal.segments.length === 0) throw new ValidationError('Day-count calendars have no years or months');
  const { cycle, prefix } = tablesFor(cal);
  const cycleDays = prefix[cycle]!;
  const rel = day - cal.epoch;
  const q = Math.floor(rel / cycleDays);
  let rem = rel - q * cycleDays;
  let r = 0;
  while (prefix[r + 1]! <= rem) r++;
  const year = 1 + q * cycle + r;
  rem -= prefix[r]!;
  for (let i = 0; i < cal.segments.length; i++) {
    const len = segmentDays(cal.segments[i]!, year);
    if (rem < len) return { year, segment: i, day: rem + 1 };
    rem -= len;
  }
  throw new Error('unreachable: day beyond year length');
}

export function fromParts(cal: CalendarDef, parts: DateParts): number {
  const seg = cal.segments[parts.segment];
  if (!seg) throw new ValidationError(`No month ${parts.segment}`);
  const len = segmentDays(seg, parts.year);
  if (!Number.isSafeInteger(parts.day) || parts.day < 1 || parts.day > len) {
    throw new ValidationError(`${seg.name} ${parts.year} has days 1–${len}`);
  }
  let day = yearStart(cal, parts.year);
  for (let i = 0; i < parts.segment; i++) day += segmentDays(cal.segments[i]!, parts.year);
  return day + parts.day - 1;
}

const ordinal = (n: number) => {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
};

/** Year as shown to people, e.g. "412 AS" or "12 BS". */
export function formatYear(cal: CalendarDef, year: number): string {
  const i = cal.eras.findLastIndex((e) => e.startYear <= year);
  const era = cal.eras[i];
  if (!era) return String(year);
  const n = era.countDown ? cal.eras[i + 1]!.startYear - year : year - era.startYear + 1;
  return `${n} ${era.abbr}`;
}

export function formatDate(cal: CalendarDef, date: WorldDate): string {
  const prefix = date.circa ? 'c. ' : '';
  if (cal.segments.length === 0) return `${prefix}${cal.dayLabel ?? 'Day'} ${date.day - cal.epoch + 1}`;
  const p = toParts(cal, date.day);
  const year = formatYear(cal, p.year);
  if (date.precision === 'year') return `${prefix}${year}`;
  const seg = cal.segments[p.segment]!;
  if (date.precision === 'month' || seg.days === 1) return `${prefix}${seg.name} ${year}`;
  return `${prefix}${ordinal(p.day)} of ${seg.name} ${year}`;
}

export function weekday(cal: CalendarDef, day: number): string | undefined {
  return cal.weekdays.length ? cal.weekdays[mod(day - cal.epoch, cal.weekdays.length)] : undefined;
}

const PHASES = ['New', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full', 'Waning gibbous', 'Last quarter', 'Waning crescent'];

/** Phase name of a moon on an absolute day. */
export function moonPhase(moon: Moon, day: number): string {
  const f = mod(day - moon.offset, moon.cycle) / moon.cycle;
  return PHASES[Math.round(f * 8) % 8]!;
}

/** Turns a year as written ("412", "412 AS", "12 BS") into the calendar's year number. */
function parseYear(cal: CalendarDef, n: number, abbr: string | undefined): number | undefined {
  if (!abbr) {
    const last = cal.eras.at(-1);
    return last ? last.startYear + n - 1 : n;
  }
  const i = cal.eras.findIndex((e) => e.abbr.toLowerCase() === abbr.toLowerCase());
  const era = cal.eras[i];
  if (!era) return undefined;
  return era.countDown ? cal.eras[i + 1]!.startYear - n : era.startYear + n - 1;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function shift(cal: CalendarDef, from: WorldDate, amount: number, unit: string): WorldDate | undefined {
  const u = unit.replace(/s$/, '');
  if (u === 'day') return { day: from.day + amount, precision: 'day', circa: false };
  if (u === 'week') return { day: from.day + amount * (cal.weekdays.length || 7), precision: 'day', circa: false };
  if (cal.segments.length === 0) return undefined;
  const p = toParts(cal, from.day);
  if (u === 'year') {
    const year = p.year + amount;
    const day = Math.min(p.day, segmentDays(cal.segments[p.segment]!, year));
    return { day: fromParts(cal, { ...p, year, day }), precision: from.precision, circa: false };
  }
  // months: step over months only, skipping intercalary segments
  const months = cal.segments.map((s, i) => ({ s, i })).filter((m) => !m.s.intercalary);
  let idx = months.findIndex((m) => m.i >= p.segment);
  let year = p.year;
  idx += amount;
  year += Math.floor(idx / months.length);
  idx = mod(idx, months.length);
  const seg = months[idx]!.i;
  const day = Math.min(p.day, segmentDays(cal.segments[seg]!, year));
  return { day: fromParts(cal, { year, segment: seg, day }), precision: from.precision === 'year' ? 'month' : from.precision, circa: false };
}

/**
 * Reads a date as people write it in this calendar: "3 Ashmonth 412", "3rd of Ashmonth 412", "Ashmonth 412",
 * "412", "412 AS", "Year 300, 1st of March", "c. 400", "early 412", and relative to `now`:
 * "+3 days", "-1 week", "+2 months", "today", "yesterday", "tomorrow". Returns undefined if it can't.
 */
export function parseDate(cal: CalendarDef, input: string, now?: WorldDate): WorldDate | undefined {
  let text = input.trim().replace(/\s+/g, ' ');
  if (!text) return undefined;

  const rel = /^([+-]) ?(\d+) ?(days?|weeks?|months?|years?)$/i.exec(text);
  if (rel) return now && shift(cal, now, (rel[1] === '-' ? -1 : 1) * Number(rel[2]), rel[3]!.toLowerCase());
  const word = { today: 0, yesterday: -1, tomorrow: 1 }[text.toLowerCase()];
  if (word !== undefined) return now && { day: now.day + word, precision: 'day', circa: false };

  let circa = false;
  const c = /^(?:c\.?|ca\.?|circa) ?(.+)$/i.exec(text);
  if (c) {
    circa = true;
    text = c[1]!;
  }

  if (cal.segments.length === 0) {
    const m = new RegExp(`^(?:${escape(cal.dayLabel ?? 'Day')} )?(-?\\d+)$`, 'i').exec(text);
    return m ? { day: cal.epoch + Number(m[1]) - 1, precision: 'day', circa } : undefined;
  }

  const part = /^(early|mid|late) (.+)$/i.exec(text);
  if (part) {
    const year = parseDate(cal, part[2]!);
    if (!year || year.precision !== 'year') return undefined;
    const y = toParts(cal, year.day).year;
    const months = cal.segments.map((s, i) => ({ s, i })).filter((m) => !m.s.intercalary);
    const pick = { early: 0, mid: Math.floor((months.length - 1) / 2), late: months.length - 1 }[part[1]!.toLowerCase() as 'early'];
    return { day: fromParts(cal, { year: y, segment: months[pick]!.i, day: 1 }), precision: 'month', circa: true };
  }

  const names = [...cal.segments.map((s) => s.name)].sort((a, b) => b.length - a.length).map(escape).join('|');
  const abbrs = cal.eras.map((e) => escape(e.abbr)).join('|');
  const yearRe = `(?:year )?(-?\\d+)${abbrs ? `(?: (${abbrs}))?` : '()'}`;
  const dayRe = `(\\d+)(?:st|nd|rd|th)?(?: of)?`;
  const dayFirst = new RegExp(`^(?:${dayRe} )?(?:(${names}),? )?${yearRe}$`, 'i').exec(text);
  const yearFirst = new RegExp(`^${yearRe},? (?:${dayRe} )?(${names})$`, 'i').exec(text);
  const m = dayFirst ?? yearFirst;
  if (!m) return undefined;
  const [dayNum, segName, yearNum, abbr] = dayFirst ? [m[1], m[2], m[3]!, m[4]] : [m[3], m[4], m[1]!, m[2]];

  const year = parseYear(cal, Number(yearNum), abbr || undefined);
  if (year === undefined) return undefined;
  if (!segName) {
    if (dayNum) return undefined;
    return { day: yearStart(cal, year), precision: 'year', circa };
  }
  const segment = cal.segments.findIndex((s) => s.name.toLowerCase() === segName!.toLowerCase());
  const day = dayNum ? Number(dayNum) : 1;
  if (day < 1 || day > segmentDays(cal.segments[segment]!, year)) return undefined;
  const precision: Precision = dayNum || cal.segments[segment]!.days === 1 ? 'day' : 'month';
  return { day: fromParts(cal, { year, segment, day }), precision, circa };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Starting points for the calendar editor; the user copies one and renames everything. */
export const CALENDAR_TEMPLATES: readonly Omit<CalendarDef, 'id'>[] = [
  {
    name: 'Earth-like',
    segments: MONTHS.map((name, i) => ({
      name,
      days: MONTH_DAYS[i]!,
      ...(i === 1 ? { leap: [{ every: 4, days: 1 }, { every: 100, days: -1 }, { every: 400, days: 1 }] } : {}),
    })),
    weekdays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
    eras: [],
    moons: [{ name: 'Moon', cycle: 29.530588, offset: 5 }],
    epoch: 0,
  },
  {
    name: 'Thirteen months',
    segments: [
      ...Array.from({ length: 13 }, (_, i) => ({ name: `Month ${i + 1}`, days: 28 })),
      { name: 'Year Day', days: 1, intercalary: true, leap: [{ every: 4, days: 1 }] },
    ],
    weekdays: ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh'],
    eras: [],
    moons: [],
    epoch: 0,
  },
  {
    name: 'Simple 360-day',
    segments: Array.from({ length: 12 }, (_, i) => ({ name: `Month ${i + 1}`, days: 30 })),
    weekdays: [],
    eras: [],
    moons: [],
    epoch: 0,
  },
];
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
```

- [ ] **Step 4: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` **119 passed** (80 + 39); `@worldstack/storage` unchanged.

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): custom calendars and in-world dates"
```

---

### Task 2: Calendars and the campaign date in the world index

**Files:**
- Create: `packages/core/src/calendars.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/calendars.test.ts`

- [ ] **Step 1: Write the failing test**

`packages/core/test/calendars.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  CALENDAR_TEMPLATES, ValidationError, addCalendar, campaignDate, defaultCalendar, getCalendar, listCalendars,
  removeCalendar, setCampaignDate, setDefaultCalendar, updateCalendar,
} from '../src/index.js';

describe('calendars in the world index', () => {
  it('adds calendars, making the first one the default', () => {
    const index = new Y.Doc();
    const a = addCalendar(index, CALENDAR_TEMPLATES[0]!);
    const b = addCalendar(index, CALENDAR_TEMPLATES[2]!);
    expect(listCalendars(index).map((c) => c.name)).toEqual(['Earth-like', 'Simple 360-day']);
    expect(defaultCalendar(index)?.id).toBe(a.id);
    setDefaultCalendar(index, b.id);
    expect(defaultCalendar(index)?.id).toBe(b.id);
    expect(() => setDefaultCalendar(index, 'nope')).toThrow(ValidationError);
  });

  it('validates on add and update, and leaves the stored calendar untouched when invalid', () => {
    const index = new Y.Doc();
    expect(() => addCalendar(index, { ...CALENDAR_TEMPLATES[2]!, segments: [] , weekdays: ['A', 'a'] })).toThrow(ValidationError);
    expect(listCalendars(index)).toEqual([]);
    const cal = addCalendar(index, CALENDAR_TEMPLATES[2]!);
    expect(() => updateCalendar(index, { ...cal, segments: [{ name: 'X', days: 0 }] })).toThrow(ValidationError);
    expect(getCalendar(index, cal.id)).toEqual(cal);
    updateCalendar(index, { ...cal, name: 'Reckoning' });
    expect(getCalendar(index, cal.id)?.name).toBe('Reckoning');
  });

  it('hands out copies, so callers cannot change stored calendars or the templates', () => {
    const index = new Y.Doc();
    const cal = addCalendar(index, CALENDAR_TEMPLATES[0]!);
    getCalendar(index, cal.id)!.segments[0]!.name = 'Changed';
    cal.segments[1]!.days = 99;
    expect(getCalendar(index, cal.id)?.segments[0]?.name).toBe('January');
    expect(getCalendar(index, cal.id)?.segments[1]?.days).toBe(28);
    expect(CALENDAR_TEMPLATES[0]!.segments[1]!.days).toBe(28);
  });

  it('refuses to remove the default calendar', () => {
    const index = new Y.Doc();
    const a = addCalendar(index, CALENDAR_TEMPLATES[0]!);
    const b = addCalendar(index, CALENDAR_TEMPLATES[1]!);
    expect(() => removeCalendar(index, a.id)).toThrow('another default');
    removeCalendar(index, b.id);
    expect(listCalendars(index).map((c) => c.id)).toEqual([a.id]);
    expect(() => removeCalendar(index, b.id)).toThrow(ValidationError);
  });
});

describe('campaign date', () => {
  it('is unset until the GM sets it, and rejects invalid dates', () => {
    const index = new Y.Doc();
    expect(campaignDate(index)).toBeUndefined();
    setCampaignDate(index, { day: 150_000, precision: 'day', circa: false });
    expect(campaignDate(index)).toEqual({ day: 150_000, precision: 'day', circa: false });
    expect(() => setCampaignDate(index, { day: 1.5, precision: 'day', circa: false })).toThrow(ValidationError);
    expect(() => setCampaignDate(index, { day: 1, precision: 'week', circa: false } as never)).toThrow(ValidationError);
  });
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm --filter @worldstack/core exec vitest run test/calendars.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`packages/core/src/calendars.ts`:

```ts
import type * as Y from 'yjs';
import { validateCalendar } from './calendar.js';
import type { CalendarDef } from './calendar.js';
import { isWorldDate } from './dates.js';
import type { WorldDate } from './dates.js';
import { ValidationError, newId } from './schema.js';

type YMap = Y.Map<unknown>;
const calendarsOf = (index: Y.Doc) => index.getMap<CalendarDef>('calendars');
const metaOf = (index: Y.Doc): YMap => index.getMap<unknown>('meta');

// Calendars are edited rarely and as a whole, so they are plain last-writer-wins values, copied in and out.
export function addCalendar(index: Y.Doc, def: Omit<CalendarDef, 'id'>): CalendarDef {
  const cal = validateCalendar(structuredClone({ ...def, id: newId() }));
  index.transact(() => {
    calendarsOf(index).set(cal.id, cal);
    if (!metaOf(index).has('defaultCalendar')) metaOf(index).set('defaultCalendar', cal.id);
  });
  return structuredClone(cal);
}

export function updateCalendar(index: Y.Doc, def: CalendarDef): void {
  if (!calendarsOf(index).has(def.id)) throw new ValidationError(`Unknown calendar: ${def.id}`);
  calendarsOf(index).set(def.id, validateCalendar(structuredClone(def)));
}

export function getCalendar(index: Y.Doc, id: string): CalendarDef | undefined {
  const c = calendarsOf(index).get(id);
  return c ? structuredClone(c) : undefined;
}

export function listCalendars(index: Y.Doc): CalendarDef[] {
  return [...calendarsOf(index).values()].map((c) => structuredClone(c));
}

/** The calendar dates are shown and typed in unless the user picks another. */
export function defaultCalendar(index: Y.Doc): CalendarDef | undefined {
  const id = metaOf(index).get('defaultCalendar');
  return typeof id === 'string' ? getCalendar(index, id) : undefined;
}

export function setDefaultCalendar(index: Y.Doc, id: string): void {
  if (!calendarsOf(index).has(id)) throw new ValidationError(`Unknown calendar: ${id}`);
  metaOf(index).set('defaultCalendar', id);
}

/** The default calendar can't be removed; pick another default first. Dates are day numbers, so none break. */
export function removeCalendar(index: Y.Doc, id: string): void {
  if (!calendarsOf(index).has(id)) throw new ValidationError(`Unknown calendar: ${id}`);
  if (metaOf(index).get('defaultCalendar') === id) throw new ValidationError('Choose another default calendar first');
  calendarsOf(index).delete(id);
}

/** The current in-world date of the campaign, if the GM has set one. */
export function campaignDate(index: Y.Doc): WorldDate | undefined {
  const d = metaOf(index).get('campaignDate');
  return isWorldDate(d) ? { ...d } : undefined;
}

export function setCampaignDate(index: Y.Doc, date: WorldDate): void {
  if (!isWorldDate(date)) throw new ValidationError('Not a valid date');
  metaOf(index).set('campaignDate', { ...date });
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
export * from './calendars.js';
```

- [ ] **Step 4: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` **124 passed**.

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): calendars and campaign date in the world index"
```

---

### Task 3: Real `date` fields

**Files:**
- Modify: `packages/core/src/validate.ts`, `packages/core/src/convert.ts`, `packages/core/src/types.ts`
- Modify: `packages/core/test/values.test.ts`
- Test: `packages/core/test/date-fields.test.ts`

Worlds created before this change may hold text in `date` fields. Those values are kept; `attentionFields` flags them (they no longer validate), and calling `changeFieldKind` with kind `date` on that field re-parses them through the default calendar.

- [ ] **Step 1: Update the value tests and write the new failing test**

Apply to `packages/core/test/values.test.ts`:

```diff
diff --git a/packages/core/test/values.test.ts b/packages/core/test/values.test.ts
index 5908c0f..9abfdfd 100644
--- a/packages/core/test/values.test.ts
+++ b/packages/core/test/values.test.ts
@@ -8,7 +8,7 @@ const HASH = 'a'.repeat(64);
 describe('validateFieldValue', () => {
   it.each([
     [f('text'), 'hi'],
-    [f('date'), 'Year 312'],
+    [f('date'), { day: 312, precision: 'year', circa: false }],
     [f('number'), 3.5],
     [f('boolean'), false],
     [f('select', { choices: ['A', 'B'] }), 'B'],
@@ -23,6 +23,8 @@ describe('validateFieldValue', () => {
 
   it.each([
     [f('text'), 3],
+    [f('date'), 'Year 312'],
+    [f('date'), { day: 1.5, precision: 'day', circa: false }],
     [f('number'), Number.NaN],
     [f('number'), '3'],
     [f('boolean'), 'true'],
```

`packages/core/test/date-fields.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  CALENDAR_TEMPLATES, addCalendar, addType, attentionFields, changeFieldKind, convertValue, createEntity, formatDate,
  getFieldValues, parseDate,
} from '../src/index.js';
import type { DateText, FieldDef, FieldKind, WorldDate } from '../src/index.js';

const cal = { ...CALENDAR_TEMPLATES[2]!, id: 'simple' }; // 12 × 30 days, epoch 0
const dates: DateText = { parse: (t) => parseDate(cal, t), format: (d) => formatDate(cal, d) };
const f = (kind: FieldKind): FieldDef => ({ id: 'f', label: 'F', kind, options: {}, gmOnly: false });
const year5: WorldDate = { day: 4 * 360, precision: 'year', circa: false };

describe('date conversions', () => {
  it('parses text into dates and formats dates as text with a calendar', () => {
    expect(convertValue('5', 'text', f('date'), dates)).toEqual({ ok: true, value: year5 });
    expect(convertValue(year5, 'date', f('text'), dates)).toEqual({ ok: true, value: '5' });
    expect(convertValue(year5, 'date', f('date'), dates)).toEqual({ ok: true, value: year5 });
  });

  it('refuses without a calendar, or when the text is not a date', () => {
    expect(convertValue('5', 'text', f('date'))).toEqual({ ok: false });
    expect(convertValue(year5, 'date', f('text'))).toEqual({ ok: false });
    expect(convertValue('the long ago', 'text', f('date'), dates)).toEqual({ ok: false });
    expect(convertValue(year5, 'date', f('number'), dates)).toEqual({ ok: false });
  });
});

describe('date fields in a world', () => {
  it('re-parses text dates from older versions through the default calendar, flagging the rest', () => {
    const index = new Y.Doc();
    addCalendar(index, CALENDAR_TEMPLATES[2]!);
    const t = addType(index, { name: 'Event', icon: '', color: '', fields: [{ label: 'When', kind: 'date' }] });
    const when = t.fields[0]!.id;
    const a = createEntity(index, t.id, 'Flood').doc;
    const b = createEntity(index, t.id, 'Myth').doc;
    a.getMap('fields').set(when, '3 Month 2 340'); // written by an older version as text
    b.getMap('fields').set(when, 'before time');
    expect(attentionFields(index, a)[when]).toMatch(/does not match/);

    expect(changeFieldKind(index, t.id, when, 'date', {}, [a, b])).toEqual({ converted: 1, flagged: 1 });
    expect(getFieldValues(a)[when]).toEqual({ day: 339 * 360 + 30 + 2, precision: 'day', circa: false });
    expect(attentionFields(index, a)).toEqual({});
    expect(getFieldValues(b)[when]).toBe('before time');
    expect(attentionFields(index, b)[when]).toMatch(/Could not convert/);
  });
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm --filter @worldstack/core exec vitest run test/values.test.ts test/date-fields.test.ts`

Expected: FAIL. `date` still accepts text, `DateText` doesn't exist, and `changeFieldKind` doesn't parse dates.

- [ ] **Step 3: Implement**

`packages/core/src/validate.ts` (whole file):

```ts
import { isWorldDate } from './dates.js';
import type { FieldDef } from './schema.js';

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Returns an error message, or null when `value` is valid for `field`. `null` always clears a field. */
export function validateFieldValue(field: FieldDef, value: unknown): string | null {
  if (value === null) return null;
  switch (field.kind) {
    case 'text':
      return typeof value === 'string' ? null : 'must be text';
    case 'date':
      return isWorldDate(value) ? null : 'must be a date';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'must be a finite number';
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false';
    case 'select':
      return typeof value === 'string' && (field.options.choices ?? []).includes(value)
        ? null
        : `must be one of: ${(field.options.choices ?? []).join(', ')}`;
    case 'link':
      if (!isStringArray(value)) return 'must be a list of entity ids';
      return !field.options.many && value.length > 1 ? 'allows only one link' : null;
    case 'image':
      return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? null : 'must be an asset sha256 hash';
    case 'list':
      return isStringArray(value) ? null : 'must be a list of text';
  }
}
```

`packages/core/src/convert.ts` (whole file):

```ts
import { isWorldDate } from './dates.js';
import type { WorldDate } from './dates.js';
import type { FieldDef } from './schema.js';
import { validateFieldValue } from './validate.js';

export type Conversion = { ok: true; value: unknown } | { ok: false };

/** Reads and writes dates as text in the world's default calendar; without it, dates don't convert to or from text. */
export interface DateText {
  parse(text: string): WorldDate | undefined;
  format(date: WorldDate): string;
}

const toText = (v: unknown, dates?: DateText): string | undefined => {
  if (typeof v === 'string') return v;
  if (isWorldDate(v)) return dates?.format(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v.join(', ');
  return undefined;
};

/**
 * Convert a stored value to fit `to`. Never guesses: anything ambiguous returns { ok: false },
 * and the caller keeps the original value and flags it (foundation spec §2).
 */
export function convertValue(value: unknown, fromKind: FieldDef['kind'], to: FieldDef, dates?: DateText): Conversion {
  if (value === null || value === undefined) return { ok: true, value: null };
  // link and image hold ids/hashes that mean nothing as other kinds, and vice versa
  if ((fromKind === 'link' || fromKind === 'image' || to.kind === 'link' || to.kind === 'image') && fromKind !== to.kind) {
    return { ok: false };
  }
  let out: unknown;
  switch (to.kind) {
    case 'text':
      out = toText(value, dates);
      break;
    case 'date': {
      // older worlds stored dates as text; those parse like any other text
      const text = isWorldDate(value) ? undefined : toText(value);
      out = isWorldDate(value) ? value : text !== undefined ? dates?.parse(text) : undefined;
      break;
    }
    case 'number': {
      const s = typeof value === 'string' ? value.trim() : '';
      out = typeof value === 'number' ? value : /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : undefined;
      break;
    }
    case 'boolean': {
      const s = String(value).trim().toLowerCase();
      out = ['true', 'yes', '1'].includes(s) ? true : ['false', 'no', '0'].includes(s) ? false : undefined;
      break;
    }
    case 'select':
      out = toText(value, dates);
      break;
    case 'list':
      out = Array.isArray(value)
        ? value
        : (toText(value) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      break;
    default:
      out = value; // link → link, image → image
  }
  return out !== undefined && validateFieldValue(to, out) === null ? { ok: true, value: out } : { ok: false };
}
```

Apply to `packages/core/src/types.ts`:

```diff
diff --git a/packages/core/src/types.ts b/packages/core/src/types.ts
index 2994da9..105c33f 100644
--- a/packages/core/src/types.ts
+++ b/packages/core/src/types.ts
@@ -1,5 +1,8 @@
 import * as Y from 'yjs';
+import { formatDate, parseDate } from './calendar.js';
+import { defaultCalendar } from './calendars.js';
 import { convertValue } from './convert.js';
+import type { DateText } from './convert.js';
 import { FIELD_KINDS, ValidationError, newId } from './schema.js';
 import type { FieldDef, FieldKind, FieldOptions, NewFieldDef, NewTypeDef, TypeDef } from './schema.js';
 
@@ -132,6 +135,8 @@ export function removeField(index: Y.Doc, typeId: string, fieldId: string): void
 /**
  * Change a field's kind. `entityDocs` must contain every entity doc of this type: convertible values
  * are converted, the rest are kept unchanged and flagged in the doc's `attention` map.
+ * Dates convert to and from text through the world's default calendar; calling this with the field's
+ * current kind `date` re-parses text dates written by older versions.
  */
 export function changeFieldKind(
   index: Y.Doc,
@@ -149,13 +154,15 @@ export function changeFieldKind(
   for (const [id, e] of index.getMap<YMap>('entities')) {
     if (e.get('typeId') === typeId && !given.has(id)) throw new ValidationError(`Missing entity doc: ${id}`);
   }
+  const cal = defaultCalendar(index);
+  const dates: DateText | undefined = cal && { parse: (t) => parseDate(cal, t), format: (d) => formatDate(cal, d) };
   let converted = 0;
   let flagged = 0;
   for (const doc of entityDocs) {
     if (doc.getMap('meta').get('typeId') !== typeId) continue;
     const values = doc.getMap<unknown>('fields');
     if (!values.has(fieldId)) continue;
-    let r = convertValue(values.get(fieldId), before.kind, after);
+    let r = convertValue(values.get(fieldId), before.kind, after, dates);
     const allowed = after.kind === 'link' ? after.options.allowedTypes ?? [] : [];
     const typeOf = (id: string) => index.getMap<YMap>('entities').get(id)?.get('typeId') as string | undefined;
     if (r.ok && allowed.length && (r.value as string[] | null)?.some((t) => !allowed.includes(typeOf(t) ?? ''))) r = { ok: false };
```

- [ ] **Step 4: Typecheck and test**

Run: `pnpm typecheck && pnpm test`

Expected: no type errors; `@worldstack/core` **129 passed**; `@worldstack/storage` **68 passed** (search ignores non-text field values, so date objects are skipped).

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): date fields hold real dates"
```

---

## Done when

> Post-review fixes (see `git log` on `feat/plan-3-calendars`) changed this plan's code: date parsing moved to `parse-date.ts`; "c."/"ca."/"circa " need their dot or space; years before the first era format as "-5 AS" and era-relative years must fall inside their era; "+N months" from intercalary days is fixed; 1-day segments use that year's length; only text converts into dates; cached tables rebuild when a calendar is mutated; `validateCalendar` rejects malformed entries, unclean or numeric names, reserved words and era abbreviations equal to month names; public functions reject non-integer days. A seeded property test checks format→parse over 200 random calendars. Final count: core 224.

- `pnpm typecheck && pnpm test` is clean: `@worldstack/core` 129 passed (224 after review fixes), `@worldstack/storage` 68 passed.
- CI is green on the PR.

## Deliberately not in this plan

- Dated facts (timelines, existence, anchors, dated blocks), "as of" resolution and search by date: plan 4.
- "Undated but ordered" facts: plan 4 (they are positions relative to events).
- Calendar editor, date picker, time slider, Advance time: plan 6 (UI); they call `parseDate`, `formatDate`, `setCampaignDate`.
- Named hours: not modelled yet (no time-of-day precision); add when a feature needs it.
