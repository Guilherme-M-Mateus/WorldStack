import { mod } from './dates.js';
import type { WorldDate } from './dates.js';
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
  /** Sorted by startYear; years before the first era count back from it ("0 AS", "-5 AS"). */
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

/** Days in segment `s` in `year`, leap rules applied. */
export const segmentDays = (s: Segment, year: number): number =>
  s.days + (s.leap ?? []).reduce((sum, r) => sum + (mod(year - (r.offset ?? 0), r.every) === 0 ? r.days : 0), 0);

const cycleYears = (cal: CalendarDef): number =>
  cal.segments.flatMap((s) => s.leap ?? []).reduce((acc, r) => lcm(acc, r.every), 1);

/** Public entry points refuse fractional, infinite and unsafe numbers rather than return nonsense. */
function safe(n: number, what: string): number {
  if (!Number.isSafeInteger(n)) throw new ValidationError(`${what} must be a whole number within range, not ${n}`);
  return n;
}

export function yearLength(cal: CalendarDef, year: number): number {
  safe(year, 'Year');
  return cal.segments.reduce((sum, s) => sum + segmentDays(s, year), 0);
}

/** Words the date parser reads itself, so no month or era abbreviation may be called that. */
const RESERVED = ['year', 'early', 'mid', 'late', 'c', 'ca', 'circa', 'today', 'yesterday', 'tomorrow', 'day'];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Throws ValidationError describing the first problem, or returns the calendar unchanged. */
export function validateCalendar(cal: CalendarDef): CalendarDef {
  const fail = (msg: string): never => {
    throw new ValidationError(`Calendar ${JSON.stringify(isObject(cal) ? cal.name : undefined)}: ${msg}`);
  };
  const isName = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  /** Names are read back from text whose whitespace is collapsed, so they must be written that way. */
  const isCleanName = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v === v.trim().replace(/\s+/g, ' ');
  if (!isObject(cal)) fail('must be an object');
  if (!isName(cal.id) || !isName(cal.name)) fail('id and name are required');
  if (!Number.isSafeInteger(cal.epoch)) fail('epoch must be an integer day');
  if (!Array.isArray(cal.segments) || !Array.isArray(cal.weekdays) || !Array.isArray(cal.eras) || !Array.isArray(cal.moons)) {
    fail('segments, weekdays, eras and moons must be lists');
  }
  if (![...cal.segments, ...cal.eras, ...cal.moons].every(isObject)) fail('months, eras and moons must be objects');
  for (const s of cal.segments) {
    if (s.leap !== undefined && (!Array.isArray(s.leap) || !s.leap.every(isObject))) fail('leap rules must be a list of rules');
  }
  if (cal.dayLabel !== undefined && !isCleanName(cal.dayLabel)) fail('the day label must be a name without stray spaces');
  const named = (names: unknown[], what: string): string[] => {
    if (!names.every(isCleanName)) fail(`${what} need names without stray spaces`);
    return names as string[];
  };
  const unique = (names: unknown[], what: string) => {
    if (new Set(named(names, what).map((n) => n.toLowerCase())).size !== names.length) fail(`${what} names must be unique`);
  };
  unique(cal.segments.map((s) => s.name), 'months');
  unique(cal.weekdays, 'weekdays');
  unique(cal.eras.map((e) => e.abbr), 'eras');
  named(cal.eras.map((e) => e.name), 'eras');
  named(cal.moons.map((m) => m.name), 'moons');
  const months = new Set(cal.segments.map((s) => s.name.toLowerCase()));
  for (const s of cal.segments) {
    if (/^-?\d+$/.test(s.name)) fail(`${s.name}: a month name can't be a number`);
    if (RESERVED.includes(s.name.toLowerCase())) fail(`"${s.name}" is a reserved word and can't name a month`);
  }
  for (const e of cal.eras) {
    if (RESERVED.includes(e.abbr.toLowerCase())) fail(`"${e.abbr}" is a reserved word and can't abbreviate an era`);
    if (months.has(e.abbr.toLowerCase())) fail(`era abbreviation "${e.abbr}" is also a month name`);
  }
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
    if (!Number.isSafeInteger(e.startYear)) fail('eras need an integer start year');
    if (i > 0 && e.startYear <= cal.eras[i - 1]!.startYear) fail('eras must be in order of start year');
    if (e.countDown && i === cal.eras.length - 1) fail(`${e.name} counts down, so it needs a later era to count towards`);
  }
  for (const m of cal.moons) {
    if (!(typeof m.cycle === 'number' && Number.isFinite(m.cycle) && m.cycle > 0) || !Number.isFinite(m.offset)) {
      fail(`${m.name} needs a positive, finite cycle and an offset`);
    }
  }
  return cal;
}

/** Per-calendar lookup tables, built once per definition object and rebuilt if its segments change. */
interface Tables {
  /** The segments the tables were built from, as JSON. */
  signature: string;
  cycle: number;
  /** prefix[i] = days in the first i years of a cycle (starting at year 1). */
  prefix: number[];
}
const tables = new WeakMap<CalendarDef, Tables>();

function tablesFor(cal: CalendarDef): Tables {
  const signature = JSON.stringify(cal.segments);
  let t = tables.get(cal);
  if (!t || t.signature !== signature) {
    const cycle = cycleYears(cal);
    const prefix = [0];
    for (let y = 1; y <= cycle; y++) prefix.push(prefix[y - 1]! + yearLength(cal, y));
    t = { signature, cycle, prefix };
    tables.set(cal, t);
  }
  return t;
}

/** Absolute day number of the first day of `year`. */
export function yearStart(cal: CalendarDef, year: number): number {
  safe(year, 'Year');
  const { cycle, prefix } = tablesFor(cal);
  const q = Math.floor((year - 1) / cycle);
  const r = year - 1 - q * cycle;
  return safe(cal.epoch + q * prefix[cycle]! + prefix[r]!, 'The first day of that year');
}

export function toParts(cal: CalendarDef, day: number): DateParts {
  if (cal.segments.length === 0) throw new ValidationError('Day-count calendars have no years or months');
  safe(day, 'Day');
  const { cycle, prefix } = tablesFor(cal);
  const cycleDays = prefix[cycle]!;
  const rel = day - cal.epoch;
  const q = Math.floor(rel / cycleDays);
  let rem = rel - q * cycleDays;
  // binary search: the last year r of the cycle with prefix[r] <= rem
  let r = 0;
  let hi = cycle - 1;
  while (r < hi) {
    const mid = (r + hi + 1) >> 1;
    if (prefix[mid]! <= rem) r = mid;
    else hi = mid - 1;
  }
  const year = 1 + q * cycle + r;
  rem -= prefix[r]!;
  for (let i = 0; i < cal.segments.length; i++) {
    const len = segmentDays(cal.segments[i]!, year);
    if (rem < len) return { year, segment: i, day: rem + 1 };
    rem -= len;
  }
  throw new ValidationError(`Day ${day} is beyond the length of year ${year}`); // only for an invalid calendar
}

export function fromParts(cal: CalendarDef, parts: DateParts): number {
  safe(parts.year, 'Year');
  safe(parts.segment, 'Month');
  const seg = cal.segments[parts.segment];
  if (!seg) throw new ValidationError(`No month ${parts.segment}`);
  const len = segmentDays(seg, parts.year);
  if (!Number.isSafeInteger(parts.day) || parts.day < 1 || parts.day > len) {
    throw new ValidationError(`${seg.name} ${parts.year} has days 1–${len}`);
  }
  let day = yearStart(cal, parts.year);
  for (let i = 0; i < parts.segment; i++) day += segmentDays(cal.segments[i]!, parts.year);
  return safe(day + parts.day - 1, 'Day');
}

const ordinal = (n: number) => {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
};

/** Year as shown to people, e.g. "412 AS" or "12 BS"; years before the first era count back from it ("-5 AS"). */
export function formatYear(cal: CalendarDef, year: number): string {
  const i = cal.eras.findLastIndex((e) => e.startYear <= year);
  const era = cal.eras[i];
  // before the first era: counted back from it ("0 AS", "-5 AS"), so it reads back unambiguously
  if (!era) return cal.eras[0] ? `${year - cal.eras[0].startYear + 1} ${cal.eras[0].abbr}` : String(year);
  const n = era.countDown ? cal.eras[i + 1]!.startYear - year : year - era.startYear + 1;
  return `${n} ${era.abbr}`;
}

export function formatDate(cal: CalendarDef, date: WorldDate): string {
  safe(date.day, 'Day');
  const prefix = date.circa ? 'c. ' : '';
  if (cal.segments.length === 0) return `${prefix}${cal.dayLabel ?? 'Day'} ${date.day - cal.epoch + 1}`;
  const p = toParts(cal, date.day);
  const year = formatYear(cal, p.year);
  if (date.precision === 'year') return `${prefix}${year}`;
  const seg = cal.segments[p.segment]!;
  // a segment that has a single day this year needs no day number (leap years may give it more)
  if (date.precision === 'month' || segmentDays(seg, p.year) === 1) return `${prefix}${seg.name} ${year}`;
  return `${prefix}${ordinal(p.day)} of ${seg.name} ${year}`;
}

export function weekday(cal: CalendarDef, day: number): string | undefined {
  safe(day, 'Day');
  return cal.weekdays.length ? cal.weekdays[mod(day - cal.epoch, cal.weekdays.length)] : undefined;
}

const PHASES = ['New', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full', 'Waning gibbous', 'Last quarter', 'Waning crescent'];

/** Phase name of a moon on an absolute day. */
export function moonPhase(moon: Moon, day: number): string {
  const f = mod(day - moon.offset, moon.cycle) / moon.cycle;
  return PHASES[Math.round(f * 8) % 8]!;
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
