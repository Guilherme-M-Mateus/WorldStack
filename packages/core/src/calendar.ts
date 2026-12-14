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
